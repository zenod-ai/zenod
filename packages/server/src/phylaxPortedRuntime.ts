import { join } from "node:path";
import {
  entryLinkIn,
  VOICE_EMPTY_TRANSCRIPT_REPLY,
  VOICE_RECEIVED_REPLY,
  VOICE_STILL_WORKING_REPLY,
  voiceNotTranscribedLine,
  voiceOverLimitReply,
  voiceRetryReply,
  voiceNotFiledReply,
} from "./voiceReplyWords.js";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Env, Hono } from "hono";
import { SqliteStateStore } from "zenod/state/sqlite";
import { Settings } from "./settings.js";
import { WhatsAppGateway, defaultSocketFactory, whatsAppAudioIsVoiceNote, type SocketFactory } from "./whatsappGateway.js";
import { WhatsAppSessionError, WhatsAppSessionPool } from "./whatsappSessions.js";
import {
  CAPTURE_NOT_SAVED_REPLY,
  CAPTURE_RETRY_NOTICE,
  MAX_TRANSCRIPTION_ATTEMPTS,
  TRANSCRIPTION_RETRY_DELAYS_MS,
  WhatsAppStore,
  isRetryableTranscriptionFailure,
  type WhatsAppVoiceFailureDetail,
} from "./whatsappStore.js";
import { normalizeWhatsAppIdentifier } from "./whatsappConfig.js";
import { TelegramGateway } from "./telegramGateway.js";
import {
  PhylaxChannelError,
  PhylaxChannelNotConnectedError,
  PhylaxChannelsOrgan,
  phylaxWhatsAppPaths,
  type PhylaxDeliveryReceipt,
  type PhylaxInboundReceipt,
  type PhylaxTenantDelivery,
  type PhylaxStagedVoice,
  type PhylaxTranscriptionFailure,
  type PhylaxTranscriptionReceipt,
} from "./phylaxChannels.js";
import { probeAudioDurationSeconds } from "./transcribe.js";
import {
  LONG_NOTE_NOTICE_SECONDS,
  MAX_VOICE_NOTE_SECONDS,
  longNoteEstimateMinutes,
  longNoteNotice,
  maxVoiceNoteWords,
} from "./centralTranscription.js";
import type {
  PhylaxDeliveryUsageInput,
  PhylaxTranscriptionUsageInput,
  PhylaxUsageClaim,
} from "./phylaxUsageMeter.js";

// EPIC-24 M38: 12 hours (was 2); every long note is cut into ~5 min parts and joined into one Log entry.
const MAX_VOICE_TRANSCRIPTION_SECONDS = MAX_VOICE_NOTE_SECONDS;

