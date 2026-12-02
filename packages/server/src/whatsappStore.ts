import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { maskPhoneNumber, normalizeWhatsAppIdentifier } from "./whatsappConfig.js";

export interface WhatsAppInboundEvent {
  messageId: string;
  replyToMessageId?: string | null;
  chatId: string;
  senderId: string;
  senderName: string;
  chatName: string;
  isGroup: boolean;
  timestamp: unknown;
  body: string;
  hasMedia: boolean;
  mediaType: string | null;
  mimeType: string | null;
  fileName: string | null;
  mediaRaw?: unknown;
  raw?: unknown;
  /** EPIC-20 A9: the account number the message was sent TO (`+<digits>`), when known. */
  toNumber?: string | null;
  /** EPIC-20 A9: the extra number's session it arrived on; null or absent for the default Zenod number. */
  sessionId?: string | null;
}

export interface RecordInboundResult {
  inserted: boolean;
  direction: "inbound";
}

export interface WhatsAppStoreDiagnostics {
  inboundMessages: number;
  outboundAudits: number;
  processingCounts: Record<string, number>;
  outboundCounts: Record<string, number>;
  lastInbound: {
    at: number;
    sender: string | null;
    status: string;
    isGroup: boolean;
  } | null;
  lastOutbound: {
    at: number;
    status: string;
  } | null;
}

export interface WhatsAppOutboundIntent {
  intentId: string;
  sourceMessageId: string;
  tenantId: string | null;
  providerMessageId: string;
  sentProviderMessageId: string | null;
  chatId: string;
  contactId: string | null;
  bodyText: string;
  successStatus: string;
  receiptEligible: boolean;
  state: "pending" | "sent";
  errorText: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface WhatsAppDigestStatus {
  messageId: string;
  chatId: string;
  contactId: string | null;
  receivedAt: number;
  messageTimestamp: number | null;
  mediaType: string | null;
  status: string;
  lastReport: {
    at: number;
    status: string;
    bodyText: string;
    errorText: string | null;
  } | null;
}

export interface WhatsAppTranscriptEntry {
  direction: "inbound" | "outbound";
  at: number;
  messageId: string | null;
  chatId: string;
  contactId: string | null;
  bodyText: string;
  status: string;
  mediaType: string | null;
  sentMessageId?: string | null;
  media?: WhatsAppTranscriptMedia[];
  linkedReceipts?: WhatsAppTranscriptReceipt[];
  linkedFollowUps?: WhatsAppTranscriptFollowUp[];
  channelAudit?: WhatsAppChannelAuditRecord;
  mediaRecovery?: WhatsAppMediaRecoveryRecord;
  mediaCoalescing?: WhatsAppMediaCoalescingRecord;
}

export interface WhatsAppTranscriptMedia {
  mediaId: number;
  mediaType: string;
  mimeType: string | null;
  fileName: string | null;
  storageStatus: string;
}

export interface WhatsAppTranscriptReceipt {
  at: number;
  status: string;
  sentMessageId: string | null;
  bodyText: string;
  driveLinks: string[];
  driveFileIds: string[];
  vaultEvidenceRefs: string[];
  vaultRevisions: string[];
  vaultCommits: string[];
  vaultLinks: string[];
}

export interface WhatsAppTranscriptFollowUp {
  at: number;
  messageId: string;
  bodyText: string;
}

export interface WhatsAppMediaFollowUpLink {
  mediaMessageId: string;
  followupMessageId: string;
  mediaType: string | null;
  mediaStatus: string;
  mediaReceivedAt: number;
  ageMs: number;
  followupText: string;
}

export interface WhatsAppTranscriptQuery {
  sinceMs?: number;
  /** Internal tenant scope. Applied inside each transcript source before LIMIT. */
  tenantId?: string;
  contactId?: string;
  chatId?: string;
  messageId?: string;
  limit?: number;
}

export interface WhatsAppNotificationEntry {
  notificationId: string;
  channel: "whatsapp";
  at: number;
  messageId: string | null;
  sentMessageId: string | null;
  chatId: string;
  contactId: string | null;
  bodyText: string;
  status: string;
  errorText: string | null;
}

export interface WhatsAppNotificationQuery {
  sinceMs?: number;
  contactId?: string;
  chatId?: string;
  query?: string;
  limit?: number;
}

export type WhatsAppChannelLifecycle = "forwarded" | "replied" | "failed" | "interrupted" | "coalesced";

export interface WhatsAppChannelAuditInput {
  providerMessageId: string;
  tenantId: string;
  senderId: string;
  transcriptText?: string | null;
  transcriptProvenance?: string | null;
  transcriptionFailureCode?: string | null;
  artifactRef?: string | null;
  artifactSha256?: string | null;
  downstreamDestination: string;
  downstreamCorrelationId?: string | null;
  downstreamReceipt?: Record<string, unknown> | null;
  replyText?: string | null;
  canonicalProviderMessageId?: string | null;
  coalescingState?: "owner" | null;
  timing?: Partial<WhatsAppChannelTiming>;
}

export interface WhatsAppChannelFailureInput extends WhatsAppChannelAuditInput {
  failureStage: "downstream";
  failureCode:
    | "downstream_unauthorized"
    | "downstream_rejected"
    | "downstream_unavailable"
    | "downstream_empty_reply"
    | "downstream_schema_drift"
    | "downstream_job_failed";
}

export interface WhatsAppChannelTiming {
  mediaDownloadMs: number | null;
  transcriptionQueueWaitMs: number | null;
  transcriptionRuntimeMs: number | null;
  downstreamMs: number | null;
  outboundSendMs: number | null;
  totalLifecycleMs: number | null;
}

export interface WhatsAppChannelAuditRecord {
  providerMessageId: string;
  tenantId: string;
  senderId: string;
  transcriptText: string | null;
  transcriptProvenance: string | null;
  transcriptionFailureCode: string | null;
  artifactRef: string | null;
  artifactSha256: string | null;
  downstreamDestination: string;
  downstreamCorrelationId: string | null;
  downstreamReceipt: Record<string, unknown> | null;
  replyText: string | null;
  canonicalProviderMessageId: string | null;
  coalescingState: "owner" | "coalesced" | null;
  failureStage: "downstream" | null;
  failureCode: WhatsAppChannelFailureInput["failureCode"] | null;
  mediaRecovery?: WhatsAppMediaRecoveryRecord;
  lifecycleState: WhatsAppChannelLifecycle;
  outboundProviderId: string | null;
  outboundStatus: string | null;
  timing: WhatsAppChannelTiming;
  forwardedAt: number;
  updatedAt: number;
}

export interface WhatsAppMediaCoalescingClaim {
  providerMessageId: string;
  canonicalProviderMessageId: string;
  artifactSha256: string;
  role: "owner" | "duplicate";
  state: "processing" | "completed" | "failed";
}

export interface WhatsAppMediaCoalescingRecord extends WhatsAppMediaCoalescingClaim {
  tenantId: string;
  channel: "whatsapp" | "telegram";
  createdAt: number;
  updatedAt: number;
}

export type WhatsAppMediaRecoveryKind = "forwarded_reply" | "interrupted_failure";
export type WhatsAppMediaRecoveryState =
  | "pending"
  | "claimed"
  | "recovered_replied"
  | "failure_notified"
  | "provider_notification_failed";

export interface WhatsAppMediaRecoveryClaim {
  providerMessageId: string;
  kind: WhatsAppMediaRecoveryKind;
  state: "claimed";
  chatId: string;
  contactId: string | null;
  replyText: string;
  claimedAt: number;
}

export interface WhatsAppMediaRecoveryRecord {
  providerMessageId: string;
  kind: WhatsAppMediaRecoveryKind;
  state: WhatsAppMediaRecoveryState;
  replyText: string;
  outboundProviderId: string | null;
  errorText: string | null;
  claimedAt: number | null;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export type WhatsAppVoiceJobState =
  | "awaiting_confirmation"
  | "queued"
  | "transcribing"
  | "transcribed"
  | "forwarding"
  | "reply_ready"
  | "completed"
  | "cancelled"
  | "failed"
  | "capture_retry_pending"
  | "ring_outcome_unknown";

export interface WhatsAppVoiceJob {
  providerMessageId: string;
  replyToMessageId: string | null;
  tenantId: string;
  conversationKey: string;
  senderId: string;
  chatId: string;
  artifactRef: string;
  artifactPath: string;
  artifactSha256: string;
  mimeType: string | null;
  fileName: string | null;
  captionText: string;
  durationSeconds: number | null;
  state: WhatsAppVoiceJobState;
  transcription: Record<string, unknown> | null;
  replyText: string | null;
  errorText: string | null;
  /** Structured failure detail, queryable without logs. Null on success. */
  failureReason: string | null;
  failureProvider: string | null;
  failureHttpStatus: number | null;
  failureProviderCode: string | null;
  attempts: number;
  createdAt: number;
  updatedAt: number;
}

export interface WhatsAppVoiceFailureDetail {
  reason?: string | null;
  provider?: string | null;
  httpStatus?: number | null;
  providerCode?: string | null;
  /** Sanitized, bounded provider message; persisted on the receipt JSON. */
  message?: string | null;
}

export interface WhatsAppVoiceTranscript {
  providerMessageId: string;
  text: string;
  provider: string | null;
  createdAt: number;
}

export interface CreateWhatsAppVoiceJob {
  providerMessageId: string;
  replyToMessageId?: string | null;
  tenantId: string;
  conversationKey: string;
  senderId: string;
  chatId: string;
  artifactRef: string;
  artifactPath: string;
  artifactSha256: string;
  mimeType: string | null;
  fileName: string | null;
  captionText: string;
  durationSeconds: number | null;
  state: "awaiting_confirmation" | "queued";
}

function safeJson(value: unknown): string {
  return JSON.stringify(value ?? {}, (_key, item: unknown) => {
    if (typeof item === "bigint") return item.toString();
    if (item instanceof Uint8Array) return `[Uint8Array ${item.byteLength} bytes]`;
    return item;
  });
}

const MAX_RECOVERY_REPLY_CHARS = 65_536;

/** Scenario 1 (ZAL-A10): the transcript is kept and the relay retries the save by itself. */
export const CAPTURE_RETRY_NOTICE =
  "⚠️ I couldn't save that voice note yet. It's kept safe, and I'll confirm here when it's saved.";
/** Scenario 2 (ZAL-A10): nothing is retried, so the user is asked to send it again. */
export const CAPTURE_NOT_SAVED_REPLY =
  "⚠️ Sorry, Zenod couldn't save this. Please try again in a few minutes.";
/**
 * Waits between automatic save retries of a kept voice note (about 24 h in all).
 * After the last one fails the note is given up and the user gets CAPTURE_NOT_SAVED_REPLY.
 */
/**
 * EPIC-24 M37: waits before the 2nd, 3rd, 4th and 5th try of a voice note whose transcription failed for a reason
 * that can pass; after MAX_TRANSCRIPTION_ATTEMPTS tries it is filed as not transcribed, its audio kept.
 */
export const TRANSCRIPTION_RETRY_DELAYS_MS = [5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000] as const;
export const MAX_TRANSCRIPTION_ATTEMPTS = TRANSCRIPTION_RETRY_DELAYS_MS.length + 1;
export const RETRYABLE_TRANSCRIPTION_FAILURES = [
  "timeout", "unavailable", "unknown", "provider_credit_exhausted", "provider_auth_failed", "provider_unavailable",
  "provider_rate_limited", "network_error",
  // EPIC-24 M41: our own bug or an empty answer may pass on the next deploy or try; the audio is kept meanwhile.
  "internal_error", "empty_transcript",
] as const;
export function isRetryableTranscriptionFailure(reason: string | null | undefined): boolean {
  return (RETRYABLE_TRANSCRIPTION_FAILURES as readonly string[]).includes((reason ?? "").trim().toLowerCase());
}

export const CAPTURE_RETRY_DELAYS_MS: readonly number[] = [
  60_000,
  2 * 60_000,
  5 * 60_000,
  15 * 60_000,
  30 * 60_000,
  60 * 60_000,
  2 * 60 * 60_000,
  4 * 60 * 60_000,
  8 * 60 * 60_000,
  8 * 60 * 60_000,
];

function boundedRecoveryReply(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text.slice(0, MAX_RECOVERY_REPLY_CHARS) : null;
}

function durationMs(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function auditCode(value: string | null | undefined): string | null {
  const code = value?.trim();
  return code && /^[a-z0-9_.-]{1,64}$/i.test(code) ? code : null;
}

function epochMsFromWhatsAppTimestamp(value: unknown): number | null {
  if (!value) return null;
  const seconds =
    typeof value === "object" && value !== null && "low" in value
      ? Number((value as { low: unknown }).low)
      : Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.round(seconds * 1000);
}

function uniqueMatches(text: string, re: RegExp): string[] {
  return [...new Set([...text.matchAll(re)].map((match) => match[1]).filter((value): value is string => Boolean(value)))];
}

function driveFileIdFromLink(link: string): string | null {
  const match = /\/file\/d\/([^/?#]+)/.exec(link);
  return match?.[1] ?? null;
}

function receiptFromOutbound(row: {
  at: number;
  status: string;
  sentMessageId: string | null;
  bodyText: string;
}): WhatsAppTranscriptReceipt | null {
  if (!/^Storage receipt\b/i.test(row.bodyText.trim())) return null;
  const driveLinks = uniqueMatches(row.bodyText, /(https:\/\/drive\.google\.com\/[^\s)]+)/g);
  return {
    at: row.at,
    status: row.status,
    sentMessageId: row.sentMessageId,
    bodyText: row.bodyText,
    driveLinks,
    driveFileIds: driveLinks.map(driveFileIdFromLink).filter((id): id is string => Boolean(id)),
    vaultEvidenceRefs: uniqueMatches(row.bodyText, /^Vault evidence:\s*(.+)$/gm),
    vaultRevisions: uniqueMatches(row.bodyText, /^Vault (?:save )?revision:\s*(.+)$/gim),
    vaultCommits: uniqueMatches(row.bodyText, /^(?:Vault commit|Git history commit):\s*([0-9a-f]{7,40})$/gim),
    vaultLinks: uniqueMatches(row.bodyText, /^-\s+(https?:\/\/[^\s)]+)$/gim),
  };
}

function outboundIntentFromRow(row: Record<string, unknown>): WhatsAppOutboundIntent {
  return {
    intentId: String(row.intent_id),
    sourceMessageId: String(row.source_message_id),
    tenantId: row.tenant_id === null ? null : String(row.tenant_id),
    providerMessageId: String(row.provider_message_id),
    sentProviderMessageId: row.sent_provider_message_id === null
      ? null
      : String(row.sent_provider_message_id),
    chatId: String(row.chat_id),
    contactId: row.contact_id === null ? null : String(row.contact_id),
    bodyText: String(row.body_text),
    successStatus: String(row.success_status),
    receiptEligible: Number(row.receipt_eligible) === 1,
    state: row.intent_state === "sent" ? "sent" : "pending",
    errorText: row.error_text === null ? null : String(row.error_text),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export class WhatsAppStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 30000;

      CREATE TABLE IF NOT EXISTS whatsapp_contacts (
        contact_id TEXT PRIMARY KEY,
        phone_number TEXT,
        display_name TEXT,
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        raw_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS whatsapp_chats (
        chat_id TEXT PRIMARY KEY,
        chat_type TEXT NOT NULL,
        display_name TEXT,
        last_message_id TEXT,
        last_message_at INTEGER,
        inbound_message_count INTEGER NOT NULL DEFAULT 0,
        outbound_message_count INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        raw_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS whatsapp_messages (
        message_id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        contact_id TEXT,
        direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
        message_timestamp INTEGER,
        body_text TEXT NOT NULL DEFAULT '',
        has_media INTEGER NOT NULL DEFAULT 0,
        media_type TEXT,
        processing_status TEXT NOT NULL DEFAULT 'new',
        received_at INTEGER NOT NULL,
        raw_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_chat_time
        ON whatsapp_messages(chat_id, message_timestamp);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_processing
        ON whatsapp_messages(processing_status, received_at);

      CREATE TABLE IF NOT EXISTS whatsapp_message_media (
        media_id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL,
        media_type TEXT NOT NULL,
        mime_type TEXT,
        file_name TEXT,
        storage_status TEXT NOT NULL DEFAULT 'metadata_only',
        created_at INTEGER NOT NULL,
        raw_json TEXT NOT NULL DEFAULT '{}',
        UNIQUE (message_id, media_type, file_name)
      );

      CREATE TABLE IF NOT EXISTS whatsapp_outbound_audit (
        audit_id TEXT PRIMARY KEY,
        message_id TEXT,
        chat_id TEXT NOT NULL,
        contact_id TEXT,
        body_text TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        error_text TEXT,
        sent_message_id TEXT,
        created_at INTEGER NOT NULL,
        raw_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS whatsapp_media_followups (
        followup_message_id TEXT PRIMARY KEY,
        media_message_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        raw_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS whatsapp_channel_audit (
        provider_message_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        transcript_text TEXT,
        transcript_provenance TEXT,
        transcription_failure_code TEXT,
        artifact_ref TEXT,
        artifact_sha256 TEXT,
        downstream_destination TEXT NOT NULL,
        downstream_correlation_id TEXT,
        downstream_receipt_json TEXT,
        reply_text TEXT,
        canonical_provider_message_id TEXT,
        coalescing_state TEXT,
        failure_stage TEXT,
        failure_code TEXT,
        lifecycle_state TEXT NOT NULL,
        outbound_provider_id TEXT,
        outbound_status TEXT,
        media_download_ms INTEGER,
        transcription_queue_wait_ms INTEGER,
        transcription_runtime_ms INTEGER,
        downstream_ms INTEGER,
        outbound_send_ms INTEGER,
        total_lifecycle_ms INTEGER,
        forwarded_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_whatsapp_channel_audit_correlation
        ON whatsapp_channel_audit(downstream_correlation_id);

      CREATE TABLE IF NOT EXISTS whatsapp_media_coalescing (
        provider_message_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        artifact_sha256 TEXT NOT NULL,
        canonical_provider_message_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'duplicate')),
        outcome_state TEXT NOT NULL CHECK (outcome_state IN ('processing', 'completed', 'failed')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_whatsapp_media_coalescing_scope
        ON whatsapp_media_coalescing(tenant_id, channel, artifact_sha256, created_at);

      CREATE TABLE IF NOT EXISTS whatsapp_media_recovery (
        provider_message_id TEXT PRIMARY KEY,
        recovery_kind TEXT NOT NULL,
        recovery_state TEXT NOT NULL,
        reply_text TEXT NOT NULL,
        outbound_provider_id TEXT,
        error_text TEXT,
        claimed_at INTEGER,
        completed_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_whatsapp_media_recovery_state
        ON whatsapp_media_recovery(recovery_state, created_at);

      CREATE TABLE IF NOT EXISTS whatsapp_outbound_intents (
        intent_id TEXT PRIMARY KEY,
        source_message_id TEXT NOT NULL,
        tenant_id TEXT,
        provider_message_id TEXT NOT NULL UNIQUE,
        sent_provider_message_id TEXT,
        chat_id TEXT NOT NULL,
        contact_id TEXT,
        body_text TEXT NOT NULL,
        success_status TEXT NOT NULL,
        receipt_eligible INTEGER NOT NULL DEFAULT 0,
        intent_state TEXT NOT NULL DEFAULT 'pending',
        error_text TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_whatsapp_outbound_intents_pending
        ON whatsapp_outbound_intents(intent_state, receipt_eligible, created_at);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_outbound_intents_source
        ON whatsapp_outbound_intents(source_message_id, tenant_id, receipt_eligible);

      CREATE TABLE IF NOT EXISTS whatsapp_voice_jobs (
        provider_message_id TEXT PRIMARY KEY,
        reply_to_message_id TEXT,
        tenant_id TEXT NOT NULL,
        conversation_key TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        artifact_ref TEXT NOT NULL,
        artifact_path TEXT NOT NULL,
        artifact_sha256 TEXT NOT NULL,
        mime_type TEXT,
        file_name TEXT,
        caption_text TEXT NOT NULL DEFAULT '',
        duration_seconds REAL,
        job_state TEXT NOT NULL,
        transcription_json TEXT,
        reply_text TEXT,
        error_text TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_whatsapp_voice_jobs_queue
        ON whatsapp_voice_jobs(job_state, created_at);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_voice_jobs_scope
        ON whatsapp_voice_jobs(tenant_id, conversation_key, job_state, created_at);
    `);

    // W-P2 is an additive migration over the W-P3 audit table already present
    // on phylax-data. CREATE TABLE does not add a column to existing tables.
    const auditColumns = this.db.prepare("PRAGMA table_info(whatsapp_channel_audit)").all() as unknown as Array<{ name: string }>;
    if (!auditColumns.some((column) => column.name === "reply_text")) {
      this.db.exec("ALTER TABLE whatsapp_channel_audit ADD COLUMN reply_text TEXT");
    }
    if (!auditColumns.some((column) => column.name === "canonical_provider_message_id")) {
      this.db.exec("ALTER TABLE whatsapp_channel_audit ADD COLUMN canonical_provider_message_id TEXT");
    }
    if (!auditColumns.some((column) => column.name === "coalescing_state")) {
      this.db.exec("ALTER TABLE whatsapp_channel_audit ADD COLUMN coalescing_state TEXT");
    }
    if (!auditColumns.some((column) => column.name === "transcription_failure_code")) {
      this.db.exec("ALTER TABLE whatsapp_channel_audit ADD COLUMN transcription_failure_code TEXT");
    }
    if (!auditColumns.some((column) => column.name === "failure_stage")) {
      this.db.exec("ALTER TABLE whatsapp_channel_audit ADD COLUMN failure_stage TEXT");
    }
    if (!auditColumns.some((column) => column.name === "failure_code")) {
      this.db.exec("ALTER TABLE whatsapp_channel_audit ADD COLUMN failure_code TEXT");
    }
    // EPIC-20 A9: the number an inbound message was sent TO, and the extra number's session it arrived on.
    const messageColumns = this.db.prepare("PRAGMA table_info(whatsapp_messages)").all() as unknown as Array<{ name: string }>;
    if (!messageColumns.some((column) => column.name === "to_number")) {
      this.db.exec("ALTER TABLE whatsapp_messages ADD COLUMN to_number TEXT");
    }
    if (!messageColumns.some((column) => column.name === "session_id")) {
      this.db.exec("ALTER TABLE whatsapp_messages ADD COLUMN session_id TEXT");
    }
    // EPIC-20 A6: WhatsApp's own delivered/read receipts for each outbound intent.
    const intentColumns = this.db.prepare("PRAGMA table_info(whatsapp_outbound_intents)").all() as unknown as Array<{ name: string }>;
    if (!intentColumns.some((column) => column.name === "delivery_status")) {
      this.db.exec("ALTER TABLE whatsapp_outbound_intents ADD COLUMN delivery_status TEXT");
    }
    if (!intentColumns.some((column) => column.name === "delivery_status_at")) {
      this.db.exec("ALTER TABLE whatsapp_outbound_intents ADD COLUMN delivery_status_at INTEGER");
    }
    const voiceColumns = this.db.prepare("PRAGMA table_info(whatsapp_voice_jobs)").all() as unknown as Array<{ name: string }>;
    if (!voiceColumns.some((column) => column.name === "reply_to_message_id")) {
      this.db.exec("ALTER TABLE whatsapp_voice_jobs ADD COLUMN reply_to_message_id TEXT");
    }
    // Structured transcription failure detail: a failed voice job is diagnosable
    // from this row alone (reason/status/provider code), without container logs.
    for (const column of [
      "failure_reason",
      "failure_provider",
      "failure_provider_code",
    ]) {
      if (!voiceColumns.some((candidate) => candidate.name === column)) {
        this.db.exec(`ALTER TABLE whatsapp_voice_jobs ADD COLUMN ${column} TEXT`);
      }
    }
    if (!voiceColumns.some((column) => column.name === "failure_http_status")) {
      this.db.exec("ALTER TABLE whatsapp_voice_jobs ADD COLUMN failure_http_status INTEGER");
    }
    // ZAL-A10: a kept voice note is retried on a bounded schedule. Rows deferred before
    // this column existed have no retry time and are picked up on the next retry tick.
    // EPIC-20 A12: one "not in your Log yet" message per voice note that reached the gateway but was not filed in 45 min.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS whatsapp_unfiled_voice_alerts (
        provider_message_id TEXT PRIMARY KEY,
        alerted_at INTEGER NOT NULL,
        sent_message_id TEXT,
        error_text TEXT
      )
    `);
    if (!voiceColumns.some((column) => column.name === "capture_retry_count")) {
      this.db.exec("ALTER TABLE whatsapp_voice_jobs ADD COLUMN capture_retry_count INTEGER NOT NULL DEFAULT 0");
    }
    if (!voiceColumns.some((column) => column.name === "capture_retry_at")) {
      this.db.exec("ALTER TABLE whatsapp_voice_jobs ADD COLUMN capture_retry_at INTEGER");
    }
    for (const column of [
      "media_download_ms",
      "transcription_queue_wait_ms",
      "transcription_runtime_ms",
      "downstream_ms",
      "outbound_send_ms",
      "total_lifecycle_ms",
    ]) {
      if (!auditColumns.some((candidate) => candidate.name === column)) {
        this.db.exec(`ALTER TABLE whatsapp_channel_audit ADD COLUMN ${column} INTEGER`);
      }
    }

    this.ensureHotPathIndexesAndCounters();

    // Recover the durable boundary, never the Ring call. If the provider send
    // was already audited, reconcile it as replied. Otherwise queue exactly one
    // provider action: the stored Ring reply when forwarding completed, or a
    // static failure notice when the restart happened before that boundary.
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Local transcription is safe to resume from the durable artifact.
      this.db.prepare(
        `UPDATE whatsapp_voice_jobs
         SET job_state = 'queued', error_text = NULL, updated_at = ?
         WHERE job_state = 'transcribing'`,
      ).run(now);
      // A process death after claiming the Ring seam is ambiguous. Never call
      // Ring again: exactly-once cannot be inferred without its receipt.
      this.db.prepare(
        `UPDATE whatsapp_voice_jobs
         SET job_state = 'reply_ready',
             reply_text = (
               SELECT a.reply_text FROM whatsapp_channel_audit a
               WHERE a.provider_message_id = whatsapp_voice_jobs.provider_message_id
             ),
             error_text = NULL,
             updated_at = ?
         WHERE job_state = 'forwarding'
           AND EXISTS (
             SELECT 1 FROM whatsapp_channel_audit a
             WHERE a.provider_message_id = whatsapp_voice_jobs.provider_message_id
               AND NULLIF(TRIM(a.reply_text), '') IS NOT NULL
           )`,
      ).run(now);
      this.db.prepare(
        `UPDATE whatsapp_voice_jobs
         SET job_state = 'ring_outcome_unknown',
             error_text = 'Ring handoff outcome unknown after restart; not retried',
             updated_at = ?
         WHERE job_state = 'forwarding'`,
      ).run(now);
      this.db.prepare(
        `UPDATE whatsapp_media_coalescing
         SET outcome_state = 'completed', updated_at = ?
         WHERE outcome_state = 'processing'
           AND canonical_provider_message_id IN (
             SELECT provider_message_id FROM whatsapp_channel_audit
             WHERE outbound_provider_id IS NOT NULL
               AND outbound_status IN ('sent', 'delivered', 'read', 'recovery_sent')
           )`,
      ).run(now);
      this.db.prepare(
        `UPDATE whatsapp_media_coalescing
         SET outcome_state = 'failed', updated_at = ?
         WHERE outcome_state = 'processing'
           AND canonical_provider_message_id NOT IN (
             SELECT provider_message_id FROM whatsapp_voice_jobs
             WHERE job_state IN ('awaiting_confirmation', 'queued', 'transcribing', 'transcribed')
           )`,
      ).run(now);
      this.db.prepare(
        `INSERT INTO whatsapp_outbound_audit (
           audit_id, message_id, chat_id, contact_id, body_text, status,
           error_text, sent_message_id, created_at, raw_json
         )
         SELECT 'whaudit_' || lower(hex(randomblob(16))), r.provider_message_id,
           m.chat_id, m.contact_id, r.reply_text, 'recovery_unknown',
           'recovery send outcome unknown after restart', NULL, ?, '{}'
         FROM whatsapp_media_recovery r
         JOIN whatsapp_messages m ON m.message_id = r.provider_message_id
         WHERE r.recovery_state = 'claimed'
           AND NOT EXISTS (
             SELECT 1 FROM whatsapp_outbound_intents i
             WHERE i.source_message_id = r.provider_message_id
               AND i.intent_state = 'pending'
               AND i.success_status IN ('recovery_sent', 'recovery_notice_sent')
               AND i.tenant_id IS (
                 SELECT a.tenant_id FROM whatsapp_channel_audit a
                 WHERE a.provider_message_id = r.provider_message_id
               )
           )`,
      ).run(now);
      this.db.prepare(
        `UPDATE whatsapp_messages
         SET processing_status = 'failed'
         WHERE message_id IN (
           SELECT r.provider_message_id FROM whatsapp_media_recovery r
           WHERE r.recovery_state = 'claimed'
             AND NOT EXISTS (
               SELECT 1 FROM whatsapp_outbound_intents i
               WHERE i.source_message_id = r.provider_message_id
                 AND i.intent_state = 'pending'
                 AND i.success_status IN ('recovery_sent', 'recovery_notice_sent')
                 AND i.tenant_id IS (
                   SELECT a.tenant_id FROM whatsapp_channel_audit a
                   WHERE a.provider_message_id = r.provider_message_id
                 )
             )
         )`,
      ).run();
      this.db.prepare(
        `UPDATE whatsapp_channel_audit
         SET lifecycle_state = 'failed', outbound_status = 'recovery_unknown', updated_at = ?
         WHERE provider_message_id IN (
           SELECT r.provider_message_id FROM whatsapp_media_recovery r
           WHERE r.recovery_state = 'claimed'
             AND NOT EXISTS (
               SELECT 1 FROM whatsapp_outbound_intents i
               WHERE i.source_message_id = r.provider_message_id
                 AND i.intent_state = 'pending'
                 AND i.success_status IN ('recovery_sent', 'recovery_notice_sent')
                 AND i.tenant_id IS (
                   SELECT a2.tenant_id FROM whatsapp_channel_audit a2
                   WHERE a2.provider_message_id = r.provider_message_id
                 )
             )
         )`,
      ).run(now);
      this.db.prepare(
        `UPDATE whatsapp_media_recovery
         SET recovery_state = 'provider_notification_failed',
             error_text = COALESCE(error_text, 'recovery send outcome unknown after restart'),
             completed_at = ?, updated_at = ?
         WHERE recovery_state = 'claimed'
           AND NOT EXISTS (
             SELECT 1 FROM whatsapp_outbound_intents i
             WHERE i.source_message_id = whatsapp_media_recovery.provider_message_id
               AND i.intent_state = 'pending'
               AND i.success_status IN ('recovery_sent', 'recovery_notice_sent')
               AND i.tenant_id IS (
                 SELECT a.tenant_id FROM whatsapp_channel_audit a
                 WHERE a.provider_message_id = whatsapp_media_recovery.provider_message_id
               )
           )`,
      ).run(now, now);
      // A preallocated provider ID makes the old claimed boundary unambiguous:
      // replay the same ID rather than inventing a second outbound message.
      this.db.prepare(
        `UPDATE whatsapp_media_recovery
         SET recovery_state = 'pending', claimed_at = NULL, updated_at = ?
         WHERE recovery_state = 'claimed'
           AND EXISTS (
             SELECT 1 FROM whatsapp_outbound_intents i
             WHERE i.source_message_id = whatsapp_media_recovery.provider_message_id
               AND i.intent_state = 'pending'
               AND i.success_status IN ('recovery_sent', 'recovery_notice_sent')
               AND i.tenant_id IS (
                 SELECT a.tenant_id FROM whatsapp_channel_audit a
                 WHERE a.provider_message_id = whatsapp_media_recovery.provider_message_id
               )
           )`,
      ).run(now);
      this.db.prepare(
        `UPDATE whatsapp_messages
         SET processing_status = 'replied'
         WHERE processing_status = 'processing'
           AND EXISTS (
             SELECT 1 FROM whatsapp_channel_audit a
             WHERE a.provider_message_id = whatsapp_messages.message_id
               AND a.outbound_provider_id IS NOT NULL
               AND a.outbound_status IN ('sent', 'delivered', 'read', 'recovery_sent')
           )`,
      ).run();
      this.db.prepare(
        `UPDATE whatsapp_channel_audit
         SET lifecycle_state = 'replied', updated_at = ?
         WHERE lifecycle_state = 'forwarded'
           AND outbound_provider_id IS NOT NULL
           AND outbound_status IN ('sent', 'delivered', 'read', 'recovery_sent')`,
      ).run(now);
      this.db.prepare(
        `INSERT OR IGNORE INTO whatsapp_media_recovery (
           provider_message_id, recovery_kind, recovery_state, reply_text,
           created_at, updated_at
         )
         SELECT m.message_id,
           CASE WHEN NULLIF(TRIM(a.reply_text), '') IS NOT NULL
             THEN 'forwarded_reply' ELSE 'interrupted_failure' END,
           'pending',
           COALESCE(NULLIF(TRIM(a.reply_text), ''),
             '⚠️ I received your media, but a service restart interrupted processing before I could record a safe delivery receipt. I will not retry it automatically to avoid duplicate delivery. Please check the conversation before resending.'),
           ?, ?
         FROM whatsapp_messages m
         LEFT JOIN whatsapp_channel_audit a ON a.provider_message_id = m.message_id
         WHERE m.processing_status = 'processing'
           AND m.has_media = 1
           AND m.message_id NOT IN (
             SELECT provider_message_id FROM whatsapp_voice_jobs
             WHERE job_state IN ('awaiting_confirmation', 'queued', 'transcribing', 'transcribed')
           )`,
      ).run(now, now);
      this.db.prepare(
        `UPDATE whatsapp_messages SET processing_status = 'interrupted'
         WHERE processing_status = 'processing'
           AND message_id NOT IN (
             SELECT provider_message_id FROM whatsapp_voice_jobs
             WHERE job_state IN ('awaiting_confirmation', 'queued', 'transcribing', 'transcribed')
           )`,
      ).run();
      this.db.prepare(
        `UPDATE whatsapp_channel_audit
         SET lifecycle_state = 'interrupted', updated_at = ?
         WHERE lifecycle_state = 'forwarded'
           AND EXISTS (
             SELECT 1 FROM whatsapp_messages m
             WHERE m.message_id = whatsapp_channel_audit.provider_message_id
               AND m.processing_status = 'interrupted'
           )`,
      ).run(now);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  createVoiceJob(input: CreateWhatsAppVoiceJob, now = Date.now()): WhatsAppVoiceJob {
    this.db.prepare(
      `INSERT INTO whatsapp_voice_jobs (
         provider_message_id, reply_to_message_id, tenant_id, conversation_key, sender_id, chat_id,
         artifact_ref, artifact_path, artifact_sha256, mime_type, file_name,
         caption_text, duration_seconds, job_state, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.providerMessageId,
      input.replyToMessageId?.trim() || null,
      input.tenantId,
      input.conversationKey,
      input.senderId,
      input.chatId,
      input.artifactRef,
      input.artifactPath,
      input.artifactSha256,
      input.mimeType,
      input.fileName,
      input.captionText,
      input.durationSeconds,
      input.state,
      now,
      now,
    );
    return this.voiceJob(input.providerMessageId)!;
  }

  /** Durable source metadata survives audio queue retries and process restarts. */
  inboundMediaIdentity(providerMessageId: string): {
    mediaType: string | null;
    senderTimestamp: string | undefined;
    toNumber?: string;
    sessionId?: string;
  } | null {
    const row = this.db.prepare(
      `SELECT media_type AS mediaType, message_timestamp AS timestamp, to_number AS toNumber, session_id AS sessionId
       FROM whatsapp_messages WHERE message_id = ? AND direction = 'inbound'`,
    ).get(providerMessageId) as {
      mediaType: string | null;
      timestamp: number | null;
      toNumber: string | null;
      sessionId: string | null;
    } | undefined;
    if (!row) return null;
    return {
      mediaType: row.mediaType,
      senderTimestamp: row.timestamp === null ? undefined : new Date(row.timestamp).toISOString(),
      ...(row.toNumber ? { toNumber: row.toNumber } : {}),
      ...(row.sessionId ? { sessionId: row.sessionId } : {}),
    };
  }

  voiceJob(providerMessageId: string): WhatsAppVoiceJob | null {
    const row = this.db.prepare(
      `SELECT provider_message_id AS providerMessageId, tenant_id AS tenantId,
         reply_to_message_id AS replyToMessageId,
         conversation_key AS conversationKey, sender_id AS senderId, chat_id AS chatId,
         artifact_ref AS artifactRef, artifact_path AS artifactPath,
         artifact_sha256 AS artifactSha256, mime_type AS mimeType, file_name AS fileName,
         caption_text AS captionText, duration_seconds AS durationSeconds,
         job_state AS state, transcription_json AS transcriptionJson,
         reply_text AS replyText, error_text AS errorText,
         failure_reason AS failureReason, failure_provider AS failureProvider,
         failure_http_status AS failureHttpStatus, failure_provider_code AS failureProviderCode,
         attempts, created_at AS createdAt, updated_at AS updatedAt
       FROM whatsapp_voice_jobs WHERE provider_message_id = ?`,
    ).get(providerMessageId) as (Omit<WhatsAppVoiceJob, "transcription"> & { transcriptionJson: string | null }) | undefined;
    if (!row) return null;
    const { transcriptionJson, ...job } = row;
    return {
      ...job,
      transcription: transcriptionJson
        ? JSON.parse(transcriptionJson) as Record<string, unknown>
        : null,
    };
  }

  /**
   * Most recent structured transcription failure for a tenant, so the customer
   * settings surface and status probes can show "credit exhausted" without
   * reading container logs.
   */
  latestVoiceFailure(tenantId: string): {
    reason: string;
    provider: string | null;
    httpStatus: number | null;
    providerCode: string | null;
    message: string;
    failedAt: number;
  } | null {
    const row = this.db.prepare(
      `SELECT failure_reason AS reason, failure_provider AS provider,
         failure_http_status AS httpStatus, failure_provider_code AS providerCode,
         error_text AS message, updated_at AS failedAt
       FROM whatsapp_voice_jobs
       WHERE tenant_id = ? AND failure_reason IS NOT NULL
       ORDER BY updated_at DESC, provider_message_id DESC
       LIMIT 1`,
    ).get(tenantId) as {
      reason: string;
      provider: string | null;
      httpStatus: number | null;
      providerCode: string | null;
      message: string | null;
      failedAt: number;
    } | undefined;
    if (!row) return null;
    return {
      reason: row.reason,
      provider: row.provider,
      httpStatus: row.httpStatus,
      providerCode: row.providerCode,
      message: row.message ?? "",
      failedAt: row.failedAt,
    };
  }

  latestVoiceTranscript(tenantId: string, conversationKey: string): WhatsAppVoiceTranscript | null {
    const row = this.db.prepare(
      `SELECT provider_message_id AS providerMessageId,
         transcription_json AS transcriptionJson, created_at AS createdAt
       FROM whatsapp_voice_jobs
       WHERE tenant_id = ? AND conversation_key = ?
         AND transcription_json IS NOT NULL
       ORDER BY created_at DESC, provider_message_id DESC
       LIMIT 1`,
    ).get(tenantId, conversationKey) as {
      providerMessageId: string;
      transcriptionJson: string;
      createdAt: number;
    } | undefined;
    if (!row) return null;
    const transcription = JSON.parse(row.transcriptionJson) as Record<string, unknown>;
    const text = typeof transcription.text_transcript === "string"
      ? transcription.text_transcript.trim()
      : "";
    if (!text) return null;
    return {
      providerMessageId: row.providerMessageId,
      text,
      provider: typeof transcription.transcription_source === "string"
        ? transcription.transcription_source.trim() || null
        : null,
      createdAt: row.createdAt,
    };
  }

  claimNextVoiceJob(lastTenantId: string | null, now = Date.now()): WhatsAppVoiceJob | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(
        `SELECT provider_message_id AS providerMessageId
         FROM whatsapp_voice_jobs
         WHERE job_state IN ('queued', 'transcribed')
         ORDER BY CASE WHEN ? IS NOT NULL AND tenant_id = ? THEN 1 ELSE 0 END,
           created_at ASC, provider_message_id ASC
         LIMIT 1`,
      ).get(lastTenantId, lastTenantId) as { providerMessageId: string } | undefined;
      if (!row) {
        this.db.exec("COMMIT");
        return null;
      }
      const current = this.voiceJob(row.providerMessageId);
      const changed = current?.state === "transcribed" ? 1 : this.db.prepare(
        `UPDATE whatsapp_voice_jobs
         SET job_state = 'transcribing', attempts = attempts + 1, updated_at = ?
         WHERE provider_message_id = ? AND job_state = 'queued'`,
      ).run(now, row.providerMessageId).changes;
      this.db.exec("COMMIT");
      return changed ? this.voiceJob(row.providerMessageId) : null;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  confirmLatestVoiceJob(tenantId: string, conversationKey: string, now = Date.now()): WhatsAppVoiceJob | null {
    return this.transitionLatestScopedVoiceJob(
      tenantId,
      conversationKey,
      ["awaiting_confirmation"],
      "queued",
      now,
    );
  }

  cancelLatestVoiceJob(tenantId: string, conversationKey: string, now = Date.now()): WhatsAppVoiceJob | null {
    const states: WhatsAppVoiceJobState[] = [
      "awaiting_confirmation",
      "queued",
      "transcribing",
      "transcribed",
      "capture_retry_pending",
    ];
    const placeholders = states.map(() => "?").join(", ");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(
        `SELECT provider_message_id AS providerMessageId
         FROM whatsapp_voice_jobs
         WHERE tenant_id = ? AND conversation_key = ?
           AND job_state IN (${placeholders})
         ORDER BY created_at DESC, provider_message_id DESC
         LIMIT 1`,
      ).get(tenantId, conversationKey, ...states) as { providerMessageId: string } | undefined;
      if (!row) {
        this.db.exec("COMMIT");
        return null;
      }
      const changed = this.db.prepare(
        `UPDATE whatsapp_voice_jobs SET job_state = 'cancelled', updated_at = ?
         WHERE provider_message_id = ? AND job_state IN (${placeholders})`,
      ).run(now, row.providerMessageId, ...states).changes;
      if (!changed) {
        this.db.exec("COMMIT");
        return null;
      }
      this.db.prepare(
        "UPDATE whatsapp_messages SET processing_status = 'cancelled' WHERE message_id = ?",
      ).run(row.providerMessageId);
      this.db.prepare(
        `UPDATE whatsapp_media_coalescing
         SET outcome_state = 'failed', updated_at = ?
         WHERE canonical_provider_message_id = ?`,
      ).run(now, row.providerMessageId);
      this.db.exec("COMMIT");
      return this.voiceJob(row.providerMessageId);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private transitionLatestScopedVoiceJob(
    tenantId: string,
    conversationKey: string,
    fromStates: WhatsAppVoiceJobState[],
    toState: WhatsAppVoiceJobState,
    now: number,
  ): WhatsAppVoiceJob | null {
    const placeholders = fromStates.map(() => "?").join(", ");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(
        `SELECT provider_message_id AS providerMessageId
         FROM whatsapp_voice_jobs
         WHERE tenant_id = ? AND conversation_key = ?
           AND job_state IN (${placeholders})
         ORDER BY created_at DESC, provider_message_id DESC
         LIMIT 1`,
      ).get(tenantId, conversationKey, ...fromStates) as { providerMessageId: string } | undefined;
      if (!row) {
        this.db.exec("COMMIT");
        return null;
      }
      const changed = this.db.prepare(
        `UPDATE whatsapp_voice_jobs SET job_state = ?, updated_at = ?
         WHERE provider_message_id = ? AND job_state IN (${placeholders})`,
      ).run(toState, now, row.providerMessageId, ...fromStates).changes;
      this.db.exec("COMMIT");
      return changed ? this.voiceJob(row.providerMessageId) : null;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  persistVoiceTranscript(
    providerMessageId: string,
    transcription: Record<string, unknown>,
    now = Date.now(),
    /** EPIC-24 M37: a note filed as not transcribed keeps why on its row. */
    failure?: WhatsAppVoiceFailureDetail,
  ): boolean {
    return Boolean(this.db.prepare(
      `UPDATE whatsapp_voice_jobs
       SET job_state = 'transcribed', transcription_json = ?, error_text = ?,
           failure_reason = ?, failure_provider = ?,
           failure_http_status = ?, failure_provider_code = ?,
           updated_at = ?
       WHERE provider_message_id = ? AND job_state = 'transcribing'`,
    ).run(
      safeJson(transcription),
      failure?.message?.slice(0, 2_000) ?? null,
      failure?.reason ?? null,
      failure?.provider ?? null,
      failure?.httpStatus ?? null,
      failure?.providerCode ?? null,
      now,
      providerMessageId,
    ).changes);
  }

  /**
   * ZAL-A15 + EPIC-24 M37: a voice note whose transcription failed for a reason that can pass (a provider
   * refusal or outage, a network error, a time limit, a stop) goes back to the queue by itself while its
   * audio is kept, with growing waits (TRANSCRIPTION_RETRY_DELAYS_MS after the 1st, 2nd... try) and at most
   * MAX_TRANSCRIPTION_ATTEMPTS tries in all. The failure reason stays on the row until a try succeeds, so it is
   * readable after a deploy (M37: a 2 h note of 23 Nov failed once on a deploy and was never tried again).
   * Returns the requeued message ids.
   */
  requeueDueFailedTranscriptions(
    since: number,
    artifactExists: (path: string) => boolean,
    now = Date.now(),
  ): string[] {
    const reasons = RETRYABLE_TRANSCRIPTION_FAILURES.map(() => "?").join(", ");
    const rows = this.db.prepare(
      `SELECT provider_message_id AS id, artifact_path AS path, attempts, updated_at AS updatedAt
       FROM whatsapp_voice_jobs
       WHERE job_state = 'failed' AND created_at >= ? AND attempts < ?
         AND failure_reason IN (${reasons})
       ORDER BY created_at ASC`,
    ).all(since, MAX_TRANSCRIPTION_ATTEMPTS, ...RETRYABLE_TRANSCRIPTION_FAILURES) as Array<{
      id: string; path: string; attempts: number; updatedAt: number;
    }>;
    const requeued: string[] = [];
    for (const row of rows) {
      const tries = Math.max(1, Number(row.attempts) || 0);
      const wait = TRANSCRIPTION_RETRY_DELAYS_MS[Math.min(tries, TRANSCRIPTION_RETRY_DELAYS_MS.length) - 1]!;
      if (Number(row.updatedAt) + wait > now) continue;
      if (!artifactExists(row.path)) continue;
      const changed = this.db.prepare(
        `UPDATE whatsapp_voice_jobs SET job_state = 'queued', updated_at = ?
         WHERE provider_message_id = ? AND job_state = 'failed'`,
      ).run(now, row.id).changes;
      if (changed) requeued.push(row.id);
    }
    return requeued;
  }

  /** EPIC-24 M37: when a failed transcription may be tried again (null: no further try). */
  nextTranscriptionRetryAt(providerMessageId: string): number | null {
    const row = this.db.prepare(
      `SELECT attempts, failure_reason AS reason, updated_at AS updatedAt FROM whatsapp_voice_jobs
       WHERE provider_message_id = ?`,
    ).get(providerMessageId) as { attempts: number; reason: string | null; updatedAt: number } | undefined;
    if (!row || !isRetryableTranscriptionFailure(row.reason)) return null;
    const tries = Math.max(1, Number(row.attempts) || 0);
    if (tries >= MAX_TRANSCRIPTION_ATTEMPTS) return null;
    return Number(row.updatedAt) + TRANSCRIPTION_RETRY_DELAYS_MS[Math.min(tries, TRANSCRIPTION_RETRY_DELAYS_MS.length) - 1]!;
  }

  requeueInterruptedVoiceJob(providerMessageId: string, now = Date.now()): boolean {
    return Boolean(this.db.prepare(
      `UPDATE whatsapp_voice_jobs
       SET job_state = 'queued', error_text = NULL, updated_at = ?
       WHERE provider_message_id = ? AND job_state = 'transcribing'`,
    ).run(now, providerMessageId).changes);
  }

  claimVoiceRingHandoff(providerMessageId: string, now = Date.now()): boolean {
    return Boolean(this.db.prepare(
      `UPDATE whatsapp_voice_jobs SET job_state = 'forwarding', updated_at = ?
       WHERE provider_message_id = ? AND job_state = 'transcribed'`,
    ).run(now, providerMessageId).changes);
  }

  completeVoiceRingHandoff(providerMessageId: string, replyText: string, now = Date.now()): void {
    const bounded = boundedRecoveryReply(replyText);
    if (!bounded) throw new Error("Ring reply is empty");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const changed = this.db.prepare(
        `UPDATE whatsapp_voice_jobs
         SET job_state = 'reply_ready', reply_text = ?, error_text = NULL, updated_at = ?
         WHERE provider_message_id = ? AND job_state = 'forwarding'`,
      ).run(bounded, now, providerMessageId).changes;
      if (!changed) throw new Error("voice job is not at the Ring handoff boundary");
      this.db.prepare(
        `INSERT INTO whatsapp_media_recovery (
           provider_message_id, recovery_kind, recovery_state, reply_text, created_at, updated_at
         ) VALUES (?, 'forwarded_reply', 'pending', ?, ?, ?)
         ON CONFLICT(provider_message_id) DO UPDATE SET
           recovery_kind = 'forwarded_reply',
           recovery_state = 'pending',
           reply_text = excluded.reply_text,
           outbound_provider_id = NULL,
           error_text = NULL,
           claimed_at = NULL,
           completed_at = NULL,
           updated_at = excluded.updated_at
         WHERE whatsapp_media_recovery.recovery_kind = 'interrupted_failure'`,
      ).run(providerMessageId, bounded, now, now);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  failVoiceJob(providerMessageId: string, errorText: string, now = Date.now()): void {
    this.db.prepare(
      `UPDATE whatsapp_voice_jobs
       SET job_state = 'failed', error_text = ?, updated_at = ?
       WHERE provider_message_id = ?
         AND job_state NOT IN ('cancelled', 'completed', 'reply_ready', 'ring_outcome_unknown')`,
    ).run(errorText.slice(0, 2_000), now, providerMessageId);
  }

  queueVoiceFailureReply(
    providerMessageId: string,
    replyText: string,
    now = Date.now(),
    failure?: WhatsAppVoiceFailureDetail,
  ): void {
    const bounded = boundedRecoveryReply(replyText);
    if (!bounded) throw new Error("voice failure reply is empty");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const changed = this.db.prepare(
        `UPDATE whatsapp_voice_jobs
         SET job_state = 'failed', error_text = ?,
             transcription_json = ?,
             failure_reason = ?, failure_provider = ?,
             failure_http_status = ?, failure_provider_code = ?,
             updated_at = ?
         WHERE provider_message_id = ?
           AND job_state NOT IN ('cancelled', 'completed', 'reply_ready', 'ring_outcome_unknown')`,
      ).run(
        bounded,
        failure
          ? safeJson({
              transcription_failed: {
                code: failure.reason ?? "unknown",
                ...(failure.message ? { message: failure.message } : {}),
                ...(failure.provider ? { provider: failure.provider } : {}),
                ...(failure.httpStatus != null ? { http_status: failure.httpStatus } : {}),
                ...(failure.providerCode ? { provider_code: failure.providerCode } : {}),
              },
            })
          : null,
        failure?.reason ?? null,
        failure?.provider ?? null,
        failure?.httpStatus ?? null,
        failure?.providerCode ?? null,
        now,
        providerMessageId,
      ).changes;
      if (!changed) {
        this.db.exec("COMMIT");
        return;
      }
      this.db.prepare(
        `INSERT INTO whatsapp_media_recovery (
           provider_message_id, recovery_kind, recovery_state, reply_text, created_at, updated_at
         ) VALUES (?, 'interrupted_failure', 'pending', ?, ?, ?)
         ON CONFLICT(provider_message_id) DO NOTHING`,
      ).run(providerMessageId, bounded, now, now);
      this.db.prepare(
        `UPDATE whatsapp_media_coalescing SET outcome_state = 'failed', updated_at = ?
         WHERE canonical_provider_message_id = ?`,
      ).run(now, providerMessageId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  markVoiceRingOutcomeUnknown(providerMessageId: string, now = Date.now()): void {
    const notice = CAPTURE_NOT_SAVED_REPLY;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const changed = this.db.prepare(
        `UPDATE whatsapp_voice_jobs
         SET job_state = 'ring_outcome_unknown',
             error_text = 'Ring handoff outcome unknown; not retried',
             updated_at = ?
         WHERE provider_message_id = ? AND job_state = 'forwarding'`,
      ).run(now, providerMessageId).changes;
      if (!changed) {
        this.db.exec("COMMIT");
        return;
      }
      this.db.prepare(
        `INSERT INTO whatsapp_media_recovery (
           provider_message_id, recovery_kind, recovery_state, reply_text, created_at, updated_at
         ) VALUES (?, 'interrupted_failure', 'pending', ?, ?, ?)
         ON CONFLICT(provider_message_id) DO NOTHING`,
      ).run(providerMessageId, notice, now, now);
      this.db.prepare(
        `UPDATE whatsapp_media_coalescing SET outcome_state = 'failed', updated_at = ?
         WHERE canonical_provider_message_id = ?`,
      ).run(now, providerMessageId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Park a kept voice note whose save did not land for an automatic retry. The notice is
   * sent once per note (a later failed retry stays quiet); after the last scheduled retry
   * the note is given up and the user is told to send it again.
   */
  deferIdempotentVoiceCapture(
    providerMessageId: string,
    replyText: string,
    now = Date.now(),
  ): "retrying" | "gave_up" | null {
    const bounded = boundedRecoveryReply(replyText);
    if (!bounded) throw new Error("capture retry notice is empty");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(
        `SELECT capture_retry_count AS retries FROM whatsapp_voice_jobs
         WHERE provider_message_id = ? AND job_state = 'forwarding'`,
      ).get(providerMessageId) as { retries: number } | undefined;
      if (!row) {
        this.db.exec("COMMIT");
        return null;
      }
      // capture_retry_count counts the retries already made (see resumeVoiceCaptureRetries).
      const retries = Number(row.retries) || 0;
      const outcome = retries >= CAPTURE_RETRY_DELAYS_MS.length ? "gave_up" : "retrying";
      if (outcome === "gave_up") {
        this.db.prepare(
          `UPDATE whatsapp_voice_jobs
           SET job_state = 'failed', error_text = 'Capture retries exhausted', capture_retry_at = NULL, updated_at = ?
           WHERE provider_message_id = ?`,
        ).run(now, providerMessageId);
        this.db.prepare(
          `INSERT INTO whatsapp_media_recovery (
             provider_message_id, recovery_kind, recovery_state, reply_text, created_at, updated_at
           ) VALUES (?, 'interrupted_failure', 'pending', ?, ?, ?)
           ON CONFLICT(provider_message_id) DO UPDATE SET
             recovery_state = 'pending',
             reply_text = excluded.reply_text,
             outbound_provider_id = NULL,
             error_text = NULL,
             claimed_at = NULL,
             completed_at = NULL,
             updated_at = excluded.updated_at
           WHERE whatsapp_media_recovery.recovery_kind = 'interrupted_failure'`,
        ).run(providerMessageId, CAPTURE_NOT_SAVED_REPLY, now, now);
      } else {
        this.db.prepare(
          `UPDATE whatsapp_voice_jobs
           SET job_state = 'capture_retry_pending', error_text = ?,
               capture_retry_at = ?, updated_at = ?
           WHERE provider_message_id = ?`,
        ).run(bounded, now + CAPTURE_RETRY_DELAYS_MS[retries]!, now, providerMessageId);
        this.db.prepare(
          `INSERT INTO whatsapp_media_recovery (
             provider_message_id, recovery_kind, recovery_state, reply_text, created_at, updated_at
           ) VALUES (?, 'interrupted_failure', 'pending', ?, ?, ?)
           ON CONFLICT(provider_message_id) DO NOTHING`,
        ).run(providerMessageId, bounded, now, now);
      }
      this.db.prepare(
        `UPDATE whatsapp_media_coalescing SET outcome_state = 'failed', updated_at = ?
         WHERE canonical_provider_message_id = ?`,
      ).run(now, providerMessageId);
      this.db.exec("COMMIT");
      return outcome;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Kept voice notes whose next automatic retry is due go back to the voice worker. */
  resumeDueVoiceCaptureRetries(now = Date.now()): number {
    return this.resumeVoiceCaptureRetries(
      "(capture_retry_at IS NULL OR capture_retry_at <= ?)",
      [now],
      now,
    );
  }

  /** Automatic save retries already made for this voice note (0 for a fresh note). */
  voiceCaptureRetryCount(providerMessageId: string): number {
    const row = this.db.prepare(
      `SELECT capture_retry_count AS retries FROM whatsapp_voice_jobs WHERE provider_message_id = ?`,
    ).get(providerMessageId) as { retries: number } | undefined;
    return Number(row?.retries ?? 0);
  }

  /**
   * Counts only, no content, for kept voice notes: still waiting for a retry, handed back
   * and not finished yet, saved after at least one retry, ended in the try-again text after a
   * retry (Zenod said the save failed), and given up after the last retry.
   */
  /**
   * EPIC-24 M38: each voice job's state, last error and tries, read from this database (the phylax-data volume), so the
   * health page and a later reader see them after a deploy, when the old container's log is gone. Counts, lengths,
   * reasons and times only: no ids, numbers or text.
   */
  voiceJobHealth(now = Date.now(), recentMs = 7 * 24 * 60 * 60_000): {
    open: Record<string, number>;
    oldestOpenAt: number | null;
    longestOpenSeconds: number | null;
    recent: Array<{ state: string; durationSeconds: number | null; attempts: number; reason: string | null; provider: string | null; code: string | null; updatedAt: number }>;
  } {
    const openRows = this.db.prepare(
      `SELECT job_state AS state, COUNT(*) AS n, MIN(created_at) AS oldest, MAX(duration_seconds) AS longest
       FROM whatsapp_voice_jobs
       WHERE job_state IN ('queued', 'transcribing', 'transcribed', 'forwarding', 'capture_retry_pending')
       GROUP BY job_state`,
    ).all() as Array<{ state: string; n: number; oldest: number | null; longest: number | null }>;
    const open: Record<string, number> = {};
    let oldestOpenAt: number | null = null;
    let longestOpenSeconds: number | null = null;
    for (const row of openRows) {
      open[row.state] = Number(row.n);
      if (row.oldest !== null) oldestOpenAt = oldestOpenAt === null ? Number(row.oldest) : Math.min(oldestOpenAt, Number(row.oldest));
      if (row.longest !== null) longestOpenSeconds = Math.max(longestOpenSeconds ?? 0, Math.round(Number(row.longest)));
    }
    const recent = (this.db.prepare(
      `SELECT job_state AS state, duration_seconds AS durationSeconds, attempts,
         failure_reason AS reason, failure_provider AS provider, failure_provider_code AS code, updated_at AS updatedAt
       FROM whatsapp_voice_jobs
       WHERE updated_at >= ? AND (failure_reason IS NOT NULL OR job_state = 'failed')
       ORDER BY updated_at DESC
       LIMIT 10`,
    ).all(now - recentMs) as Array<{ state: string; durationSeconds: number | null; attempts: number; reason: string | null; provider: string | null; code: string | null; updatedAt: number }>)
      .map((row) => ({
        state: row.state,
        durationSeconds: row.durationSeconds === null ? null : Math.round(Number(row.durationSeconds)),
        attempts: Number(row.attempts),
        reason: row.reason,
        provider: row.provider,
        // EPIC-24 M41: the provider's or our own code (RangeError, quota_exceeded, safety_deadline...): which step broke.
        code: row.code ?? null,
        updatedAt: Number(row.updatedAt),
      }));
    return { open, oldestOpenAt, longestOpenSeconds, recent };
  }

  /**
   * EPIC-20 A12 (Jordi, agent_team E6-S304): inbound voice notes that reached the gateway at least `afterMs` ago
   * (default 45 min), inside the last `windowMs` (default 24 h), that are still not filed: a voice job that never
   * reached `reply_ready`/`completed`/`cancelled`, or an inbound audio message that never became a voice job.
   * `alerted` says whether the one message about it already went out.
   */
  unfiledVoiceNotes(now = Date.now(), afterMs = 45 * 60_000, windowMs = 24 * 60 * 60_000): Array<{
    providerMessageId: string;
    chatId: string;
    tenantId: string | null;
    receivedAt: number;
    durationSeconds: number | null;
    state: string;
    alerted: boolean;
  }> {
    const rows = this.db.prepare(
      `SELECT j.provider_message_id AS id, j.chat_id AS chatId, j.tenant_id AS tenantId, j.created_at AS receivedAt,
              j.duration_seconds AS durationSeconds, j.job_state AS state,
              (SELECT 1 FROM whatsapp_unfiled_voice_alerts a WHERE a.provider_message_id = j.provider_message_id) AS alerted
         FROM whatsapp_voice_jobs j
        WHERE j.created_at <= ? AND j.created_at >= ?
          AND j.job_state NOT IN ('reply_ready', 'completed', 'cancelled', 'awaiting_confirmation')
       UNION ALL
       SELECT m.message_id AS id, m.chat_id AS chatId, NULL AS tenantId, m.received_at AS receivedAt,
              NULL AS durationSeconds, 'not_staged' AS state,
              (SELECT 1 FROM whatsapp_unfiled_voice_alerts a WHERE a.provider_message_id = m.message_id) AS alerted
         FROM whatsapp_messages m
        WHERE m.direction = 'inbound' AND m.has_media = 1 AND m.media_type IN ('ptt', 'audio')
          AND m.received_at <= ? AND m.received_at >= ?
          AND NOT EXISTS (SELECT 1 FROM whatsapp_voice_jobs j2 WHERE j2.provider_message_id = m.message_id)
          AND NOT EXISTS (SELECT 1 FROM whatsapp_channel_audit c WHERE c.provider_message_id = m.message_id)
       ORDER BY receivedAt ASC`,
    ).all(now - afterMs, now - windowMs, now - afterMs, now - windowMs) as Array<{
      id: string; chatId: string; tenantId: string | null; receivedAt: number; durationSeconds: number | null; state: string; alerted: number | null;
    }>;
    return rows.map((row) => ({
      providerMessageId: row.id,
      chatId: row.chatId,
      tenantId: row.tenantId,
      receivedAt: Number(row.receivedAt),
      durationSeconds: row.durationSeconds === null ? null : Math.round(Number(row.durationSeconds)),
      state: row.state,
      alerted: row.alerted === 1,
    }));
  }

  /** EPIC-20 A12: remember that the one message about this unfiled note went out (or why it could not). */
  markUnfiledVoiceAlerted(providerMessageId: string, now = Date.now(), sentMessageId: string | null = null, errorText: string | null = null): void {
    this.db.prepare(
      `INSERT INTO whatsapp_unfiled_voice_alerts (provider_message_id, alerted_at, sent_message_id, error_text)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(provider_message_id) DO UPDATE SET alerted_at = excluded.alerted_at,
         sent_message_id = excluded.sent_message_id, error_text = excluded.error_text`,
    ).run(providerMessageId, now, sentMessageId, errorText);
  }

  voiceCaptureRetryCounts(): {
    pending: number;
    inFlight: number;
    forwarding: number;
    recovered: number;
    notSaved: number;
    gaveUp: number;
  } {
    const row = this.db.prepare(
      `SELECT
         COALESCE(SUM(job_state = 'capture_retry_pending'), 0) AS pending,
         COALESCE(SUM(capture_retry_count > 0 AND job_state IN ('transcribed', 'forwarding')), 0) AS inFlight,
         COALESCE(SUM(capture_retry_count > 0 AND job_state = 'forwarding'), 0) AS forwarding,
         COALESCE(SUM(job_state IN ('reply_ready', 'completed') AND capture_retry_count > 0), 0) AS recovered,
         COALESCE(SUM(capture_retry_count > 0 AND (job_state = 'ring_outcome_unknown'
           OR (job_state = 'failed' AND COALESCE(error_text, '') <> 'Capture retries exhausted'))), 0) AS notSaved,
         COALESCE(SUM(job_state = 'failed' AND error_text = 'Capture retries exhausted'), 0) AS gaveUp
       FROM whatsapp_voice_jobs`,
    ).get() as {
      pending: number;
      inFlight: number;
      forwarding: number;
      recovered: number;
      notSaved: number;
      gaveUp: number;
    };
    return {
      pending: Number(row.pending),
      inFlight: Number(row.inFlight),
      forwarding: Number(row.forwarding),
      recovered: Number(row.recovered),
      notSaved: Number(row.notSaved),
      gaveUp: Number(row.gaveUp),
    };
  }

  resumeIdempotentVoiceCaptures(tenantId: string, now = Date.now()): number {
    return this.resumeVoiceCaptureRetries("tenant_id = ?", [tenantId], now);
  }

  private resumeVoiceCaptureRetries(
    filter: string,
    params: Array<string | number>,
    now: number,
  ): number {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const pending = this.db.prepare(
        `SELECT provider_message_id AS providerMessageId
         FROM whatsapp_voice_jobs
         WHERE job_state = 'capture_retry_pending' AND ${filter}`,
      ).all(...params) as unknown as Array<{ providerMessageId: string }>;
      const changed = this.db.prepare(
        `UPDATE whatsapp_voice_jobs
         SET job_state = 'transcribed', error_text = NULL,
             capture_retry_count = capture_retry_count + 1, updated_at = ?
         WHERE job_state = 'capture_retry_pending' AND ${filter}`,
      ).run(now, ...params).changes;
      for (const row of pending) {
        this.db.prepare(
          `UPDATE whatsapp_media_coalescing SET outcome_state = 'processing', updated_at = ?
           WHERE canonical_provider_message_id = ?`,
        ).run(now, row.providerMessageId);
      }
      this.db.exec("COMMIT");
      return Number(changed);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  reconcileVoiceCoalescedFollowers(canonicalProviderMessageId: string): void {
    const followers = this.db.prepare(
      `SELECT c.provider_message_id AS providerMessageId,
         c.artifact_sha256 AS artifactSha256,
         COALESCE(m.contact_id, '') AS senderId
       FROM whatsapp_media_coalescing c
       LEFT JOIN whatsapp_messages m ON m.message_id = c.provider_message_id
       WHERE c.canonical_provider_message_id = ? AND c.role = 'duplicate'
       ORDER BY c.created_at ASC, c.provider_message_id ASC`,
    ).all(canonicalProviderMessageId) as unknown as Array<{
      providerMessageId: string;
      artifactSha256: string;
      senderId: string;
    }>;
    for (const follower of followers) {
      if (this.channelAudit(follower.providerMessageId)) continue;
      this.recordCoalescedChannelForwarding({
        providerMessageId: follower.providerMessageId,
        canonicalProviderMessageId,
        artifactSha256: follower.artifactSha256,
        senderId: normalizeWhatsAppIdentifier(follower.senderId),
      });
      this.markMessageStatus(follower.providerMessageId, "coalesced");
    }
  }

  recordInbound(event: WhatsAppInboundEvent): RecordInboundResult {
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const phoneNumber = normalizeWhatsAppIdentifier(event.senderId) || null;
      this.db
        .prepare(
          `INSERT INTO whatsapp_contacts (contact_id, phone_number, display_name, first_seen_at, last_seen_at, raw_json)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(contact_id) DO UPDATE SET
             phone_number = COALESCE(excluded.phone_number, whatsapp_contacts.phone_number),
             display_name = COALESCE(NULLIF(excluded.display_name, ''), whatsapp_contacts.display_name),
             last_seen_at = excluded.last_seen_at,
             raw_json = excluded.raw_json`,
        )
        .run(event.senderId, phoneNumber, event.senderName || phoneNumber || event.senderId, now, now, "{}");

      this.db
        .prepare(
          `INSERT INTO whatsapp_chats (
             chat_id, chat_type, display_name, last_message_id, last_message_at,
             inbound_message_count, outbound_message_count, updated_at, raw_json
           )
           VALUES (?, ?, ?, NULL, NULL, 0, 0, ?, ?)
           ON CONFLICT(chat_id) DO UPDATE SET
             chat_type = excluded.chat_type,
             display_name = COALESCE(NULLIF(excluded.display_name, ''), whatsapp_chats.display_name),
             updated_at = excluded.updated_at,
             raw_json = excluded.raw_json`,
        )
        .run(event.chatId, event.isGroup ? "group" : "direct", event.chatName || event.senderName || event.chatId, now, "{}");

      const timestamp = epochMsFromWhatsAppTimestamp(event.timestamp);
      const inserted = this.db
        .prepare(
          `INSERT OR IGNORE INTO whatsapp_messages (
             message_id, chat_id, contact_id, direction, message_timestamp, body_text,
             has_media, media_type, received_at, raw_json, to_number, session_id
           )
           VALUES (?, ?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.messageId,
          event.chatId,
          event.senderId,
          timestamp,
          event.body,
          event.hasMedia ? 1 : 0,
          event.mediaType,
          now,
          safeJson(event.raw),
          event.toNumber ?? null,
          event.sessionId ?? null,
        ).changes;

      if (inserted) {
        this.db
          .prepare(
            `UPDATE whatsapp_chats SET
               last_message_id = ?,
               last_message_at = ?,
               inbound_message_count = inbound_message_count + 1,
               updated_at = ?
             WHERE chat_id = ?`,
          )
          .run(event.messageId, timestamp, now, event.chatId);
      }

      if (inserted && event.hasMedia) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO whatsapp_message_media (
               message_id, media_type, mime_type, file_name, created_at, raw_json
             )
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            event.messageId,
            event.mediaType ?? "unknown",
            event.mimeType,
            event.fileName,
            now,
            safeJson(event.mediaRaw),
          );
      }

      this.db.exec("COMMIT");
      return { inserted: Boolean(inserted), direction: "inbound" };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  markMessageStatus(messageId: string, status: string): void {
    this.db.prepare("UPDATE whatsapp_messages SET processing_status = ? WHERE message_id = ?").run(status, messageId);
    if (status === "replied" || status === "failed" || status === "interrupted") {
      this.db
        .prepare(
          "UPDATE whatsapp_channel_audit SET lifecycle_state = ?, updated_at = ? WHERE provider_message_id = ?",
        )
        .run(status, Date.now(), messageId);
    }
  }

  claimMediaCoalescing(input: {
    providerMessageId: string;
    tenantId: string;
    channel: "whatsapp" | "telegram";
    artifactSha256: string;
    windowMs: number;
    now?: number;
  }): WhatsAppMediaCoalescingClaim {
    const now = input.now ?? Date.now();
    const cutoff = now - Math.max(1, input.windowMs);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db.prepare(
        `SELECT provider_message_id AS canonicalProviderMessageId, outcome_state AS state
         FROM whatsapp_media_coalescing
         WHERE tenant_id = ? AND channel = ? AND artifact_sha256 = ?
           AND role = 'owner' AND created_at >= ?
           AND outcome_state IN ('processing', 'completed')
         ORDER BY created_at ASC, provider_message_id ASC
         LIMIT 1`,
      ).get(input.tenantId, input.channel, input.artifactSha256, cutoff) as
        | { canonicalProviderMessageId: string; state: WhatsAppMediaCoalescingClaim["state"] }
        | undefined;
      const canonicalProviderMessageId = existing?.canonicalProviderMessageId ?? input.providerMessageId;
      const role = existing ? "duplicate" : "owner";
      const state = existing?.state ?? "processing";
      this.db.prepare(
        `INSERT INTO whatsapp_media_coalescing (
           provider_message_id, tenant_id, channel, artifact_sha256,
           canonical_provider_message_id, role, outcome_state, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.providerMessageId,
        input.tenantId,
        input.channel,
        input.artifactSha256,
        canonicalProviderMessageId,
        role,
        state,
        now,
        now,
      );
      this.db.exec("COMMIT");
      return {
        providerMessageId: input.providerMessageId,
        canonicalProviderMessageId,
        artifactSha256: input.artifactSha256,
        role,
        state,
      };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  completeMediaCoalescing(canonicalProviderMessageId: string, state: "completed" | "failed"): void {
    this.db.prepare(
      `UPDATE whatsapp_media_coalescing SET outcome_state = ?, updated_at = ?
       WHERE canonical_provider_message_id = ?`,
    ).run(state, Date.now(), canonicalProviderMessageId);
  }

  mediaCoalescing(providerMessageId: string): WhatsAppMediaCoalescingRecord | null {
    return (this.db.prepare(
      `SELECT provider_message_id AS providerMessageId,
         tenant_id AS tenantId, channel, artifact_sha256 AS artifactSha256,
         canonical_provider_message_id AS canonicalProviderMessageId,
         role, outcome_state AS state, created_at AS createdAt, updated_at AS updatedAt
       FROM whatsapp_media_coalescing WHERE provider_message_id = ?`,
    ).get(providerMessageId) as WhatsAppMediaCoalescingRecord | undefined) ?? null;
  }

  recordCoalescedChannelForwarding(input: {
    providerMessageId: string;
    canonicalProviderMessageId: string;
    artifactSha256: string;
    senderId: string;
    timing?: Partial<WhatsAppChannelTiming>;
  }): WhatsAppChannelAuditRecord {
    const canonical = this.channelAudit(input.canonicalProviderMessageId);
    if (!canonical) {
      throw new Error("canonical media outcome is not safely reusable");
    }
    const now = Date.now();
    this.db.prepare(
      `INSERT INTO whatsapp_channel_audit (
         provider_message_id, tenant_id, sender_id, transcript_text, transcript_provenance, transcription_failure_code,
         artifact_ref, artifact_sha256, downstream_destination, downstream_correlation_id,
         downstream_receipt_json, reply_text, canonical_provider_message_id, coalescing_state,
         failure_stage, failure_code, lifecycle_state, media_download_ms, transcription_queue_wait_ms,
         transcription_runtime_ms, downstream_ms, outbound_send_ms, total_lifecycle_ms,
         forwarded_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'coalesced', NULL, NULL, 'coalesced', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.providerMessageId,
      canonical.tenantId,
      input.senderId,
      canonical.transcriptText,
      canonical.transcriptProvenance,
      canonical.transcriptionFailureCode,
      canonical.artifactRef,
      input.artifactSha256,
      canonical.downstreamDestination,
      canonical.downstreamCorrelationId,
      canonical.downstreamReceipt ? safeJson(canonical.downstreamReceipt) : null,
      canonical.replyText,
      input.canonicalProviderMessageId,
      durationMs(input.timing?.mediaDownloadMs),
      durationMs(input.timing?.transcriptionQueueWaitMs),
      durationMs(input.timing?.transcriptionRuntimeMs),
      durationMs(input.timing?.downstreamMs),
      durationMs(input.timing?.outboundSendMs),
      durationMs(input.timing?.totalLifecycleMs),
      now,
      now,
    );
    return this.channelAudit(input.providerMessageId)!;
  }

  recordChannelForwarding(input: WhatsAppChannelAuditInput): void {
    const now = Date.now();
    this.db.prepare(
      `INSERT INTO whatsapp_channel_audit (
         provider_message_id, tenant_id, sender_id, transcript_text, transcript_provenance, transcription_failure_code,
         artifact_ref, artifact_sha256, downstream_destination, downstream_correlation_id,
         downstream_receipt_json, reply_text, canonical_provider_message_id, coalescing_state,
         failure_stage, failure_code, lifecycle_state, media_download_ms, transcription_queue_wait_ms,
         transcription_runtime_ms, downstream_ms, outbound_send_ms, total_lifecycle_ms,
         forwarded_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'forwarded', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_message_id) DO UPDATE SET
         tenant_id=excluded.tenant_id,
         sender_id=excluded.sender_id,
         transcript_text=excluded.transcript_text,
         transcript_provenance=excluded.transcript_provenance,
         transcription_failure_code=excluded.transcription_failure_code,
         artifact_ref=excluded.artifact_ref,
         artifact_sha256=excluded.artifact_sha256,
         downstream_destination=excluded.downstream_destination,
         downstream_correlation_id=excluded.downstream_correlation_id,
         downstream_receipt_json=excluded.downstream_receipt_json,
         reply_text=excluded.reply_text,
         canonical_provider_message_id=excluded.canonical_provider_message_id,
         coalescing_state=excluded.coalescing_state,
         failure_stage=NULL,
         failure_code=NULL,
         media_download_ms=excluded.media_download_ms,
         transcription_queue_wait_ms=excluded.transcription_queue_wait_ms,
         transcription_runtime_ms=excluded.transcription_runtime_ms,
         downstream_ms=excluded.downstream_ms,
         outbound_send_ms=excluded.outbound_send_ms,
         total_lifecycle_ms=excluded.total_lifecycle_ms,
         lifecycle_state='forwarded',
         updated_at=excluded.updated_at`,
    ).run(
      input.providerMessageId,
      input.tenantId,
      input.senderId,
      input.transcriptText ?? null,
      input.transcriptProvenance ?? null,
      auditCode(input.transcriptionFailureCode),
      input.artifactRef ?? null,
      input.artifactSha256 ?? null,
      input.downstreamDestination,
      input.downstreamCorrelationId ?? null,
      input.downstreamReceipt ? safeJson(input.downstreamReceipt) : null,
      boundedRecoveryReply(input.replyText),
      input.canonicalProviderMessageId ?? null,
      input.coalescingState ?? null,
      durationMs(input.timing?.mediaDownloadMs),
      durationMs(input.timing?.transcriptionQueueWaitMs),
      durationMs(input.timing?.transcriptionRuntimeMs),
      durationMs(input.timing?.downstreamMs),
      durationMs(input.timing?.outboundSendMs),
      durationMs(input.timing?.totalLifecycleMs),
      now, now,
    );
  }

  recordChannelFailure(input: WhatsAppChannelFailureInput): void {
    const now = Date.now();
    this.db.prepare(
      `INSERT INTO whatsapp_channel_audit (
         provider_message_id, tenant_id, sender_id, transcript_text, transcript_provenance, transcription_failure_code,
         artifact_ref, artifact_sha256, downstream_destination, downstream_correlation_id,
         downstream_receipt_json, reply_text, canonical_provider_message_id, coalescing_state,
         failure_stage, failure_code, lifecycle_state, media_download_ms,
         transcription_queue_wait_ms, transcription_runtime_ms, downstream_ms,
         outbound_send_ms, total_lifecycle_ms, forwarded_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'failed', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_message_id) DO UPDATE SET
         tenant_id=excluded.tenant_id,
         sender_id=excluded.sender_id,
         transcript_text=excluded.transcript_text,
         transcript_provenance=excluded.transcript_provenance,
         transcription_failure_code=excluded.transcription_failure_code,
         artifact_ref=excluded.artifact_ref,
         artifact_sha256=excluded.artifact_sha256,
         downstream_destination=excluded.downstream_destination,
         downstream_correlation_id=excluded.downstream_correlation_id,
         downstream_receipt_json=excluded.downstream_receipt_json,
         canonical_provider_message_id=excluded.canonical_provider_message_id,
         coalescing_state=excluded.coalescing_state,
         failure_stage=excluded.failure_stage,
         failure_code=excluded.failure_code,
         lifecycle_state='failed',
         media_download_ms=excluded.media_download_ms,
         transcription_queue_wait_ms=excluded.transcription_queue_wait_ms,
         transcription_runtime_ms=excluded.transcription_runtime_ms,
         downstream_ms=excluded.downstream_ms,
         outbound_send_ms=excluded.outbound_send_ms,
         total_lifecycle_ms=excluded.total_lifecycle_ms,
         updated_at=excluded.updated_at`,
    ).run(
      input.providerMessageId,
      input.tenantId,
      input.senderId,
      input.transcriptText ?? null,
      input.transcriptProvenance ?? null,
      auditCode(input.transcriptionFailureCode),
      input.artifactRef ?? null,
      input.artifactSha256 ?? null,
      input.downstreamDestination,
      input.downstreamCorrelationId ?? null,
      input.downstreamReceipt ? safeJson(input.downstreamReceipt) : null,
      input.canonicalProviderMessageId ?? null,
      input.coalescingState ?? null,
      input.failureStage,
      input.failureCode,
      durationMs(input.timing?.mediaDownloadMs),
      durationMs(input.timing?.transcriptionQueueWaitMs),
      durationMs(input.timing?.transcriptionRuntimeMs),
      durationMs(input.timing?.downstreamMs),
      durationMs(input.timing?.outboundSendMs),
      durationMs(input.timing?.totalLifecycleMs),
      now,
      now,
    );
  }

  recordChannelTiming(providerMessageId: string, timing: Partial<WhatsAppChannelTiming>): void {
    const entries = [
      ["media_download_ms", timing.mediaDownloadMs],
      ["transcription_queue_wait_ms", timing.transcriptionQueueWaitMs],
      ["transcription_runtime_ms", timing.transcriptionRuntimeMs],
      ["downstream_ms", timing.downstreamMs],
      ["outbound_send_ms", timing.outboundSendMs],
      ["total_lifecycle_ms", timing.totalLifecycleMs],
    ] as const;
    const present = entries.filter((entry) => entry[1] !== undefined);
    if (present.length === 0) return;
    const assignments = present.map(([column]) => `${column} = ?`).join(", ");
    const values = present.map(([, value]) => durationMs(value));
    this.db.prepare(
      `UPDATE whatsapp_channel_audit SET ${assignments}, updated_at = ? WHERE provider_message_id = ?`,
    ).run(...values, Date.now(), providerMessageId);
  }

  channelAudit(providerMessageId: string): WhatsAppChannelAuditRecord | null {
    const row = this.db.prepare(
      `SELECT provider_message_id AS providerMessageId, tenant_id AS tenantId,
         sender_id AS senderId, transcript_text AS transcriptText,
         transcript_provenance AS transcriptProvenance,
         transcription_failure_code AS transcriptionFailureCode, artifact_ref AS artifactRef,
         artifact_sha256 AS artifactSha256, downstream_destination AS downstreamDestination,
         downstream_correlation_id AS downstreamCorrelationId,
         downstream_receipt_json AS downstreamReceiptJson, reply_text AS replyText,
         canonical_provider_message_id AS canonicalProviderMessageId,
         coalescing_state AS coalescingState,
         failure_stage AS failureStage, failure_code AS failureCode,
         lifecycle_state AS lifecycleState,
         outbound_provider_id AS outboundProviderId, outbound_status AS outboundStatus,
         media_download_ms AS mediaDownloadMs,
         transcription_queue_wait_ms AS transcriptionQueueWaitMs,
         transcription_runtime_ms AS transcriptionRuntimeMs,
         downstream_ms AS downstreamMs, outbound_send_ms AS outboundSendMs,
         total_lifecycle_ms AS totalLifecycleMs,
         forwarded_at AS forwardedAt, updated_at AS updatedAt
       FROM whatsapp_channel_audit WHERE provider_message_id = ?`,
    ).get(providerMessageId) as
      | (Omit<WhatsAppChannelAuditRecord, "downstreamReceipt" | "timing"> & {
          downstreamReceiptJson: string | null;
          mediaDownloadMs: number | null;
          transcriptionQueueWaitMs: number | null;
          transcriptionRuntimeMs: number | null;
          downstreamMs: number | null;
          outboundSendMs: number | null;
          totalLifecycleMs: number | null;
        })
      | undefined;
    if (!row) return null;
    const {
      downstreamReceiptJson,
      mediaDownloadMs,
      transcriptionQueueWaitMs,
      transcriptionRuntimeMs,
      downstreamMs,
      outboundSendMs,
      totalLifecycleMs,
      ...record
    } = row;
    const mediaRecovery = this.mediaRecovery(providerMessageId);
    return {
      ...record,
      downstreamReceipt: downstreamReceiptJson
        ? (JSON.parse(downstreamReceiptJson) as Record<string, unknown>)
        : null,
      timing: {
        mediaDownloadMs,
        transcriptionQueueWaitMs,
        transcriptionRuntimeMs,
        downstreamMs,
        outboundSendMs,
        totalLifecycleMs,
      },
      ...(mediaRecovery ? { mediaRecovery } : {}),
    };
  }

  claimInterruptedMediaRecovery(): WhatsAppMediaRecoveryClaim | null {
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(
        `SELECT r.provider_message_id AS providerMessageId,
           r.recovery_kind AS kind, r.reply_text AS replyText,
           m.chat_id AS chatId, m.contact_id AS contactId
         FROM whatsapp_media_recovery r
         JOIN whatsapp_messages m ON m.message_id = r.provider_message_id
         WHERE r.recovery_state = 'pending'
         ORDER BY r.created_at ASC
         LIMIT 1`,
      ).get() as Omit<WhatsAppMediaRecoveryClaim, "state" | "claimedAt"> | undefined;
      if (!row) {
        this.db.exec("COMMIT");
        return null;
      }
      const claimed = this.db.prepare(
        `UPDATE whatsapp_media_recovery
         SET recovery_state = 'claimed', claimed_at = ?, updated_at = ?
         WHERE provider_message_id = ? AND recovery_state = 'pending'`,
      ).run(now, now, row.providerMessageId).changes;
      this.db.exec("COMMIT");
      return claimed ? { ...row, state: "claimed", claimedAt: now } : null;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  completeInterruptedMediaRecovery(
    claim: WhatsAppMediaRecoveryClaim,
    outcome: { sentMessageId: string; intentId?: string; raw?: unknown } | { error: string },
  ): void {
    const now = Date.now();
    const sent = "sentMessageId" in outcome;
    const recoveryState: WhatsAppMediaRecoveryState = sent
      ? claim.kind === "forwarded_reply" ? "recovered_replied" : "failure_notified"
      : "provider_notification_failed";
    const messageStatus = sent
      ? claim.kind === "forwarded_reply" ? "replied" : "failed_notified"
      : "failed";
    const outboundStatus = sent
      ? claim.kind === "forwarded_reply" ? "recovery_sent" : "recovery_notice_sent"
      : "recovery_failed";
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (sent) {
        this.db.prepare(
          `UPDATE whatsapp_outbound_intents
           SET sent_provider_message_id = ?, intent_state = 'sent', error_text = NULL, updated_at = ?
           WHERE intent_id = ? AND intent_state = 'pending'`,
        ).run(outcome.sentMessageId, now, outcome.intentId ?? "");
      }
      this.db.prepare(
        `INSERT INTO whatsapp_outbound_audit (
           audit_id, message_id, chat_id, contact_id, body_text, status, error_text,
           sent_message_id, created_at, raw_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `whaudit_${randomUUID().replaceAll("-", "")}`,
        claim.providerMessageId,
        claim.chatId,
        claim.contactId,
        claim.replyText,
        outboundStatus,
        sent ? null : outcome.error,
        sent ? outcome.sentMessageId : null,
        now,
        safeJson(sent ? outcome.raw : {}),
      );
      this.db.prepare(
        `UPDATE whatsapp_media_recovery
         SET recovery_state = ?, outbound_provider_id = ?, error_text = ?,
             completed_at = ?, updated_at = ?
         WHERE provider_message_id = ? AND recovery_state = 'claimed'`,
      ).run(
        recoveryState,
        sent ? outcome.sentMessageId : null,
        sent ? null : outcome.error,
        now,
        now,
        claim.providerMessageId,
      );
      this.db.prepare("UPDATE whatsapp_messages SET processing_status = ? WHERE message_id = ?")
        .run(messageStatus, claim.providerMessageId);
      this.db.prepare(
        `UPDATE whatsapp_channel_audit
         SET lifecycle_state = ?, outbound_provider_id = ?, outbound_status = ?, updated_at = ?
         WHERE provider_message_id = ?`,
      ).run(
        sent && claim.kind === "forwarded_reply" ? "replied" : "failed",
        sent ? outcome.sentMessageId : null,
        outboundStatus,
        now,
        claim.providerMessageId,
      );
      if (sent && claim.kind === "forwarded_reply") {
        this.db.prepare(
          `UPDATE whatsapp_media_coalescing
           SET outcome_state = 'completed', updated_at = ?
           WHERE canonical_provider_message_id = ?`,
        ).run(now, claim.providerMessageId);
        this.db.prepare(
          `UPDATE whatsapp_voice_jobs
           SET job_state = 'completed', updated_at = ?
           WHERE provider_message_id = ? AND job_state = 'reply_ready'`,
        ).run(now, claim.providerMessageId);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  mediaRecovery(providerMessageId: string): WhatsAppMediaRecoveryRecord | null {
    return (this.db.prepare(
      `SELECT provider_message_id AS providerMessageId, recovery_kind AS kind,
         recovery_state AS state, reply_text AS replyText,
         outbound_provider_id AS outboundProviderId, error_text AS errorText,
         claimed_at AS claimedAt, completed_at AS completedAt,
         created_at AS createdAt, updated_at AS updatedAt
       FROM whatsapp_media_recovery WHERE provider_message_id = ?`,
    ).get(providerMessageId) as WhatsAppMediaRecoveryRecord | undefined) ?? null;
  }

  recordInboundTranscript(messageId: string, transcript: string): void {
    this.db
      .prepare(
        `UPDATE whatsapp_messages
         SET body_text = ?
         WHERE message_id = ?
           AND direction = 'inbound'`,
      )
      .run(transcript, messageId);
  }

  markMediaStorageStatus(messageId: string, status: string): void {
    this.db
      .prepare(
        `UPDATE whatsapp_message_media
         SET storage_status = ?
         WHERE message_id = ?`,
      )
      .run(status, messageId);
  }

  recordOutboundAudit(input: {
    messageId?: string | null;
    chatId: string;
    contactId?: string | null;
    bodyText?: string;
    status: string;
    errorText?: string | null;
    sentMessageId?: string | null;
    raw?: unknown;
  }): void {
    this.db
      .prepare(
        `INSERT INTO whatsapp_outbound_audit (
           audit_id, message_id, chat_id, contact_id, body_text, status, error_text,
           sent_message_id, created_at, raw_json
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `whaudit_${randomUUID().replaceAll("-", "")}`,
        input.messageId ?? null,
        input.chatId,
        input.contactId ?? null,
        input.bodyText ?? "",
        input.status,
        input.errorText ?? null,
        input.sentMessageId ?? null,
        Date.now(),
        safeJson(input.raw),
      );
    if (input.messageId) {
      this.db.prepare(
        `UPDATE whatsapp_channel_audit
         SET outbound_provider_id = COALESCE(?, outbound_provider_id), outbound_status = ?, updated_at = ?
         WHERE provider_message_id = ?`,
      ).run(input.sentMessageId ?? null, input.status, Date.now(), input.messageId);
    }
  }

  prepareOutboundIntent(input: {
    sourceMessageId: string;
    tenantId?: string | null;
    providerMessageId: string;
    chatId: string;
    contactId?: string | null;
    bodyText: string;
    successStatus: string;
    receiptEligible?: boolean;
  }): WhatsAppOutboundIntent {
    const receiptEligible = input.receiptEligible === true;
    const tenantId = input.tenantId?.trim() || null;
    if (receiptEligible && !tenantId) {
      throw new Error("A terminal receipt outbound intent requires an exact tenant");
    }
    const intentId = `waintent_${createHash("sha256")
      .update(tenantId ?? "")
      .update("\0")
      .update(input.sourceMessageId)
      .update("\0")
      .update(input.chatId)
      .update("\0")
      .update(input.contactId ?? "")
      .update("\0")
      .update(input.successStatus)
      .update("\0")
      .update(receiptEligible ? "receipt" : "ordinary")
      .update("\0")
      .update(input.bodyText)
      .digest("hex")}`;
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(
        `INSERT OR IGNORE INTO whatsapp_outbound_intents (
           intent_id, source_message_id, tenant_id, provider_message_id,
           sent_provider_message_id, chat_id,
           contact_id, body_text, success_status, receipt_eligible, intent_state,
           error_text, created_at, updated_at
         ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`,
      ).run(
        intentId,
        input.sourceMessageId,
        tenantId,
        input.providerMessageId,
        input.chatId,
        input.contactId ?? null,
        input.bodyText,
        input.successStatus,
        receiptEligible ? 1 : 0,
        now,
        now,
      );
      const intent = this.outboundIntentById(intentId);
      this.db.exec("COMMIT");
      if (!intent) throw new Error("Failed to persist WhatsApp outbound intent");
      return intent;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The provider id of an intent another path already sent, or null (ZAL-A16). */
  sentOutboundIntentId(intentId: string): string | null {
    const intent = this.outboundIntentById(intentId);
    return intent?.state === "sent" ? intent.sentProviderMessageId ?? intent.providerMessageId : null;
  }

  /**
   * EPIC-20 A6: record WhatsApp's receipt for one message we sent. Only moves
   * forward (delivered, then read); a failure never overwrites delivered/read.
   */
  recordOutboundDeliveryStatus(sentMessageId: string, status: WhatsAppOutboundDeliveryStatus, at = Date.now()): boolean {
    const id = sentMessageId.trim();
    if (!id) return false;
    const rank = OUTBOUND_DELIVERY_RANK[status];
    return this.db.prepare(
      `UPDATE whatsapp_outbound_intents
       SET delivery_status = ?, delivery_status_at = ?
       WHERE (sent_provider_message_id = ? OR provider_message_id = ?)
         AND (CASE COALESCE(delivery_status, '')
                WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 WHEN 'failed' THEN 1 ELSE 0 END) < ?`,
    ).run(status, at, id, id, rank).changes > 0;
  }

  /**
   * EPIC-20 A6: the delivery state of one message this tenant sent, by its
   * sentMessageId. Never returns the message text; another tenant's id reads as null.
   */
  outboundDeliveryReceipt(tenantId: string, sentMessageId: string): WhatsAppOutboundDeliveryReceipt | null {
    const id = sentMessageId.trim();
    const tenant = tenantId.trim();
    if (!id || !tenant) return null;
    const row = this.db.prepare(
      `SELECT COALESCE(sent_provider_message_id, provider_message_id) AS sentMessageId,
              intent_state AS state, error_text AS errorText,
              delivery_status AS deliveryStatus, delivery_status_at AS deliveryStatusAt,
              updated_at AS updatedAt
       FROM whatsapp_outbound_intents
       WHERE tenant_id = ? AND (sent_provider_message_id = ? OR provider_message_id = ?)
       ORDER BY updated_at DESC LIMIT 1`,
    ).get(tenant, id, id) as {
      sentMessageId: string; state: string; errorText: string | null;
      deliveryStatus: string | null; deliveryStatusAt: number | null; updatedAt: number;
    } | undefined;
    if (!row) return null;
    if (row.deliveryStatus === "read" || row.deliveryStatus === "delivered") {
      return { sentMessageId: row.sentMessageId, status: row.deliveryStatus, at: row.deliveryStatusAt ?? row.updatedAt };
    }
    if (row.deliveryStatus === "failed" || (row.state !== "sent" && row.errorText)) {
      return { sentMessageId: row.sentMessageId, status: "failed", at: row.deliveryStatusAt ?? row.updatedAt };
    }
    if (row.state === "sent") return { sentMessageId: row.sentMessageId, status: "sent", at: row.updatedAt };
    return { sentMessageId: row.sentMessageId, status: "pending", at: row.updatedAt };
  }

  completeOutboundIntent(
    intent: WhatsAppOutboundIntent,
    outcome: { sentMessageId: string; raw?: unknown },
  ): WhatsAppOutboundIntent {
    const sentMessageId = outcome.sentMessageId.trim();
    if (!sentMessageId) throw new Error("WhatsApp provider returned no delivery receipt");
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const completedNow = this.db.prepare(
        `UPDATE whatsapp_outbound_intents
         SET sent_provider_message_id = ?, intent_state = 'sent', error_text = NULL, updated_at = ?
         WHERE intent_id = ? AND intent_state = 'pending'`,
      ).run(sentMessageId, now, intent.intentId).changes;
      if (!completedNow) {
        const completed = this.outboundIntentById(intent.intentId);
        this.db.exec("COMMIT");
        if (!completed) throw new Error("Failed to complete WhatsApp outbound intent");
        return completed;
      }
      this.db.prepare(
        `INSERT INTO whatsapp_outbound_audit (
           audit_id, message_id, chat_id, contact_id, body_text, status,
           error_text, sent_message_id, created_at, raw_json
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      ).run(
        `whaudit_${randomUUID().replaceAll("-", "")}`,
        intent.sourceMessageId,
        intent.chatId,
        intent.contactId,
        intent.bodyText,
        intent.successStatus,
        sentMessageId,
        now,
        safeJson(outcome.raw),
      );
      this.db.prepare(
        `UPDATE whatsapp_channel_audit
         SET outbound_provider_id = ?, outbound_status = ?, updated_at = ?
         WHERE provider_message_id = ?`,
      ).run(sentMessageId, intent.successStatus, now, intent.sourceMessageId);
      const completed = this.outboundIntentById(intent.intentId);
      this.db.exec("COMMIT");
      if (!completed) throw new Error("Failed to complete WhatsApp outbound intent");
      return completed;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  recordOutboundIntentFailure(intent: WhatsAppOutboundIntent, error: string): void {
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const recorded = this.db.prepare(
        `UPDATE whatsapp_outbound_intents SET error_text = ?, updated_at = ?
         WHERE intent_id = ? AND intent_state = 'pending'`,
      ).run(error, now, intent.intentId).changes;
      if (!recorded) {
        this.db.exec("COMMIT");
        return;
      }
      this.db.prepare(
         `INSERT INTO whatsapp_outbound_audit (
           audit_id, message_id, chat_id, contact_id, body_text, status,
           error_text, sent_message_id, created_at, raw_json
         ) VALUES (?, ?, ?, ?, ?, 'failed', ?, ?, ?, '{}')`,
      ).run(
        `whaudit_${randomUUID().replaceAll("-", "")}`,
        intent.sourceMessageId,
        intent.chatId,
        intent.contactId,
        intent.bodyText,
        error,
        null,
        now,
      );
      this.db.exec("COMMIT");
    } catch (failure) {
      this.db.exec("ROLLBACK");
      throw failure;
    }
  }

  recoverableReceiptIntent(
    tenantId: string,
    sourceMessageId: string,
  ): WhatsAppOutboundIntent | null {
    const row = this.db.prepare(
      `SELECT intent_id, source_message_id, tenant_id, provider_message_id,
         sent_provider_message_id, chat_id,
         contact_id, body_text, success_status, receipt_eligible, intent_state,
         error_text, created_at, updated_at
       FROM whatsapp_outbound_intents
       WHERE tenant_id = ? AND source_message_id = ? AND receipt_eligible = 1
         AND success_status <> 'failure_notice_sent'
       ORDER BY created_at DESC
       LIMIT 1`,
    ).get(tenantId, sourceMessageId) as Record<string, unknown> | undefined;
    return row ? outboundIntentFromRow(row) : null;
  }

  pendingReceiptIntents(): WhatsAppOutboundIntent[] {
    return (this.db.prepare(
      `SELECT i.intent_id, i.source_message_id, i.tenant_id, i.provider_message_id,
         i.sent_provider_message_id, i.chat_id, i.contact_id, i.body_text, i.success_status, i.receipt_eligible,
         i.intent_state, i.error_text, i.created_at, i.updated_at
       FROM whatsapp_outbound_intents i
       WHERE i.intent_state = 'pending'
         AND i.receipt_eligible = 1
         AND i.success_status <> 'failure_notice_sent'
         AND NOT EXISTS (
           SELECT 1 FROM whatsapp_media_recovery r
           WHERE r.provider_message_id = i.source_message_id
         )
       ORDER BY i.created_at`,
    ).all() as unknown as Record<string, unknown>[]).map(outboundIntentFromRow);
  }

  recordPortedReceiptDelivery(
    sourceMessageId: string,
    sentProviderMessageId: string,
    outboundStatus: "sent" | "recovery_sent",
  ): void {
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(
        "UPDATE whatsapp_messages SET processing_status = 'replied' WHERE message_id = ?",
      ).run(sourceMessageId);
      this.db.prepare(
        `UPDATE whatsapp_channel_audit
         SET lifecycle_state = 'replied', outbound_provider_id = ?, outbound_status = ?, updated_at = ?
         WHERE provider_message_id = ?`,
      ).run(sentProviderMessageId, outboundStatus, now, sourceMessageId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private outboundIntentById(intentId: string): WhatsAppOutboundIntent | null {
    const row = this.db.prepare(
      `SELECT intent_id, source_message_id, tenant_id, provider_message_id,
         sent_provider_message_id, chat_id,
         contact_id, body_text, success_status, receipt_eligible, intent_state,
         error_text, created_at, updated_at
       FROM whatsapp_outbound_intents WHERE intent_id = ?`,
    ).get(intentId) as Record<string, unknown> | undefined;
    return row ? outboundIntentFromRow(row) : null;
  }

  /**
   * Hot-path rule (docs/evidence/sqlite-hot-path-audit-2026-10-12.md): status/diagnostics are
   * polled and must not scan the unbounded message/audit tables. Indexes make the "latest row"
   * and by-message lookups range seeks; trigger-maintained counters make the row counts O(1).
   */
  private ensureHotPathIndexesAndCounters(): void {
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_received
        ON whatsapp_messages(received_at);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_inbound_contact
        ON whatsapp_messages(contact_id, received_at) WHERE direction='inbound' AND has_media=1;
      CREATE INDEX IF NOT EXISTS idx_whatsapp_outbound_audit_created
        ON whatsapp_outbound_audit(created_at);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_outbound_audit_message
        ON whatsapp_outbound_audit(message_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_media_followups_media
        ON whatsapp_media_followups(media_message_id);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_media_coalescing_canonical
        ON whatsapp_media_coalescing(canonical_provider_message_id);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_voice_jobs_failure
        ON whatsapp_voice_jobs(tenant_id, updated_at) WHERE failure_reason IS NOT NULL;
    `);
    const hadCounters = this.db
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='whatsapp_status_counters'")
      .get() !== undefined;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS whatsapp_status_counters (
        scope TEXT NOT NULL,
        status TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (scope, status)
      );
      CREATE TRIGGER IF NOT EXISTS whatsapp_counters_msg_ins AFTER INSERT ON whatsapp_messages BEGIN
        INSERT INTO whatsapp_status_counters (scope, status, count) VALUES ('message', NEW.processing_status, 1)
          ON CONFLICT (scope, status) DO UPDATE SET count = count + 1;
      END;
      CREATE TRIGGER IF NOT EXISTS whatsapp_counters_msg_upd AFTER UPDATE OF processing_status ON whatsapp_messages
        WHEN OLD.processing_status IS NOT NEW.processing_status BEGIN
        UPDATE whatsapp_status_counters SET count = count - 1 WHERE scope = 'message' AND status = OLD.processing_status;
        INSERT INTO whatsapp_status_counters (scope, status, count) VALUES ('message', NEW.processing_status, 1)
          ON CONFLICT (scope, status) DO UPDATE SET count = count + 1;
      END;
      CREATE TRIGGER IF NOT EXISTS whatsapp_counters_msg_del AFTER DELETE ON whatsapp_messages BEGIN
        UPDATE whatsapp_status_counters SET count = count - 1 WHERE scope = 'message' AND status = OLD.processing_status;
      END;
      CREATE TRIGGER IF NOT EXISTS whatsapp_counters_audit_ins AFTER INSERT ON whatsapp_outbound_audit BEGIN
        INSERT INTO whatsapp_status_counters (scope, status, count) VALUES ('outbound', NEW.status, 1)
          ON CONFLICT (scope, status) DO UPDATE SET count = count + 1;
      END;
      CREATE TRIGGER IF NOT EXISTS whatsapp_counters_audit_upd AFTER UPDATE OF status ON whatsapp_outbound_audit
        WHEN OLD.status IS NOT NEW.status BEGIN
        UPDATE whatsapp_status_counters SET count = count - 1 WHERE scope = 'outbound' AND status = OLD.status;
        INSERT INTO whatsapp_status_counters (scope, status, count) VALUES ('outbound', NEW.status, 1)
          ON CONFLICT (scope, status) DO UPDATE SET count = count + 1;
      END;
      CREATE TRIGGER IF NOT EXISTS whatsapp_counters_audit_del AFTER DELETE ON whatsapp_outbound_audit BEGIN
        UPDATE whatsapp_status_counters SET count = count - 1 WHERE scope = 'outbound' AND status = OLD.status;
      END;
    `);
    if (!hadCounters) {
      // One-time backfill when the counters are first introduced on an existing database.
      this.db.exec(`
        INSERT OR REPLACE INTO whatsapp_status_counters (scope, status, count)
          SELECT 'message', processing_status, COUNT(*) FROM whatsapp_messages GROUP BY processing_status;
        INSERT OR REPLACE INTO whatsapp_status_counters (scope, status, count)
          SELECT 'outbound', status, COUNT(*) FROM whatsapp_outbound_audit GROUP BY status;
      `);
    }
  }

  private counters(scope: "message" | "outbound"): Array<{ status: string; count: number }> {
    return this.db
      .prepare("SELECT status, count FROM whatsapp_status_counters WHERE scope = ? AND count > 0")
      .all(scope) as unknown as Array<{ status: string; count: number }>;
  }

  lastActivity(): number | null {
    // MIN/MAX on an indexed column is a single b-tree seek; never scan the tables.
    const inbound = this.db.prepare("SELECT MAX(received_at) AS at FROM whatsapp_messages").get() as
      | { at: number | null }
      | undefined;
    const outbound = this.db.prepare("SELECT MAX(created_at) AS at FROM whatsapp_outbound_audit").get() as
      | { at: number | null }
      | undefined;
    const candidates = [inbound?.at, outbound?.at].filter((value): value is number => typeof value === "number");
    return candidates.length > 0 ? Math.max(...candidates) : null;
  }

  diagnostics(): WhatsAppStoreDiagnostics {
    const inboundMessages = this.countMessages();
    const outboundAudits = this.countOutboundAudits();
    const processingRows = this.counters("message");
    const outboundRows = this.counters("outbound");
    const lastInbound = this.db
      .prepare(
        `SELECT m.received_at, m.contact_id, m.processing_status, c.chat_type
         FROM whatsapp_messages m
         LEFT JOIN whatsapp_chats c ON c.chat_id = m.chat_id
         ORDER BY m.received_at DESC LIMIT 1`,
      )
      .get() as
      | { received_at: number; contact_id: string | null; processing_status: string; chat_type: string | null }
      | undefined;
    const lastOutbound = this.db
      .prepare("SELECT created_at, status FROM whatsapp_outbound_audit ORDER BY created_at DESC LIMIT 1")
      .get() as { created_at: number; status: string } | undefined;

    return {
      inboundMessages,
      outboundAudits,
      processingCounts: Object.fromEntries(processingRows.map((row) => [row.status, Number(row.count)])),
      outboundCounts: Object.fromEntries(outboundRows.map((row) => [row.status, Number(row.count)])),
      lastInbound: lastInbound
        ? {
            at: lastInbound.received_at,
            sender: lastInbound.contact_id ? maskPhoneNumber(lastInbound.contact_id) : null,
            status: lastInbound.processing_status,
            isGroup: lastInbound.chat_type === "group",
          }
        : null,
      lastOutbound: lastOutbound ? { at: lastOutbound.created_at, status: lastOutbound.status } : null,
    };
  }

  latestDigestStatusForContact(contactId: string): WhatsAppDigestStatus | null {
    const message = this.db
      .prepare(
        // Voice notes are no longer a digest/ingest artifact — they're treated
        // as text and answered inline — so they must NOT surface as a
        // digest status. The shortcut now only reflects ingest
        // media (e.g. images), which still flow through the digest path.
        `SELECT message_id, chat_id, contact_id, received_at, message_timestamp, media_type, processing_status
         FROM whatsapp_messages
         WHERE direction='inbound'
           AND has_media=1
           AND (media_type IS NULL OR media_type NOT IN ('ptt','audio'))
           AND contact_id=?
         ORDER BY received_at DESC
         LIMIT 1`,
      )
      .get(contactId) as
      | {
          message_id: string;
          chat_id: string;
          contact_id: string | null;
          received_at: number;
          message_timestamp: number | null;
          media_type: string | null;
          processing_status: string;
        }
      | undefined;
    if (!message) return null;

    const report = this.db
      .prepare(
        `SELECT created_at, status, body_text, error_text
         FROM whatsapp_outbound_audit
         WHERE message_id=?
           AND status IN ('digest_report_sent', 'digest_failed', 'ack_sent')
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(message.message_id) as
      | { created_at: number; status: string; body_text: string; error_text: string | null }
      | undefined;

    return {
      messageId: message.message_id,
      chatId: message.chat_id,
      contactId: message.contact_id,
      receivedAt: message.received_at,
      messageTimestamp: message.message_timestamp,
      mediaType: message.media_type,
      status: message.processing_status,
      lastReport: report
        ? {
            at: report.created_at,
            status: report.status,
            bodyText: report.body_text,
            errorText: report.error_text,
          }
        : null,
    };
  }

  linkRecentMediaFollowUp(event: WhatsAppInboundEvent, maxAgeMs = 10 * 60 * 1000): WhatsAppMediaFollowUpLink | null {
    if (event.hasMedia) return null;
    const text = event.body.trim();
    if (!this.isMediaFollowUpText(text)) return null;
    const current = this.db
      .prepare("SELECT received_at AS receivedAt FROM whatsapp_messages WHERE message_id = ?")
      .get(event.messageId) as { receivedAt: number } | undefined;
    const eventAt = current?.receivedAt ?? Date.now();
    const since = eventAt - maxAgeMs;
    const media = this.db
      .prepare(
        `SELECT
           message_id AS messageId,
           received_at AS receivedAt,
           media_type AS mediaType,
           processing_status AS mediaStatus
         FROM whatsapp_messages
         WHERE direction='inbound'
           AND has_media=1
           AND (media_type IS NULL OR media_type NOT IN ('ptt','audio'))
           AND received_at <= ?
           AND received_at >= ?
           AND chat_id = ?
           AND contact_id = ?
         ORDER BY received_at DESC
         LIMIT 1`,
      )
      .get(eventAt, since, event.chatId, event.senderId) as
      | { messageId: string; receivedAt: number; mediaType: string | null; mediaStatus: string }
      | undefined;
    if (!media) return null;

    const ageMs = Math.max(0, eventAt - media.receivedAt);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO whatsapp_media_followups (
           followup_message_id, media_message_id, created_at, raw_json
         )
         VALUES (?, ?, ?, ?)`,
      )
      .run(event.messageId, media.messageId, Date.now(), safeJson({ reason: "nearby_media_followup", ageMs }));
    return {
      mediaMessageId: media.messageId,
      followupMessageId: event.messageId,
      mediaType: media.mediaType,
      mediaStatus: media.mediaStatus,
      mediaReceivedAt: media.receivedAt,
      ageMs,
      followupText: text,
    };
  }

  followUpsForMedia(messageId: string): WhatsAppTranscriptFollowUp[] {
    return (
      this.db
        .prepare(
          `SELECT
             f.followup_message_id AS messageId,
             COALESCE(m.message_timestamp, m.received_at) AS at,
             m.body_text AS bodyText
           FROM whatsapp_media_followups f
           JOIN whatsapp_messages m ON m.message_id = f.followup_message_id
           WHERE f.media_message_id = ?
           ORDER BY at ASC`,
        )
        .all(messageId) as unknown as WhatsAppTranscriptFollowUp[]
    ).map((row) => ({ at: row.at, messageId: row.messageId, bodyText: row.bodyText }));
  }

  private isMediaFollowUpText(text: string): boolean {
    if (!text || text.length > 500) return false;
    return /\b(?:related to|for|about|regarding|comment(?: is)?|add(?:ing)? this comment|attach(?: this)?|did this happen already|did it happen already)\b[\s\S]{0,120}\b(?:picture|image|screenshot|photo|attachment|media|this|that)\b/i.test(
      text,
    );
  }

  recentTranscript(input: WhatsAppTranscriptQuery = {}): WhatsAppTranscriptEntry[] {
    const sinceMs = input.sinceMs ?? Date.now() - 2 * 60 * 60 * 1000;
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
    const contact = input.contactId ? normalizeWhatsAppIdentifier(input.contactId) : "";
    const chat = input.chatId ?? "";
    const message = input.messageId?.trim() ?? "";
    const tenantId = input.tenantId?.trim() ?? "";
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT
             direction,
             COALESCE(message_timestamp, received_at) AS at,
             message_id AS messageId,
             chat_id AS chatId,
             contact_id AS contactId,
             body_text AS bodyText,
             processing_status AS status,
             media_type AS mediaType,
             NULL AS sentMessageId
           FROM whatsapp_messages AS m
           WHERE received_at >= ?
             AND (? = '' OR EXISTS (
               SELECT 1 FROM whatsapp_channel_audit AS inbound_tenant
               WHERE inbound_tenant.provider_message_id = m.message_id
                 AND inbound_tenant.tenant_id = ?
             ))
           UNION ALL
           SELECT
             'outbound' AS direction,
             created_at AS at,
             message_id AS messageId,
             chat_id AS chatId,
             contact_id AS contactId,
             body_text AS bodyText,
             status AS status,
             NULL AS mediaType,
             sent_message_id AS sentMessageId
           FROM whatsapp_outbound_audit AS o
           WHERE created_at >= ?
             AND (? = '' OR EXISTS (
               SELECT 1 FROM whatsapp_channel_audit AS outbound_tenant
               WHERE outbound_tenant.provider_message_id = o.message_id
                 AND outbound_tenant.tenant_id = ?
             ))
         )
         WHERE (? = '' OR REPLACE(REPLACE(REPLACE(COALESCE(contactId, ''), '@s.whatsapp.net', ''), '@lid', ''), '+', '') LIKE '%' || ? || '%')
           AND (? = '' OR chatId = ?)
           AND (? = '' OR messageId = ? OR sentMessageId = ?)
         ORDER BY at DESC
         LIMIT ?`,
      )
      .all(
        sinceMs,
        tenantId,
        tenantId,
        sinceMs,
        tenantId,
        tenantId,
        contact,
        contact,
        chat,
        chat,
        message,
        message,
        message,
        limit,
      ) as unknown as Array<{
      direction: "inbound" | "outbound";
      at: number;
      messageId: string | null;
      chatId: string;
      contactId: string | null;
      bodyText: string;
      status: string;
      mediaType: string | null;
      sentMessageId: string | null;
    }>;
    const inboundMessageIds = [
      ...new Set(rows.filter((row) => row.direction === "inbound" && row.messageId).map((row) => row.messageId as string)),
    ];
    const mediaByMessage = new Map<string, WhatsAppTranscriptMedia[]>();
    const receiptsByMessage = new Map<string, WhatsAppTranscriptReceipt[]>();
    const followUpsByMessage = new Map<string, WhatsAppTranscriptFollowUp[]>();
    const channelAuditByMessage = new Map<string, WhatsAppChannelAuditRecord>();
    const mediaRecoveryByMessage = new Map<string, WhatsAppMediaRecoveryRecord>();
    const mediaCoalescingByMessage = new Map<string, WhatsAppMediaCoalescingRecord>();
    if (inboundMessageIds.length > 0) {
      const placeholders = inboundMessageIds.map(() => "?").join(",");
      const mediaRows = this.db
        .prepare(
          `SELECT
             message_id AS messageId,
             media_id AS mediaId,
             media_type AS mediaType,
             mime_type AS mimeType,
             file_name AS fileName,
             storage_status AS storageStatus
           FROM whatsapp_message_media
           WHERE message_id IN (${placeholders})
           ORDER BY media_id ASC`,
        )
        .all(...inboundMessageIds) as unknown as Array<{
        messageId: string;
        mediaId: number;
        mediaType: string;
        mimeType: string | null;
        fileName: string | null;
        storageStatus: string;
      }>;
      for (const row of mediaRows) {
        const bucket = mediaByMessage.get(row.messageId) ?? [];
        bucket.push({
          mediaId: row.mediaId,
          mediaType: row.mediaType,
          mimeType: row.mimeType,
          fileName: row.fileName,
          storageStatus: row.storageStatus,
        });
        mediaByMessage.set(row.messageId, bucket);
      }

      const receiptRows = this.db
        .prepare(
          `SELECT
             message_id AS messageId,
             created_at AS at,
             status,
             sent_message_id AS sentMessageId,
             body_text AS bodyText
           FROM whatsapp_outbound_audit
           WHERE message_id IN (${placeholders})
           ORDER BY created_at ASC`,
        )
        .all(...inboundMessageIds) as unknown as Array<{
        messageId: string;
        at: number;
        status: string;
        sentMessageId: string | null;
        bodyText: string;
      }>;
      for (const row of receiptRows) {
        const receipt = receiptFromOutbound(row);
        if (!receipt) continue;
        const bucket = receiptsByMessage.get(row.messageId) ?? [];
        bucket.push(receipt);
        receiptsByMessage.set(row.messageId, bucket);
      }

      const followUpRows = this.db
        .prepare(
          `SELECT
             f.media_message_id AS mediaMessageId,
             f.followup_message_id AS messageId,
             COALESCE(m.message_timestamp, m.received_at) AS at,
             m.body_text AS bodyText
           FROM whatsapp_media_followups f
           JOIN whatsapp_messages m ON m.message_id = f.followup_message_id
           WHERE f.media_message_id IN (${placeholders})
           ORDER BY at ASC`,
        )
        .all(...inboundMessageIds) as unknown as Array<{
        mediaMessageId: string;
        messageId: string;
        at: number;
        bodyText: string;
      }>;
      for (const row of followUpRows) {
        const bucket = followUpsByMessage.get(row.mediaMessageId) ?? [];
        bucket.push({ at: row.at, messageId: row.messageId, bodyText: row.bodyText });
        followUpsByMessage.set(row.mediaMessageId, bucket);
      }
      for (const messageId of inboundMessageIds) {
        const audit = this.channelAudit(messageId);
        if (audit) channelAuditByMessage.set(messageId, audit);
        const recovery = this.mediaRecovery(messageId);
        if (recovery) mediaRecoveryByMessage.set(messageId, recovery);
        const coalescing = this.mediaCoalescing(messageId);
        if (coalescing) mediaCoalescingByMessage.set(messageId, coalescing);
      }
    }

    return rows.reverse().map((row) => ({
      direction: row.direction,
      at: row.at,
      messageId: row.messageId,
      chatId: row.chatId,
      contactId: row.contactId,
      bodyText: row.bodyText,
      status: row.status,
      mediaType: row.mediaType,
      ...(row.sentMessageId ? { sentMessageId: row.sentMessageId } : {}),
      ...(row.direction === "inbound" && row.messageId && mediaByMessage.has(row.messageId) ? { media: mediaByMessage.get(row.messageId) } : {}),
      ...(row.direction === "inbound" && row.messageId && receiptsByMessage.has(row.messageId) ? { linkedReceipts: receiptsByMessage.get(row.messageId) } : {}),
      ...(row.direction === "inbound" && row.messageId && followUpsByMessage.has(row.messageId)
        ? { linkedFollowUps: followUpsByMessage.get(row.messageId) }
        : {}),
      ...(row.direction === "inbound" && row.messageId && channelAuditByMessage.has(row.messageId)
        ? { channelAudit: channelAuditByMessage.get(row.messageId) }
        : {}),
      ...(row.direction === "inbound" && row.messageId && mediaRecoveryByMessage.has(row.messageId)
        ? { mediaRecovery: mediaRecoveryByMessage.get(row.messageId) }
        : {}),
      ...(row.direction === "inbound" && row.messageId && mediaCoalescingByMessage.has(row.messageId)
        ? { mediaCoalescing: mediaCoalescingByMessage.get(row.messageId) }
        : {}),
    }));
  }

  recentNotifications(input: WhatsAppNotificationQuery = {}): WhatsAppNotificationEntry[] {
    const sinceMs = input.sinceMs ?? Date.now() - 24 * 60 * 60 * 1000;
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const contact = input.contactId ? normalizeWhatsAppIdentifier(input.contactId) : "";
    const chat = input.chatId ?? "";
    const query = input.query?.trim() ?? "";
    const rows = this.db
      .prepare(
        `SELECT
           audit_id AS notificationId,
           created_at AS at,
           message_id AS messageId,
           sent_message_id AS sentMessageId,
           chat_id AS chatId,
           contact_id AS contactId,
           body_text AS bodyText,
           status,
           error_text AS errorText
         FROM whatsapp_outbound_audit
         WHERE created_at >= ?
           AND (status = 'notify' OR COALESCE(message_id, '') LIKE 'notify-%')
           AND (? = '' OR REPLACE(REPLACE(REPLACE(COALESCE(contact_id, ''), '@s.whatsapp.net', ''), '@lid', ''), '+', '') LIKE '%' || ? || '%')
           AND (? = '' OR chat_id = ?)
           AND (
             ? = ''
             OR body_text LIKE '%' || ? || '%'
             OR COALESCE(message_id, '') LIKE '%' || ? || '%'
             OR COALESCE(sent_message_id, '') LIKE '%' || ? || '%'
           )
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(sinceMs, contact, contact, chat, chat, query, query, query, query, limit) as unknown as Array<{
      notificationId: string;
      at: number;
      messageId: string | null;
      sentMessageId: string | null;
      chatId: string;
      contactId: string | null;
      bodyText: string;
      status: string;
      errorText: string | null;
    }>;
    return rows.map((row) => ({ ...row, channel: "whatsapp" }));
  }

  countMessages(): number {
    return this.counters("message").reduce((total, row) => total + Number(row.count), 0);
  }

  countOutboundAudits(status?: string): number {
    return this.counters("outbound")
      .filter((row) => !status || row.status === status)
      .reduce((total, row) => total + Number(row.count), 0);
  }

  close(): void {
    this.db.close();
  }
}

/** EPIC-20 A6: WhatsApp's receipt for a message we sent. */
export type WhatsAppOutboundDeliveryStatus = "delivered" | "read" | "failed";
const OUTBOUND_DELIVERY_RANK: Record<WhatsAppOutboundDeliveryStatus, number> = { failed: 1, delivered: 2, read: 3 };
export interface WhatsAppOutboundDeliveryReceipt {
  sentMessageId: string;
  status: "pending" | "sent" | "delivered" | "read" | "failed";
  /** Epoch ms of the latest state. */
  at: number;
}