function normalizedWhatsAppSenderTimestamp(value: unknown): string | undefined {
  let numeric: number;
  if (typeof value === "object" && value !== null && "low" in value) {
    numeric = Number((value as { low: unknown }).low);
  } else {
    numeric = Number(value);
  }
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
  const milliseconds = numeric < 1_000_000_000_000 ? numeric * 1_000 : numeric;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Provider-credit notification throttle: one owner ping per reason per tenant per window. */
export const TRANSCRIPTION_FAILURE_NOTIFY_COOLDOWN_MS = 6 * 60 * 60 * 1_000;

export interface TranscriptionFailureEvent {
  tenantId: string;
  provider: string | null;
  reason: string;
  httpStatus: number | null;
  providerCode: string | null;
  attempts: number | null;
  message: string;
}

function transcriptionProviderLabel(provider: string | null | undefined): string {
  switch (provider?.trim().toLowerCase()) {
    case "openrouter":
      return "OpenRouter";
    case "groq":
      return "Groq";
    case "openai":
      return "OpenAI";
    case "local":
    case "whisper.cpp":
      return "local whisper";
    default:
      return "transcription provider";
  }
}

/** Short, stable user-facing code per failure reason. */
export function transcriptionFailureCode(reason: string | null | undefined): string {
  switch (reason?.trim().toLowerCase()) {
    case "provider_credit_exhausted":
      return "ZT-402";
    case "provider_auth_failed":
      return "ZT-401";
    case "provider_rate_limited":
      return "ZT-429";
    case "provider_unavailable":
      return "ZT-5XX";
    case "network_error":
      return "ZT-NET";
    case "timeout":
      return "ZT-TIMEOUT";
    case "no_speech":
      return "ZT-SPEECH";
    case "disabled":
      return "ZT-OFF";
    case "not_configured":
      return "ZT-KEY";
    case "internal_error":
      return "ZT-BUG";
    case "empty_transcript":
      return "ZT-EMPTY";
    default:
      return "ZT-500";
  }
}

/**
 * Bounded, secret-free user copy for a transcription failure. Provider credit
 * and Phylax allowance credit are deliberately distinct: this is ZT-402 (the
 * tenant's provider account), never the channel-allowance notice.
 */
export function safeVoiceTranscriptionFailure(
  failure: PhylaxTranscriptionFailure | null | undefined,
  context: { tenantOwnedKey?: boolean } = {},
): string {
  const reason = (failure?.reason ?? failure?.code ?? "unavailable").trim().toLowerCase();
  const tenantKey = context.tenantOwnedKey !== false;
  const provider = transcriptionProviderLabel(failure?.provider);
  const ownerCopy = tenantKey ? `your ${provider} key/account` : `the platform ${provider} account`;
  const code = transcriptionFailureCode(reason);
  switch (reason) {
    case "provider_credit_exhausted":
      return `⚠️ Voice transcription failed (code ${code} · transcription credit exhausted). ${ownerCopy} has no remaining credit — add credits under Phylax settings. Zenod has been notified.`;
    case "provider_auth_failed":
      return `⚠️ Voice transcription failed (code ${code} · provider key rejected). ${tenantKey ? `your ${provider} key` : `the platform ${provider} key`} is invalid or revoked — update it under Phylax settings. Zenod has been notified.`;
    case "provider_rate_limited":
      return `⚠️ Voice transcription failed (code ${code} · provider rate limited). Please try again in a few minutes.`;
    case "network_error":
      return `⚠️ Voice transcription failed (code ${code} · network error reaching the transcription provider). Please try again.`;
    case "provider_unavailable":
      return `⚠️ Voice transcription failed (code ${code} · transcription provider is temporarily down). Please try again later.`;
    case "timeout":
      return "⚠️ Zenod could not finish transcribing that voice note in time (code ZT-TIMEOUT). The audio is kept.";
    case "no_speech":
      return "⚠️ Zenod could not find speech in that voice note. Please try again.";
    case "disabled":
      return "⚠️ Voice transcription is turned off (code ZT-OFF). Turn it on under Phylax settings.";
    case "not_configured":
      return "⚠️ Voice transcription has no provider key configured (code ZT-KEY). Add one under Phylax settings.";
    default:
      return "⚠️ Voice transcription is unavailable right now. Please try again later.";
  }
}

/** EPIC-24 M37: the failed step in plain words, for the owner's reply and the not-transcribed Log entry. */
export function transcriptionFailureWords(failure: Pick<PhylaxTranscriptionFailure, "code" | "reason"> | null | undefined): string {
  switch ((failure?.reason ?? failure?.code ?? "unavailable").trim().toLowerCase()) {
    case "timeout": return "transcription ran out of time";
    case "provider_credit_exhausted": return "the transcription credit is used up";
    case "provider_auth_failed": return "the transcription key was rejected";
    case "provider_rate_limited": return "the transcription service was busy";
    case "provider_unavailable": return "the transcription service was down";
    case "network_error": return "the transcription service could not be reached";
    case "no_speech": return "no speech was found in it";
    case "disabled": return "voice transcription is turned off";
    case "not_configured": return "no transcription service is set up";
    case "internal_error": return "a fault on our side stopped the transcription";
    case "empty_transcript": return "the transcription came back empty";
    default: return "transcription was unavailable";
  }
}

/** EPIC-24 M37: sent once when a transcription fails and will be tried again by itself. */
export function voiceTranscriptionRetryReply(failure: PhylaxTranscriptionFailure, retryInMs: number): string {
  const minutes = Math.max(1, Math.round(retryInMs / 60_000));
  const when = minutes >= 90 ? `about ${Math.round(minutes / 60)} h` : `about ${minutes} min`;
  return voiceRetryReply(transcriptionFailureWords(failure), transcriptionFailureCode(failure.reason ?? failure.code), when);
}

/** EPIC-24 M37: heads the reply when a note is filed as not transcribed. */
export function voiceNotTranscribedReply(failure: PhylaxTranscriptionFailure, link: string | null = null): string {
  const tries = failure.attempts && failure.attempts > 1 ? ` after ${failure.attempts} tries` : "";
  return voiceNotTranscribedLine(
    `${transcriptionFailureWords(failure)}${tries}`,
    transcriptionFailureCode(failure.reason ?? failure.code),
    link,
  );
}

/** EPIC-24 M37: the transcription source a not-transcribed note is filed with (it heads its Log entry). */
export function notTranscribedSource(failure: PhylaxTranscriptionFailure, attempts: number): string {
  const tries = attempts > 1 ? ` after ${attempts} tries` : "";
  const provider = failure.provider ? `, last ${failure.provider}` : "";
  return `not transcribed: ${transcriptionFailureWords(failure)}${tries}${provider}`;
}

/** Concise owner/admin notice, distinct from the customer copy. */
export function transcriptionOwnerNotice(event: TranscriptionFailureEvent): string {
  const provider = transcriptionProviderLabel(event.provider);
  if (event.reason === "provider_auth_failed") {
    return `⚠️ Phylax transcription is failing: the ${provider} key was rejected (ZT-401). Update it under Phylax settings.`;
  }
  return `⚠️ Phylax transcription is failing: the ${provider} key/account has no remaining credit (ZT-402). Add credits under Phylax settings.`;
}

export interface TranscriptionFailureObservation {
  tenantId: string;
  failure: PhylaxTranscriptionFailure;
}

/**
 * Emits the structured operator log line for every failure and throttles the
 * owner notification to once per reason per tenant per window (default 6h).
 * Injectable clock/adapter keep it unit-testable without timers or channels.
 */
export class TranscriptionFailureNotifier {
  private readonly notifiedAt = new Map<string, number>();

  constructor(
    private readonly notify?: (event: TranscriptionFailureEvent) => void | Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}

  observe({ tenantId, failure }: TranscriptionFailureObservation): TranscriptionFailureEvent {
    const reason = (failure.reason ?? failure.code ?? "unknown").trim().toLowerCase();
    const event: TranscriptionFailureEvent = {
      tenantId,
      provider: failure.provider ?? null,
      reason,
      httpStatus: failure.http_status ?? null,
      providerCode: failure.provider_code ?? null,
      attempts: failure.attempts ?? null,
      message: failure.message,
    };
    console.error(JSON.stringify({
      event: "transcription.failed",
      tenant_id: event.tenantId,
      provider: event.provider,
      reason: event.reason,
      http_status: event.httpStatus,
      provider_code: event.providerCode,
      attempts: event.attempts,
    }));
    if (reason !== "provider_credit_exhausted" && reason !== "provider_auth_failed") return event;
    const key = `${tenantId}:${reason}`;
    const last = this.notifiedAt.get(key);
    if (last !== undefined && this.now() - last < TRANSCRIPTION_FAILURE_NOTIFY_COOLDOWN_MS) return event;
    this.notifiedAt.set(key, this.now());
    try {
      void this.notify?.(event);
    } catch (error) {
      console.error("[phylax] transcription failure notification failed:", error);
    }
    return event;
  }
}

function asksForLatestVoiceTranscript(text: string): boolean {
  return /\b(transcript|transcription)\b/i.test(text)
    && /\b(audio|voice|note|latest|last|that)\b/i.test(text);
}

function transcriptReply(text: string): string {
  const maxChars = 3_500;
  const bounded = text.length <= maxChars
    ? text
    : `${text.slice(0, maxChars).trimEnd()}\n\n[…transcript continues in the filed Zenod memory]`;
  return `Transcript of your latest voice note:\n\n${bounded}`;
}

/** Keep typed audit/retry state while exposing only bounded Zenod copy. */
function safePortedChannelError(error: unknown): PhylaxChannelError {
  if (!(error instanceof PhylaxChannelError)) {
    return new PhylaxChannelError(
      "downstream_error",
      "Zenod could not process that message. Please try again.",
    );
  }
  const message = error.code === "unmatched_sender"
    ? "This channel is not connected to a Zenod account."
    : error.code === "invalid_input"
      ? "Zenod could not read that message safely. Please check it and try again."
      : error.code === "delivery_error"
        ? "Zenod could not deliver that reply. Please try again."
        : "Zenod could not process that message. Please try again.";
  return new PhylaxChannelError(error.code, message, error.audit, error.retryDisposition);
}

/**
 * The shipped channels organ, mounted without the old fused BrainEngine path.
 * It directly composes the existing Baileys store/session gateway, Telegram
 * gateway, and their shared transcription path; only tenant lookup/forwarding
 * is new.
 */
export class PhylaxPortedRuntime {
  readonly state: SqliteStateStore;
  readonly settings: Settings;
  readonly whatsappStore: WhatsAppStore;
  readonly whatsapp: WhatsAppGateway;
  readonly telegram: TelegramGateway;
  private readonly mediaCoalescingWindowMs: number;
  private readonly voiceProgressDelayMs: number;
  private readonly mediaInFlight = new Map<string, Promise<Awaited<ReturnType<PhylaxChannelsOrgan["receive"]>>>>();
  private readonly voiceAbortControllers = new Map<string, AbortController>();
  private voiceWorkerRunning = false;
  private voiceWorkerClosed = false;
  private voiceWorkerWakeRequested = false;
  private voiceWorkerPromise: Promise<void> | null = null;
  private lastVoiceTenantId: string | null = null;
  private readonly eventLoopHeartbeatIntervalMs: number;
  private readonly eventLoopHeartbeatStaleMs: number;
  private eventLoopHeartbeatAt = Date.now();
  private eventLoopHeartbeatTimer: NodeJS.Timeout | null = null;
  private readonly captureRetryTickMs: number;
  private unfiledAlertRunning = false;
  private captureRetryTimer: NodeJS.Timeout | null = null;
  private readonly probeVoiceDuration: (bytes: Buffer, fileName: string) => Promise<number | null>;
  private readonly onCaptureJobObserved?: (input: {
    tenantId: string;
    surface: "whatsapp" | "telegram";
    conversationKey: string;
    providerMessageId: string;
    jobId: string;
    terminal: boolean;
  }) => void;
  private readonly wakeCaptureTickets?: () => void;
  private readonly beginVoiceTranscriptionUsage?: (
    input: Omit<PhylaxTranscriptionUsageInput, "provider" | "model">,
  ) => PhylaxUsageClaim;
  private readonly completeVoiceTranscriptionUsage?: (
    claim: PhylaxUsageClaim,
    succeeded: boolean,
  ) => void;
  private readonly maintainVoiceTranscriptionUsage?: (claim: PhylaxUsageClaim) => () => void;

  constructor(
    readonly dataDir: string,
    readonly organ: PhylaxChannelsOrgan,
    env: NodeJS.ProcessEnv = process.env,
    adapters: {
      whatsappSocketFactory?: SocketFactory;
      /** EPIC-20 A9: socket factory for extra numbers' sessions (tests); defaults to the default number's factory. */
      whatsappSessionSocketFactory?: SocketFactory;
      /** EPIC-13 S2: hosted lines handle inbound on their own numbers (see WhatsAppGateway's hostedLineInbound). */
      hostedLineInbound?: ConstructorParameters<typeof WhatsAppGateway>[0]["hostedLineInbound"];
      telegramFetch?: typeof fetch;
      verifyInbound?: (input: {
        channel: "whatsapp" | "telegram";
        sender: string;
        username?: string | null;
        text: string;
      }) => Promise<string | null> | string | null;
      probeVoiceDuration?: (bytes: Buffer, fileName: string) => Promise<number | null>;
      observeCaptureJob?: (input: {
        tenantId: string;
        surface: "whatsapp" | "telegram";
        conversationKey: string;
        providerMessageId: string;
        jobId: string;
        terminal: boolean;
      }) => void;
      wakeCaptureTickets?: () => void;
      beginVoiceTranscriptionUsage?: (
        input: Omit<PhylaxTranscriptionUsageInput, "provider" | "model">,
      ) => PhylaxUsageClaim;
      completeVoiceTranscriptionUsage?: (
        claim: PhylaxUsageClaim,
        succeeded: boolean,
      ) => void;
      maintainVoiceTranscriptionUsage?: (claim: PhylaxUsageClaim) => () => void;
      beginDeliveryUsage?: (input: PhylaxDeliveryUsageInput) => PhylaxUsageClaim;
      completeDeliveryUsage?: (claim: PhylaxUsageClaim, providerReceiptId: string | null) => void;
      abandonDeliveryUsage?: (claim: PhylaxUsageClaim) => void;
      recoverDeliveryReceipt?: (input: {
        tenantId: string;
        providerMessageId: string;
        channel: "whatsapp" | "telegram";
      }) => string | null;
    } = {},
  ) {
    const configuredWindow = Number(env.PHYLAX_MEDIA_COALESCE_WINDOW_MS ?? 300_000);
    this.mediaCoalescingWindowMs = Number.isFinite(configuredWindow)
      ? Math.max(1_000, Math.min(configuredWindow, 3_600_000))
      : 300_000;
    const configuredProgressDelay = Number(env.PHYLAX_VOICE_PROGRESS_DELAY_MS ?? 5_000);
    this.voiceProgressDelayMs = Number.isFinite(configuredProgressDelay)
      ? Math.max(100, Math.min(configuredProgressDelay, 30_000))
      : 5_000;
    const configuredHeartbeatInterval = Number(env.PHYLAX_EVENT_LOOP_HEARTBEAT_INTERVAL_MS ?? 5_000);
    this.eventLoopHeartbeatIntervalMs = Number.isFinite(configuredHeartbeatInterval)
      ? Math.max(100, Math.min(configuredHeartbeatInterval, 60_000))
      : 5_000;
    const configuredCaptureRetryTick = Number(env.PHYLAX_CAPTURE_RETRY_TICK_MS ?? 30_000);
    this.captureRetryTickMs = Number.isFinite(configuredCaptureRetryTick)
      ? Math.max(1_000, Math.min(configuredCaptureRetryTick, 300_000))
      : 30_000;
    const configuredHeartbeatStale = Number(env.PHYLAX_EVENT_LOOP_HEARTBEAT_STALE_MS ?? 20_000);
    this.eventLoopHeartbeatStaleMs = Number.isFinite(configuredHeartbeatStale)
      ? Math.max(this.eventLoopHeartbeatIntervalMs * 2, Math.min(configuredHeartbeatStale, 300_000))
      : 20_000;
    this.probeVoiceDuration = adapters.probeVoiceDuration ?? ((bytes, fileName) =>
      probeAudioDurationSeconds(bytes, fileName));
    this.onCaptureJobObserved = adapters.observeCaptureJob;
    this.wakeCaptureTickets = adapters.wakeCaptureTickets;
    this.beginVoiceTranscriptionUsage = adapters.beginVoiceTranscriptionUsage;
    this.completeVoiceTranscriptionUsage = adapters.completeVoiceTranscriptionUsage;
    this.maintainVoiceTranscriptionUsage = adapters.maintainVoiceTranscriptionUsage;
    this.state = new SqliteStateStore(join(dataDir, "phylax-channels.sqlite"));
    this.settings = new Settings(this.state);
    this.settings.seedFromEnv(env);
    // In the full Phylax unit, the tenant resolver is the authorization gate.
    // Keep the provider gateways open to verified-candidate senders so a stale
    // legacy allowlist cannot reject a tenant before the tenant lookup runs.
    this.settings.setWhatsAppSettings({ acceptAll: true, groupsEnabled: false });
    this.settings.setTelegramSettings({ acceptAll: true });
    const whatsappPaths = phylaxWhatsAppPaths(dataDir);
    this.whatsappStore = new WhatsAppStore(whatsappPaths.store);
    const unavailableEngine = async () => {
      throw new Error("Phylax channel gateways use the tenant downstream seam, not a local BrainEngine");
    };
    this.whatsapp = new WhatsAppGateway({
      dataDir: whatsappPaths.root,
      settings: this.settings,
      store: this.whatsappStore,
      getEngine: unavailableEngine,
      recordPortedReplyDelivery: (inboundProviderMessageId, sentProviderMessageId) => {
        const tenantId = this.whatsappStore.channelAudit(inboundProviderMessageId)?.tenantId;
        if (!tenantId) return;
        this.organ.recordCaptureReceiptDelivery(
          "whatsapp",
          tenantId,
          inboundProviderMessageId,
          sentProviderMessageId,
        );
      },
      portedReplyIntentScope: (inboundProviderMessageId) => {
        const tenantId = this.whatsappStore.channelAudit(inboundProviderMessageId)?.tenantId;
        if (!tenantId) return null;
        return {
          tenantId,
          receiptEligible: this.organ.captureReceiptReady(
            "whatsapp",
            tenantId,
            inboundProviderMessageId,
          ),
        };
      },
      beginPortedDeliveryUsage: adapters.beginDeliveryUsage,
      completePortedDeliveryUsage: adapters.completeDeliveryUsage,
      onConnected: () => this.resumeReceiptsAfterReconnect(),
      portedInboundHandler: async ({ event, text, media, transcription, timing, progress }) => {
        const verificationReply = await adapters.verifyInbound?.({
          channel: "whatsapp",
          sender: event.senderId,
          text,
        });
        if (verificationReply) return { replyText: verificationReply };
        const normalizedText = text.trim().toLowerCase();
        if (!media && normalizedText === "confirm transcription") {
          return {
            replyText: "No confirmation is required. Zenod starts voice-note processing automatically.",
          };
        }
        if (!media && normalizedText === "cancel transcription") {
          const tenantId = await this.organ.tenantIdFor("whatsapp", event.senderId, event.chatId);
          const sender = normalizeWhatsAppIdentifier(event.senderId);
          const conversationKey = `whatsapp:${sender}`;
          const cancelled = this.whatsappStore.cancelLatestVoiceJob(tenantId, conversationKey);
          if (!cancelled) {
            return { replyText: "No pending voice transcription to cancel in this conversation." };
          }
          const activeController = this.voiceAbortControllers.get(cancelled.providerMessageId);
          // Replay the exact admission even while a controller exists. A
          // paused row is terminalized immediately; an active provider lease
          // rejects cancellation and remains owned by the worker, which
          // settles it after the abort.
          const cancelledUsage = this.beginVoiceTranscriptionUsage?.({
            tenantId: cancelled.tenantId,
            providerMessageId: cancelled.providerMessageId,
            custodyRef: `sha256:${cancelled.artifactSha256}`,
            durationSeconds: cancelled.durationSeconds,
          });
          if (cancelledUsage) this.completeVoiceTranscriptionUsage?.(cancelledUsage, false);
          activeController?.abort();
          return {
            replyText: "Cancelled the pending voice transcription. Nothing was sent to Zenod.",
          };
        }
        if (!media && asksForLatestVoiceTranscript(text)) {
          const tenantId = await this.organ.tenantIdFor("whatsapp", event.senderId, event.chatId);
          this.organ.recordInboundUsage({
            tenantId,
            providerMessageId: event.messageId,
            channel: "whatsapp",
          });
          const sender = normalizeWhatsAppIdentifier(event.senderId);
          const latest = this.whatsappStore.latestVoiceTranscript(tenantId, `whatsapp:${sender}`);
          const replyText = latest
            ? transcriptReply(latest.text)
            : "I do not have a completed voice-note transcript in this conversation yet.";
          // This is a Phylax-local read, but its outbound delivery still belongs
          // to the authenticated tenant and must pass through the same allowance,
          // audit, and recovery path as any downstream reply.
          this.whatsappStore.recordChannelForwarding({
            providerMessageId: event.messageId,
            tenantId,
            senderId: sender,
            transcriptProvenance: "phylax-persisted-voice-transcript",
            downstreamDestination: "phylax-local#voice-transcript",
            downstreamReceipt: latest
              ? { kind: "persisted_voice_transcript", id: latest.providerMessageId, status: "completed" }
              : { kind: "persisted_voice_transcript", status: "not_found" },
            replyText,
          });
          return {
            replyText,
          };
        }
        const senderTimestamp = normalizedWhatsAppSenderTimestamp(event.timestamp);
        const inbound = {
          channel: "whatsapp",
          sender: event.senderId,
          chatId: event.chatId,
          messageId: event.messageId,
          ...(senderTimestamp ? { senderTimestamp } : {}),
          ...(event.toNumber ? { toNumber: event.toNumber } : {}),
          ...(event.replyToMessageId ? { replyToMessageId: event.replyToMessageId } : {}),
          text,
          ...(media ? { media: {
            ...media,
            ...(event.mediaType === "ptt" || event.mediaType === "audio"
              ? { isVoiceNote: whatsAppAudioIsVoiceNote(event.mediaType, media.mimeType ?? event.mimeType) }
              : {}),
          } } : {}),
          ...(transcription
            ? {
                transcription: {
                  ...(text ? { text_transcript: text } : {}),
                  ...(transcription.provider ? { transcription_source: transcription.provider } : {}),
                  ...(transcription.failed ? { transcription_failed: transcription.failed } : {}),
                },
              }
            : {}),
        } as const;
        let mediaClaim: ReturnType<WhatsAppStore["claimMediaCoalescing"]> | null = null;
        let claimedTenantId: string | null = null;
        if (media?.bytes) {
          const tenantId = await this.organ.tenantIdFor("whatsapp", event.senderId, event.chatId);
          claimedTenantId = tenantId;
          const artifactSha256 = createHash("sha256").update(media.bytes).digest("hex");
          mediaClaim = this.whatsappStore.claimMediaCoalescing({
            providerMessageId: event.messageId,
            tenantId,
            channel: "whatsapp",
            artifactSha256,
            windowMs: this.mediaCoalescingWindowMs,
          });
          if (mediaClaim.role === "duplicate") {
            const canonicalInFlight = this.mediaInFlight.get(mediaClaim.canonicalProviderMessageId);
            if (canonicalInFlight) await canonicalInFlight.catch(() => undefined);
            const canonical = this.whatsappStore.channelAudit(mediaClaim.canonicalProviderMessageId);
            if (canonical) {
              this.whatsappStore.recordCoalescedChannelForwarding({
                providerMessageId: event.messageId,
                canonicalProviderMessageId: mediaClaim.canonicalProviderMessageId,
                artifactSha256,
                senderId: normalizeWhatsAppIdentifier(event.senderId),
                timing: { mediaDownloadMs: timing.mediaDownloadMs },
              });
            }
            return {
              replyText: canonical?.replyText ?? "",
              suppressReply: true,
              timing: { mediaDownloadMs: timing.mediaDownloadMs },
            };
          }
        }
        const isVoice = Boolean(media?.bytes && (
          media.mimeType?.toLowerCase().startsWith("audio/")
          || /\.(?:aac|flac|m4a|mp3|oga|ogg|opus|wav|webm)$/i.test(media.fileName?.trim() ?? "")
        ));
        if (mediaClaim?.role === "owner" && isVoice && media?.bytes) {
          const staged = await this.organ.stageVoice(inbound, claimedTenantId ?? undefined);
          const durationSeconds = await this.probeVoiceDuration(
            media.bytes,
            media.fileName?.trim() || `${event.messageId}.ogg`,
          );
          this.whatsappStore.createVoiceJob({
            providerMessageId: event.messageId,
            replyToMessageId: staged.replyToMessageId,
            tenantId: staged.tenantId,
            conversationKey: staged.conversationKey,
            senderId: staged.sender,
            chatId: staged.chatId,
            artifactRef: staged.artifactRef,
            artifactPath: staged.artifactPath,
            artifactSha256: staged.artifactSha256,
            mimeType: staged.mimeType,
            fileName: staged.fileName,
            captionText: staged.text,
            durationSeconds,
            state: "queued",
          });
          if (durationSeconds !== null && durationSeconds > LONG_NOTE_NOTICE_SECONDS && durationSeconds <= MAX_VOICE_TRANSCRIPTION_SECONDS) {
            // Fixed words and numbers: the health page reads this line to give a long note its transcribing time before "no reply".
            console.log(`[voice] long_note secs=${Math.round(durationSeconds)} eta_min=${longNoteEstimateMinutes(durationSeconds)}`);
          }
          return {
            deferred: true,
            replyText: durationSeconds !== null && durationSeconds > MAX_VOICE_TRANSCRIPTION_SECONDS
              ? voiceOverLimitReply(maxVoiceNoteWords())
              : durationSeconds !== null && durationSeconds > LONG_NOTE_NOTICE_SECONDS
                // EPIC-24 M36: a long note says so at once, with the minutes to wait, instead of "usually quick"
                ? longNoteNotice(durationSeconds)
                : VOICE_RECEIVED_REPLY,
            afterReply: () => this.kickVoiceWorker(),
            timing: { mediaDownloadMs: timing.mediaDownloadMs },
          };
        }
        const forwarding = (async () => {
          try {
            const result = await this.organ.receive(inbound, claimedTenantId ?? undefined);
            this.whatsappStore.recordChannelForwarding({
              providerMessageId: event.messageId,
              tenantId: result.tenantId,
              senderId: result.sender,
              transcriptText: result.handoff.text_transcript ?? null,
              transcriptProvenance:
                result.handoff.transcription_source ?? (media ? "whatsapp-media" : "whatsapp-text"),
              transcriptionFailureCode: result.handoff.transcription_failed?.code ?? null,
              artifactRef: result.handoff.artifact_ref ?? null,
              artifactSha256: result.artifactSha256,
              downstreamDestination: result.downstreamDestination,
              downstreamCorrelationId: result.downstreamCorrelationId,
              downstreamReceipt: result.downstreamReceipt,
              replyText: result.replyText,
              canonicalProviderMessageId: mediaClaim?.canonicalProviderMessageId ?? null,
              coalescingState: mediaClaim ? "owner" : null,
              timing: {
                mediaDownloadMs: timing.mediaDownloadMs,
                transcriptionQueueWaitMs: result.timing.transcriptionQueueWaitMs,
                transcriptionRuntimeMs: result.timing.transcriptionRuntimeMs,
                downstreamMs: result.timing.downstreamMs,
              },
            });
            if (mediaClaim) this.whatsappStore.completeMediaCoalescing(mediaClaim.canonicalProviderMessageId, "completed");
            this.observeCaptureJob("whatsapp", event.messageId, result);
            return result;
          } catch (error) {
            if (error instanceof PhylaxChannelError && error.audit) {
              this.whatsappStore.recordChannelFailure({
                providerMessageId: event.messageId,
                tenantId: error.audit.tenantId,
                senderId: error.audit.sender,
                transcriptText: error.audit.transcriptText,
                transcriptProvenance: error.audit.transcriptProvenance,
                transcriptionFailureCode: error.audit.transcriptionFailureCode,
                artifactRef: error.audit.artifactRef,
                artifactSha256: error.audit.artifactSha256,
                downstreamDestination: error.audit.downstreamDestination,
                downstreamCorrelationId: error.audit.downstreamCorrelationId,
                downstreamReceipt: error.audit.downstreamReceipt,
                canonicalProviderMessageId: mediaClaim?.canonicalProviderMessageId ?? null,
                coalescingState: mediaClaim ? "owner" : null,
                failureStage: error.audit.failureStage,
                failureCode: error.audit.failureCode,
                timing: {
                  mediaDownloadMs: timing.mediaDownloadMs,
                  transcriptionQueueWaitMs: error.audit.timing.transcriptionQueueWaitMs,
                  transcriptionRuntimeMs: error.audit.timing.transcriptionRuntimeMs,
                  downstreamMs: error.audit.timing.downstreamMs,
                },
              });
            }
            if (mediaClaim) this.whatsappStore.completeMediaCoalescing(mediaClaim.canonicalProviderMessageId, "failed");
            throw safePortedChannelError(error);
          }
        })();
        if (mediaClaim) this.mediaInFlight.set(mediaClaim.canonicalProviderMessageId, forwarding);
        let forwardingSettled = false;
        let progressPromise: Promise<void> | null = null;
        const progressTimer = mediaClaim?.role === "owner" && isVoice
          ? setTimeout(() => {
              if (forwardingSettled) return;
              progressPromise = progress(VOICE_STILL_WORKING_REPLY)
                .catch((error) => console.warn("[phylax] voice progress receipt failed:", error));
            }, this.voiceProgressDelayMs)
          : null;
        progressTimer?.unref?.();
        let forwarded: Awaited<typeof forwarding>;
        try {
          forwarded = await forwarding;
        } finally {
          forwardingSettled = true;
          if (progressTimer) clearTimeout(progressTimer);
          if (progressPromise) await progressPromise;
          if (mediaClaim) this.mediaInFlight.delete(mediaClaim.canonicalProviderMessageId);
        }
        return {
          replyText: forwarded.replyText,
          ...(forwarded.silent ? { suppressReply: true } : {}),
          ...(forwarded.afterReply ? { afterReply: forwarded.afterReply } : {}),
          timing: {
            mediaDownloadMs: timing.mediaDownloadMs,
            transcriptionQueueWaitMs: forwarded.timing.transcriptionQueueWaitMs,
            transcriptionRuntimeMs: forwarded.timing.transcriptionRuntimeMs,
            downstreamMs: forwarded.timing.downstreamMs,
          },
        };
      },
      ...(adapters.whatsappSocketFactory ? { socketFactory: adapters.whatsappSocketFactory } : {}),
      ...(adapters.hostedLineInbound ? { hostedLineInbound: adapters.hostedLineInbound } : {}),
      extraNumberSenderAllowed: async (event, sessionTenantId) =>
        (await this.organ.tenantIdFor("whatsapp", event.senderId, event.chatId)) === sessionTenantId,
      // EPIC-20 A9: more numbers on one account (agent_team E60-S18); off with PHYLAX_WHATSAPP_EXTRA_NUMBERS=0.
      ...(process.env.PHYLAX_WHATSAPP_EXTRA_NUMBERS === "0"
        ? {}
        : {
            sessions: new WhatsAppSessionPool({
              root: whatsappPaths.root,
              socketFactory: adapters.whatsappSessionSocketFactory ?? adapters.whatsappSocketFactory ?? defaultSocketFactory,
              // EPIC-13 S2: a hosted-lines server may let one account hold more lines; default stays 4.
              ...(Number(process.env.PHYLAX_WHATSAPP_MAX_EXTRA_NUMBERS) > 0
                ? { maxPerTenant: Math.min(50, Math.floor(Number(process.env.PHYLAX_WHATSAPP_MAX_EXTRA_NUMBERS))) }
                : {}),
            }),
          }),
    });
    this.telegram = new TelegramGateway({
      settings: this.settings,
      getEngine: unavailableEngine,
      dataDir: join(dataDir, "telegram"),
      beginPortedDeliveryUsage: adapters.beginDeliveryUsage,
      completePortedDeliveryUsage: adapters.completeDeliveryUsage,
      abandonPortedDeliveryUsage: adapters.abandonDeliveryUsage,
      portedInboundHandler: async ({ sender, username, chatId, messageId, text, media, transcription }) => {
        const verificationReply = await adapters.verifyInbound?.({
          channel: "telegram",
          sender,
          username,
          text,
        });
        if (verificationReply) return { replyText: verificationReply };
        try {
          const forwarded = await this.organ.receive({
            channel: "telegram",
            sender,
            chatId,
            messageId,
            text,
            ...(media ? { media } : {}),
            ...(transcription
              ? {
                  transcription: {
                    ...(text ? { text_transcript: text } : {}),
                    ...(transcription.provider ? { transcription_source: transcription.provider } : {}),
                    ...(transcription.failed ? { transcription_failed: transcription.failed } : {}),
                  },
                }
              : {}),
          });
          this.observeCaptureJob("telegram", messageId, forwarded);
          return {
            replyText: forwarded.replyText,
            tenantId: forwarded.tenantId,
            ...(forwarded.afterReply ? { afterReply: forwarded.afterReply } : {}),
          };
        } catch (error) {
          throw safePortedChannelError(error);
        }
      },
      ...(adapters.telegramFetch ? { fetchImpl: adapters.telegramFetch } : {}),
    });
    this.organ.setTerminalReceiptDelivery(async (channel, recipient, text, captureProviderMessageId, tenantId) => {
      // ZAL-A16: a receipt sent before the link opens would fail with
      // "Connection Closed" and never be retried. Hold it until reconnect.
      if (channel === "whatsapp" && !this.whatsapp.isConnected()) {
        throw new PhylaxChannelNotConnectedError("whatsapp");
      }
      const delivery = channel === "whatsapp"
        ? await this.whatsapp.sendText(recipient, text, captureProviderMessageId, tenantId)
        : await this.telegram.sendText(recipient, text, tenantId, captureProviderMessageId);
      this.wakeCaptureTickets?.();
      return delivery;
    });
    this.organ.setTerminalReceiptRecovery(async (
      channel,
      tenantId,
      captureProviderMessageId,
      recipient,
      text,
    ) => {
      if (channel === "whatsapp") {
        return this.whatsapp.recoverPortedReceipt(
          tenantId,
          captureProviderMessageId,
          { recipient, text },
        );
      }
      return adapters.recoverDeliveryReceipt?.({
        tenantId,
        providerMessageId: `${captureProviderMessageId}:terminal`,
        channel: "telegram",
      }) ?? null;
    });
    queueMicrotask(() => this.kickVoiceWorker());
  }

  private kickVoiceWorker(): void {
    if (this.voiceWorkerClosed) return;
    this.voiceWorkerWakeRequested = true;
    if (this.voiceWorkerRunning) return;
    this.voiceWorkerRunning = true;
    this.voiceWorkerPromise = (async () => {
      try {
        do {
          this.voiceWorkerWakeRequested = false;
          await this.runVoiceWorker();
        } while (this.voiceWorkerWakeRequested && !this.voiceWorkerClosed);
      } finally {
        this.voiceWorkerRunning = false;
        this.voiceWorkerPromise = null;
        if (this.voiceWorkerWakeRequested && !this.voiceWorkerClosed) this.kickVoiceWorker();
      }
    })();
  }

  private async runVoiceWorker(): Promise<void> {
    for (;;) {
      if (this.voiceWorkerClosed) return;
      const job = this.whatsappStore.claimNextVoiceJob(this.lastVoiceTenantId);
      if (!job) return;
      this.lastVoiceTenantId = job.tenantId;
      const controller = new AbortController();
      this.voiceAbortControllers.set(job.providerMessageId, controller);
      let usageClaim: PhylaxUsageClaim | undefined;
      let usageSettled = false;
      try {
        let transcription: PhylaxTranscriptionReceipt;
        if (job.state === "transcribed") {
          transcription = (job.transcription ?? {}) as PhylaxTranscriptionReceipt;
          // A kept note handed back for a save retry (ZAL-A10) settled its
          // transcription allowance before its first forward. Settling again
          // can only pause it for good, and the oldest job would block the rest.
          const retriedCapture = this.whatsappStore.voiceCaptureRetryCount(job.providerMessageId) > 0;
          if (!retriedCapture && !transcription.transcription_failed) {
            usageClaim = this.beginVoiceTranscriptionUsage?.({
              tenantId: job.tenantId,
              providerMessageId: job.providerMessageId,
              custodyRef: `sha256:${job.artifactSha256}`,
              durationSeconds: job.durationSeconds,
              persistedResult: true,
            });
            if (usageClaim?.state === "paused") return;
            this.completeVoiceTranscriptionUsage?.(
              usageClaim!,
              Boolean(transcription.text_transcript?.trim()),
            );
            usageSettled = Boolean(usageClaim);
          }
        } else {
          if (job.durationSeconds !== null && job.durationSeconds > MAX_VOICE_TRANSCRIPTION_SECONDS) {
            transcription = {
              duration_seconds: job.durationSeconds,
              transcription_failed: {
                code: "duration_limit",
                message: `audio exceeds Zenod's ${maxVoiceNoteWords()} transcription limit`,
              },
            };
          } else {
            usageClaim = this.beginVoiceTranscriptionUsage?.({
              tenantId: job.tenantId,
              providerMessageId: job.providerMessageId,
              custodyRef: `sha256:${job.artifactSha256}`,
              durationSeconds: job.durationSeconds,
            });
            if (usageClaim?.state === "paused") {
              this.whatsappStore.requeueInterruptedVoiceJob(job.providerMessageId);
              return;
            }
            const bytes = await readFile(job.artifactPath);
            const stopLeaseMaintenance = usageClaim
              ? this.maintainVoiceTranscriptionUsage?.(usageClaim)
              : undefined;
            try {
              transcription = {
                ...(await this.organ.transcribeStagedVoice({
                  tenantId: job.tenantId,
                  bytes,
                  mimeType: job.mimeType,
                  fileName: job.fileName,
                  durationSeconds: job.durationSeconds,
                }, controller.signal)),
                duration_seconds: job.durationSeconds,
              };
            } finally {
              stopLeaseMaintenance?.();
            }
          }
          // EPIC-24 M36: a stop (a deploy, a restart) aborts the running transcription, and the transcriber answers an abort
          // with a failure receipt instead of throwing. Treated as a failed note, the owner got "could not finish
          // transcribing" and the note was lost (a 2 hour note, 23 Nov). A stop puts the job back in the queue instead.
          if (controller.signal.aborted && this.voiceWorkerClosed) throw new Error("voice worker stopped while transcribing");
          if (this.whatsappStore.voiceJob(job.providerMessageId)?.state === "cancelled") {
            if (usageClaim) {
              this.completeVoiceTranscriptionUsage?.(
                usageClaim,
                Boolean(transcription.text_transcript?.trim()),
              );
              usageSettled = true;
            }
            continue;
          }
          const skippedForDuration = transcription.transcription_failed?.code === "duration_limit";
          let notTranscribed: WhatsAppVoiceFailureDetail | undefined;
          if (!skippedForDuration && (transcription.transcription_failed || !transcription.text_transcript?.trim())) {
            if (usageClaim) {
              this.completeVoiceTranscriptionUsage?.(usageClaim, false);
              usageSettled = true;
            }
            const failure: PhylaxTranscriptionFailure = transcription.transcription_failed ?? {
              code: "empty_transcript",
              reason: "empty_transcript",
              message: "transcription returned empty text",
              provider: transcription.transcription_source ?? "phylax",
            };
            // EPIC-24 M41: every failure names its provider (or "phylax" for our own step), never null.
            const detail: WhatsAppVoiceFailureDetail = {
              reason: failure.reason ?? failure.code,
              provider: failure.provider ?? transcription.transcription_source ?? "phylax",
              httpStatus: failure.http_status ?? null,
              providerCode: failure.provider_code ?? null,
              message: failure.message,
            };
            // EPIC-24 M37: a failure that can pass is tried again by itself (bounded, growing waits; the
            // capture retry tick requeues it) and the owner is told once what failed and that the audio is
            // kept. Any other failure, or the last try, files the note as not transcribed, pointing to its audio.
            const now = Date.now();
            if (isRetryableTranscriptionFailure(detail.reason) && job.attempts < MAX_TRANSCRIPTION_ATTEMPTS) {
              const waitMs = TRANSCRIPTION_RETRY_DELAYS_MS[Math.min(Math.max(job.attempts, 1), TRANSCRIPTION_RETRY_DELAYS_MS.length) - 1]!;
              console.log(JSON.stringify({
                event: "transcription.retry_scheduled",
                provider_message_id: job.providerMessageId,
                attempt: job.attempts,
                reason: detail.reason,
                provider: detail.provider,
                provider_code: detail.providerCode,
                message: detail.message?.slice(0, 300) ?? null,
                retry_in_min: Math.round(waitMs / 60_000),
              }));
              this.whatsappStore.queueVoiceFailureReply(
                job.providerMessageId,
                voiceTranscriptionRetryReply(failure, waitMs),
                now,
                detail,
              );
              await this.whatsapp.drainMediaRecovery();
              continue;
            }
            notTranscribed = detail;
            transcription = {
              duration_seconds: job.durationSeconds,
              transcription_source: notTranscribedSource(failure, job.attempts),
              transcription_failed: { ...failure, attempts: job.attempts },
            } as PhylaxTranscriptionReceipt;
            console.log(JSON.stringify({
              event: "transcription.filed_not_transcribed",
              provider_message_id: job.providerMessageId,
              attempts: job.attempts,
              reason: detail.reason,
              provider: detail.provider,
              provider_code: detail.providerCode,
              message: detail.message?.slice(0, 300) ?? null,
            }));
          }
          if (!this.whatsappStore.persistVoiceTranscript(
            job.providerMessageId,
            transcription as unknown as Record<string, unknown>,
            Date.now(),
            notTranscribed,
          )) {
            if (usageClaim) {
              this.completeVoiceTranscriptionUsage?.(usageClaim, true);
              usageSettled = true;
            }
            continue;
          }
          if (usageClaim) {
            this.completeVoiceTranscriptionUsage?.(usageClaim, true);
            usageSettled = true;
          }
        }
        if (!transcription.text_transcript?.trim() && !transcription.transcription_failed) {
          this.whatsappStore.queueVoiceFailureReply(
            job.providerMessageId,
            VOICE_EMPTY_TRANSCRIPT_REPLY,
          );
          await this.whatsapp.drainMediaRecovery();
          continue;
        }
        if (!this.whatsappStore.claimVoiceRingHandoff(job.providerMessageId)) continue;
        const source = this.whatsappStore.inboundMediaIdentity(job.providerMessageId);
        const staged: PhylaxStagedVoice = {
          senderTimestamp: source?.senderTimestamp,
          ...(source?.toNumber ? { toNumber: source.toNumber } : {}),
          ...(source?.mediaType === "ptt" || source?.mediaType === "audio"
            ? { isVoiceNote: whatsAppAudioIsVoiceNote(source.mediaType, job.mimeType) }
            : {}),
          tenantId: job.tenantId,
          sender: job.senderId,
          chatId: job.chatId,
          messageId: job.providerMessageId,
          replyToMessageId: job.replyToMessageId,
          conversationKey: job.conversationKey,
          artifactRef: job.artifactRef,
          artifactPath: job.artifactPath,
          artifactSha256: job.artifactSha256,
          mimeType: job.mimeType,
          fileName: job.fileName,
          text: job.captionText,
        };
        const result = await this.organ.forwardStagedVoice(staged, transcription);
        this.observeCaptureJob("whatsapp", job.providerMessageId, result);
        this.whatsappStore.recordChannelForwarding({
          providerMessageId: job.providerMessageId,
          tenantId: result.tenantId,
          senderId: result.sender,
          transcriptText: result.handoff.text_transcript ?? null,
          transcriptProvenance: result.handoff.transcription_source ?? "whatsapp-media",
          transcriptionFailureCode: null,
          artifactRef: result.handoff.artifact_ref ?? null,
          artifactSha256: job.artifactSha256,
          downstreamDestination: result.downstreamDestination,
          downstreamCorrelationId: result.downstreamCorrelationId,
          downstreamReceipt: result.downstreamReceipt,
          replyText: result.replyText,
          canonicalProviderMessageId: job.providerMessageId,
          coalescingState: "owner",
          timing: {
            transcriptionQueueWaitMs: result.timing.transcriptionQueueWaitMs,
            transcriptionRuntimeMs: result.timing.transcriptionRuntimeMs,
            downstreamMs: result.timing.downstreamMs,
          },
        });
        this.whatsappStore.reconcileVoiceCoalescedFollowers(job.providerMessageId);
        const failedNote = transcription.transcription_failed && transcription.transcription_failed.code !== "duration_limit"
          ? transcription.transcription_failed
          : null;
        this.whatsappStore.completeVoiceRingHandoff(
          job.providerMessageId,
          // E7-S35: one line, what failed and the link to the note that keeps the audio.
          failedNote ? voiceNotTranscribedReply(failedNote, entryLinkIn(result.replyText)) : result.replyText,
        );
        await this.whatsapp.drainMediaRecovery();
        result.afterReply?.();
      } catch (error) {
        if (usageClaim && !usageSettled) {
          try {
            this.completeVoiceTranscriptionUsage?.(usageClaim, false);
          } catch {
            // Preserve the original channel failure; the ledger lease remains
            // durable and can be reconciled from the persisted job on restart.
          }
        }
        const current = this.whatsappStore.voiceJob(job.providerMessageId);
        if (current?.state === "cancelled") continue;
        if (this.voiceWorkerClosed && current?.state === "transcribing") {
          this.whatsappStore.requeueInterruptedVoiceJob(job.providerMessageId);
          continue;
        }
        // The transcript is already durable. A temporary local-ledger
        // settlement failure must not relabel it failed or call STT again.
        // Leave it transcribed so the next wake/restart settles and forwards.
        if (current?.state === "transcribed") return;
        if (current?.state === "forwarding") {
          if (
            error instanceof PhylaxChannelError
            && error.retryDisposition === "idempotent_capture"
          ) {
            // The transcript is kept and the save is keyed, so it is retried by
            // itself (retryDueVoiceCaptures). A rejected credential keeps its own
            // reconnect text; a reconnect from settings retries at once.
            this.whatsappStore.deferIdempotentVoiceCapture(
              job.providerMessageId,
              error.audit?.failureCode === "downstream_unauthorized" ? error.message : CAPTURE_RETRY_NOTICE,
            );
          } else {
            this.whatsappStore.markVoiceRingOutcomeUnknown(job.providerMessageId);
          }
        } else {
          this.whatsappStore.queueVoiceFailureReply(
            job.providerMessageId,
            CAPTURE_NOT_SAVED_REPLY,
          );
        }
        await this.whatsapp.drainMediaRecovery();
      } finally {
        this.voiceAbortControllers.delete(job.providerMessageId);
      }
    }
  }

  retryPendingVoiceCaptures(tenantId: string): number {
    const resumed = this.whatsappStore.resumeIdempotentVoiceCaptures(tenantId);
    if (resumed > 0) this.kickVoiceWorker();
    return resumed;
  }

  /**
   * ZAL-A15 + EPIC-24 M37: voice notes of the last 7 days whose transcription failed for a reason that can
   * pass are transcribed again when their next try is due (at boot and on every capture retry tick).
   */
  retryFailedTranscriptions(now = Date.now()): number {
    if (this.voiceWorkerClosed) return 0;
    const requeued = this.whatsappStore.requeueDueFailedTranscriptions(
      now - 7 * 24 * 60 * 60_000,
      (path) => existsSync(path),
      now,
    );
    if (requeued.length) {
      console.log(JSON.stringify({ event: "transcription.retry", requeued: requeued.length, provider_message_ids: requeued }));
      this.kickVoiceWorker();
    }
    return requeued.length;
  }

  /** Hand kept voice notes whose next retry is due back to the voice worker. */
  retryDueVoiceCaptures(now = Date.now()): number {
    if (this.voiceWorkerClosed) return 0;
    const resumed = this.whatsappStore.resumeDueVoiceCaptureRetries(now);
    if (resumed > 0) this.kickVoiceWorker();
    return resumed;
  }

  /**
   * EPIC-20 A12 (Jordi, agent_team E6-S304: "tell him when a voice note never arrives"): a voice note that reached the
   * gateway and is still not filed 45 minutes later gets one WhatsApp line in its own chat, so the sender hears within
   * the hour. The line is up (the note just came in through it); while it is not, the note waits for the next tick.
   * Once per note (whatsapp_unfiled_voice_alerts); `[ops-alert] voice unfiled` for the health page and the watchdog.
   */
  async alertUnfiledVoiceNotes(now = Date.now()): Promise<number> {
    if (this.unfiledAlertRunning) return 0;
    this.unfiledAlertRunning = true;
    let sent = 0;
    try {
      for (const note of this.whatsappStore.unfiledVoiceNotes(now)) {
        if (note.alerted) continue;
        if (!this.whatsapp.isConnected()) break;
        const text = voiceNotFiledReply(note.receivedAt, note.durationSeconds, note.state !== "not_staged");
        try {
          const delivery = await this.whatsapp.sendText(note.chatId, text, undefined, note.tenantId ?? undefined);
          this.whatsappStore.markUnfiledVoiceAlerted(note.providerMessageId, now, delivery.sentMessageId ?? null, null);
          sent += 1;
          console.log(`[ops-alert] voice unfiled state=${note.state} age_min=${Math.round((now - note.receivedAt) / 60_000)} told=yes`);
        } catch (error) {
          console.log(`[ops-alert] voice unfiled state=${note.state} age_min=${Math.round((now - note.receivedAt) / 60_000)} told=no error=${(error as Error).message?.slice(0, 120)}`);
        }
      }
    } finally {
      this.unfiledAlertRunning = false;
    }
    return sent;
  }

  private startCaptureRetryTimer(): void {
    if (this.captureRetryTimer) return;
    this.captureRetryTimer = setInterval(() => {
      try {
        this.retryDueVoiceCaptures();
        this.retryFailedTranscriptions();
        void this.alertUnfiledVoiceNotes().catch((error) => console.error("[phylax] unfiled voice note check failed:", error));
      } catch (error) {
        console.error("[phylax] voice capture retry tick failed:", error);
      }
    }, this.captureRetryTickMs);
    this.captureRetryTimer.unref();
  }

  /** ZAL-A16: send the "Saved" receipts that were held while WhatsApp was down. */
  private resumeReceiptsAfterReconnect(): void {
    void this.organ.resumePendingCaptures().then((receipts) => {
      console.log(JSON.stringify({ event: "terminal_receipt.retry_after_reconnect", channel: "whatsapp", receipts }));
    }).catch((error) => console.error("[phylax] receipt retry after reconnect failed:", error));
  }

  wakeAllowanceWork(): void {
    this.kickVoiceWorker();
    void this.organ.resumePendingCaptures();
  }

  private observeCaptureJob(
    surface: "whatsapp" | "telegram",
    providerMessageId: string,
    receipt: PhylaxInboundReceipt,
  ): void {
    const structured = receipt.downstream.structuredContent;
    if (!structured || typeof structured !== "object" || Array.isArray(structured)) return;
    const candidate = structured as Record<string, unknown>;
    const jobId = candidate.ticket_id ?? candidate.jobId;
    const kind = candidate.kind;
    const state = candidate.state ?? candidate.status;
    if (
      typeof jobId !== "string"
      || !jobId.trim()
      || (kind !== undefined && kind !== "store" && kind !== "media_ingest")
      || !["accepted", "queued", "polling", "running", "done"].includes(String(state))
    ) return;
    this.onCaptureJobObserved?.({
      tenantId: receipt.tenantId,
      surface,
      conversationKey: `${surface}:${receipt.sender}`,
      providerMessageId,
      jobId: jobId.trim(),
      terminal: state === "done",
    });
  }

  async start(): Promise<void> {
    this.startEventLoopHeartbeat();
    await this.whatsapp.startIfEnabled();
    // EPIC-20 A9: reconnect the extra numbers paired before; a failure there never holds the default number.
    void this.whatsapp.sessions?.startAll().catch((error: unknown) => {
      console.error("[whatsapp] extra numbers could not start:", error);
    });
    await this.telegram.startIfEnabled();
    await this.organ.resumePendingCaptures();
    const resumed = this.retryDueVoiceCaptures();
    if (resumed > 0) console.log(`[phylax] resumed ${resumed} kept voice note(s) for a save retry`);
    this.retryFailedTranscriptions();
    this.startCaptureRetryTimer();
  }

  workerHealth(now = Date.now()): {
    status: "ok" | "degraded";
    lastHeartbeatAt: number;
    staleAfterMs: number;
  } {
    return {
      status: now - this.eventLoopHeartbeatAt <= this.eventLoopHeartbeatStaleMs ? "ok" : "degraded",
      lastHeartbeatAt: this.eventLoopHeartbeatAt,
      staleAfterMs: this.eventLoopHeartbeatStaleMs,
    };
  }

  private startEventLoopHeartbeat(): void {
    if (this.eventLoopHeartbeatTimer) return;
    this.eventLoopHeartbeatAt = Date.now();
    this.eventLoopHeartbeatTimer = setInterval(() => {
      this.eventLoopHeartbeatAt = Date.now();
    }, this.eventLoopHeartbeatIntervalMs);
    this.eventLoopHeartbeatTimer.unref();
  }

  delivery(tenantId?: string): PhylaxTenantDelivery {
    return {
      send: async (channel, recipient, text, image, from) => {
        if (from && channel !== "whatsapp") {
          throw new PhylaxChannelError("invalid_input", "from applies to WhatsApp only");
        }
        let fromNumber: string | null = null;
        let sentMessageId: string;
        if (channel === "whatsapp") {
          try {
            const sent = await this.whatsapp.sendText(recipient, text, undefined, tenantId, image, from);
            sentMessageId = sent.sentMessageId;
            fromNumber = sent.fromNumber ?? this.whatsapp.sharedNumber();
          } catch (error) {
            if (error instanceof WhatsAppSessionError) throw new PhylaxChannelError("invalid_input", error.message);
            throw error;
          }
        } else {
          sentMessageId = (await this.telegram.sendText(recipient, text, tenantId)).sentMessageId;
        }
        return {
          channel,
          recipient,
          sentMessageId,
          status: "sent",
          at: new Date().toISOString(),
          ...(channel === "whatsapp" ? { from: fromNumber } : {}),
        } satisfies PhylaxDeliveryReceipt;
      },
      status: () => ({ whatsapp: this.whatsapp.status(), telegram: this.telegram.status() }),
    };
  }

  async close(): Promise<void> {
    this.voiceWorkerClosed = true;
    if (this.eventLoopHeartbeatTimer) clearInterval(this.eventLoopHeartbeatTimer);
    this.eventLoopHeartbeatTimer = null;
    if (this.captureRetryTimer) clearInterval(this.captureRetryTimer);
    this.captureRetryTimer = null;
    for (const controller of this.voiceAbortControllers.values()) controller.abort();
    const failures: unknown[] = [];
    const voiceDrain = (async (): Promise<void> => {
      if (!this.voiceWorkerPromise) return;
      let timer: NodeJS.Timeout | null = null;
      try {
        await Promise.race([
          this.voiceWorkerPromise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Phylax voice worker did not stop within 5000ms")), 5_000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
    for (
      const result of await Promise.allSettled([
        this.whatsapp.close(),
        this.whatsapp.sessions?.close() ?? Promise.resolve(),
        this.telegram.close(),
        voiceDrain,
      ])
    ) {
      if (result.status === "rejected") failures.push(result.reason);
    }
    try {
      this.whatsappStore.close();
    } catch (error) {
      failures.push(error);
    }
    try {
      this.state.close();
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.organ.close();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length > 0) throw new AggregateError(failures, "Phylax channel shutdown failed");
  }
}

/** Existing whatsapp-connect.tsx calls these exact ported API shapes. */
export function mountPhylaxAdminChannelRoutes<E extends Env>(app: Hono<E>, runtime: PhylaxPortedRuntime): void {
  // EPIC-20: the owner gets the service number in full (for its wa.me link); callers mount this behind the admin gate.
  app.get("/api/whatsapp/status", (c) =>
    c.json({ ...runtime.whatsapp.status(), sharedNumber: runtime.whatsapp.sharedNumber() }),
  );
  app.get("/api/telegram/status", (c) => c.json(runtime.telegram.status()));
  app.put("/api/whatsapp/settings", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const next = runtime.settings.setWhatsAppSettings(body);
    if (next.enabled && next.providerMode === "self_host_dev") {
      await runtime.whatsapp.startIfEnabled();
      await runtime.whatsapp.refreshAllowedSenderAliases();
    } else {
      await runtime.whatsapp.disconnect({ keepEnabled: next.enabled });
    }
    return c.json(runtime.whatsapp.status());
  });
  app.post("/api/whatsapp/pair", async (c) => {
    await runtime.whatsapp.pair();
    await runtime.whatsapp.waitForPairingSignal();
    return c.json(runtime.whatsapp.status());
  });
  app.post("/api/whatsapp/disconnect", async (c) => {
    await runtime.whatsapp.disconnect();
    return c.json(runtime.whatsapp.status());
  });
  app.post("/api/whatsapp/reset-session", async (c) => {
    const body = await c.req.json<{ confirm?: string }>().catch(() => ({} as { confirm?: string }));
    if (body.confirm !== "RESET") return c.json({ error: "confirm must be RESET" }, 400);
    await runtime.whatsapp.resetSession();
    return c.json(runtime.whatsapp.status());
  });
  app.put("/api/telegram/settings", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    runtime.settings.setTelegramSettings(body);
    await runtime.telegram.close();
    await runtime.telegram.startIfEnabled();
    return c.json(runtime.telegram.status());
  });
}
