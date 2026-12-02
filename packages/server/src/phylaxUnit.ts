import type { HttpBindings } from "@hono/node-server";
import { eventLoopHealth } from "./eventLoopHealth.js";
import { serveStatic } from "@hono/node-server/serve-static";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ChassisStorage,
  createSqliteOAuthStore,
  createSqliteTenantStore,
  createUnit,
  hashToken,
  type ControlPlaneOptions,
  type TenantProvisioningStore,
  type UnitContext,
} from "@zenod/mcp-chassis";
import { VERSION } from "zenod/version";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { PHYLAX_AGENT } from "./agent.js";
import { readCustomerSession } from "./customerSession.js";
import {
  HostedChannelMutationAuditStore,
  mountPhylaxHostedChannelRoutes,
} from "./hostedChannels.js";
import { PhylaxAllowanceLedger } from "./phylaxAllowanceLedger.js";
import { PhylaxUsageMeter } from "./phylaxUsageMeter.js";
import {
  PhylaxSharedTranscriptionBudget,
  type PhylaxSharedTranscriptionRoute,
} from "./phylaxSharedTranscription.js";
import { PhylaxCompatibilityMigration } from "./phylaxCompatibilityMigration.js";
import {
  PHYLAX_MANAGEMENT_PROFILES,
  PHYLAX_MANAGEMENT_TOOL_NAMES,
  registerPhylaxManagementTools,
} from "./phylaxManagementMcp.js";
import {
  createPhylaxArtifactCapabilityUrl,
  PHYLAX_ARTIFACT_LINK_TTL_MS,
  phylaxArtifactCapabilitySecret,
  verifyPhylaxArtifactCapability,
} from "./phylaxArtifactCapability.js";
import { openRouterTranscriptionModels } from "./openrouterModels.js";
import { callPeerTool, discoverPeerTools } from "./peerClient.js";
import { probePhylaxTranscriptionProvider } from "./phylaxTranscriptionProbe.js";
import { RingCaptureTicketProducer } from "./ringCaptureTicketProducer.js";
import {
  DEFAULT_OPENROUTER_STT_MODEL,
  GROQ_STT_MODEL,
  isValidWhisperModel,
  OPENAI_STT_MODEL,
  prepareModel,
  transcribeAudio,
  WHISPER_MODELS,
  type TranscribeOptions,
} from "./transcribe.js";
import {
  PhylaxChannelError,
  PhylaxChannelsOrgan,
  phylaxWhatsAppPaths,
  registerPhylaxChannelTools,
  registerPhylaxNumberPairingTools,
  type PhylaxFixedProductAdapter,
  type PhylaxTenantDelivery,
  type PhylaxWhatsAppNumberView,
  type PhylaxDeliveryReceipt,
  type PhylaxNotifyImage,
  type PhylaxPortedChannel,
  type PhylaxTranscriptionFailure,
} from "./phylaxChannels.js";
import { WhatsAppSessionError } from "./whatsappSessions.js";
import { defaultSocketFactory } from "./whatsappGateway.js";
import Stripe from "stripe";
import {
  HostedLines,
  HostedLineTestPhones,
  hostedLinesEnabled,
  hostedLinesStripeKey,
  hostedLinesTestPhonesEnabled,
  mountHostedLineRoutes,
  registerHostedLineTools,
  type HostedLinesStripe,
} from "./phylaxHostedLines.js";
import {
  mountPhylaxAdminChannelRoutes,
  PhylaxPortedRuntime,
  TranscriptionFailureNotifier,
  transcriptionOwnerNotice,
} from "./phylaxPortedRuntime.js";
import {
  effectivePhylaxTurnBindings,
  defaultPhylaxTurnBindings,
  PhylaxTenantSettingsStore,
} from "./phylaxTenantSettings.js";
import {
  assertCustomerDownstreamMutationAllowed,
  bindPhylaxInstanceIdentity,
  resolvePhylaxInstanceConfig,
  type PhylaxInstanceConfig,
} from "./phylaxInstance.js";
import {
  createPhylaxCustomerLayer,
  projectPhylaxCustomerUsage,
} from "./phylaxCustomerLayer.js";
import type { CustomerLayerOptions } from "./customerLayer.js";
import { cleanupLegacyManagedAi } from "./legacyManagedAiCleanup.js";
import { mountStaticSurfaces } from "./staticSurfaces.js";
import { PhylaxWhatsAppWelcome } from "./phylaxWhatsAppWelcome.js";
import { notifyBatchOptionsFromEnv, PhylaxNotifyBatch } from "./phylaxNotifyBatch.js";

export const PHYLAX_ADMIN_GITHUB_LOGIN = "alfablok";
export const PHYLAX_DEFAULT_LOCAL_WHISPER_MODEL = "base";
/**
 * Notify-only credential profile: the holder can message the tenant's own
 * verified channels (`notify`) and read their health, nothing else. Used by
 * the agent_team console to send Jordi his alerts from the Zenod number.
 */
export const PHYLAX_NOTIFY_PROFILE = "phylax-notify-v1";
export const PHYLAX_NOTIFY_TOOL_NAMES = ["notify", "channel_status", "notify_receipt", "whatsapp_numbers"] as const;
export const PHYLAX_DEFAULT_RING_TICKET_URL = "https://ring.zenod.dev/mcp";
export const PHYLAX_DEFAULT_ASSISTANT_URL = "https://ring.zenod.dev/mcp";
export const ZENOD_WHATSAPP_VERIFICATION_REPLY =
  "Your WhatsApp number is verified. Return to Zenod to finish setup.";
export const ZENOD_TELEGRAM_VERIFICATION_REPLY =
  "Your Telegram identity is verified. Return to Zenod to finish setup.";
const PHYLAX_TRANSPORT_RESTART_AFTER_MS = 60_000;

type AppContext = Context<{ Bindings: HttpBindings }>;

function resolvedPhylaxGitSha(env: NodeJS.ProcessEnv): string {
  const configured = env.GIT_SHA?.trim();
  if (configured && configured !== "unknown") return configured;
  try {
    const baked = readFileSync("/app/.gitsha", "utf8").trim();
    if (baked) return baked;
  } catch {
    // Local/test execution has no baked source SHA.
  }
  return configured || "unknown";
}

export interface CreatePhylaxUnitOptions {
  dataDir?: string;
  /** Reuse one storage owner while preserving the existing Phylax volume layout. */
  storage?: ChassisStorage;
  webDist?: string;
  siteDist?: string;
  tenantStore?: TenantProvisioningStore;
  /** Internal owner authority for tenant/profile credential reconciliation. */
  controlPlane?: Omit<ControlPlaneOptions, "store">;
  customer?: CustomerLayerOptions;
  env?: NodeJS.ProcessEnv;
  /** Test/product extension seam; receives only the Phylax MCP context. */
  registerAdditionalTools?: (server: McpServer, context: UnitContext) => void;
  /**
   * Server-owned fixed-product data-plane adapter. PM intentionally has no
   * default: its island accepts no inbound route until an explicit adapter is
   * injected by the PM composition root.
   */
  fixedProductAdapter?: PhylaxFixedProductAdapter;
  instance?: PhylaxInstanceConfig;
  /** EPIC-13 S2: Stripe client for the hosted line checkout (tests inject a fake; else HOSTED_LINES_STRIPE_KEY). */
  hostedLinesStripe?: HostedLinesStripe;
}

/** Compose the shipped customer unit with the ported channels organ. */
export function createPhylaxUnit(options: CreatePhylaxUnitOptions = {}) {
  const env = options.env ?? process.env;
  const configuredInstance = options.instance;
  const instance = configuredInstance ?? resolvePhylaxInstanceConfig(env);
  if (options.fixedProductAdapter && options.fixedProductAdapter.mode !== instance.mode) {
    throw new Error(
      `Phylax fixed adapter ${options.fixedProductAdapter.adapterId} targets ${options.fixedProductAdapter.mode}; `
      + `refusing ${instance.mode} instance`,
    );
  }
  const dataDir = options.dataDir ?? options.storage?.dataDir ?? env.ZENOD_DATA_DIR ?? "./data";
  bindPhylaxInstanceIdentity(dataDir, instance);
  const configuredRestartAfter = Number(
    env.PHYLAX_TRANSPORT_RESTART_AFTER_MS ?? PHYLAX_TRANSPORT_RESTART_AFTER_MS,
  );
  const transportRestartAfterMs = Number.isFinite(configuredRestartAfter)
    ? Math.max(1_000, Math.min(configuredRestartAfter, 900_000))
    : PHYLAX_TRANSPORT_RESTART_AFTER_MS;
  const storage = options.storage ?? new ChassisStorage({
    dataDir,
    vaultEncryptionKey: env.CHASSIS_VAULT_MASTER_KEY,
  });
  const tenantStore = options.tenantStore ?? createSqliteTenantStore({
    dataDir: storage.dataDir,
    busyTimeoutMs: 30_000,
  });
  const tenantSettings = new PhylaxTenantSettingsStore(storage.dataDir, storage, {
    assistantUrl: env.PHYLAX_ASSISTANT_URL?.trim() || PHYLAX_DEFAULT_ASSISTANT_URL,
    ringTicketUrl: env.PHYLAX_RING_TICKET_URL?.trim() || PHYLAX_DEFAULT_RING_TICKET_URL,
  });
  const hostedChannelAudit = new HostedChannelMutationAuditStore(storage.dataDir);
  // E26-S26: the tester welcome Zenod arms with the one-time code, sent as the verification reply.
  const whatsappWelcome = new PhylaxWhatsAppWelcome(storage.dataDir);
  // EPIC-7 E7-S38: notifies marked `urgency: "batch"` wait here and go out as one message per window.
  const notifyBatch = new PhylaxNotifyBatch(storage.dataDir, notifyBatchOptionsFromEnv(env));
  const notifyBatchTimer = setInterval(() => {
    void notifyBatch
      .flushDue(async (tenantId, text) => {
        const receipts = await notifyTenantNow(runtime, tenantSettings, tenantId, text);
        const ok = receipts.some((receipt) => receipt.status !== "queued" && receipt.sentMessageId);
        console.log(JSON.stringify({ event: "notify_batch.sent", tenant_id: tenantId, ok, receipts: receipts.length }));
        return ok;
      })
      .catch((error: unknown) => {
        console.warn(JSON.stringify({ event: "notify_batch.failed", error: error instanceof Error ? error.message : String(error) }));
      });
  }, 5 * 60_000);
  notifyBatchTimer.unref?.();
  const allowanceLedger = new PhylaxAllowanceLedger(
    join(storage.dataDir, "phylax-allowance.sqlite"),
  );
  const usageMeter = new PhylaxUsageMeter(storage.dataDir, allowanceLedger, env);
  const sharedTranscription = new PhylaxSharedTranscriptionBudget(storage.dataDir, env);
  const compatibilityMigration = new PhylaxCompatibilityMigration(
    storage.dataDir,
    tenantSettings,
    instance,
  );
  compatibilityMigration.migrateExisting();
  const artifactCapabilitySecret = phylaxArtifactCapabilitySecret(env);
  const captureTickets = new RingCaptureTicketProducer(
    join(storage.dataDir, "ring-capture-ticket-outbox.sqlite"),
    async (ticket) => {
      const credentials = tenantSettings.ringTicketCredentials(ticket.tenantId);
      if (!credentials) return "pending";
      const result = await callPeerTool(
        {
          name: `phylax-ring-${ticket.tenantId}`,
          url: credentials.url,
          token: credentials.token,
          wallet: false,
        },
        "record_capture_ticket",
        {
          surface: ticket.surface,
          conversationKey: ticket.conversationKey,
          providerMessageId: ticket.providerMessageId,
          jobId: ticket.jobId,
          memoryAuthorityId: ticket.memoryAuthorityId,
          captureTool: ticket.captureTool,
        },
      );
      const structured = result.structuredContent;
      if (!structured || typeof structured !== "object" || Array.isArray(structured)) return "pending";
      const status = (structured as Record<string, unknown>).status;
      return status === "recorded" || status === "duplicate" ? status : "pending";
    },
  );
  let runtimeRef: PhylaxPortedRuntime | null = null;
  const transcriptionFailureNotifier = new TranscriptionFailureNotifier((event) => {
    const tenant = tenantSettings.get(event.tenantId);
    const notice = transcriptionOwnerNotice(event);
    const failures: Array<Promise<unknown>> = [];
    if (tenant.notificationPrefs.whatsapp && tenant.verified && tenant.phoneNumber) {
      failures.push(runtimeRef?.whatsapp.sendText(tenant.phoneNumber, notice, undefined, event.tenantId) ?? Promise.resolve());
    }
    if (tenant.notificationPrefs.telegram && tenant.telegramBinding) {
      failures.push(runtimeRef?.telegram.sendText(tenant.telegramBinding, notice, event.tenantId) ?? Promise.resolve());
    }
    return Promise.allSettled(failures).then(() => undefined);
  });
  const organ = createTenantOrgan(
    storage.dataDir,
    tenantSettings,
    env,
    artifactCapabilitySecret,
    instance,
    usageMeter,
    compatibilityMigration,
    options.fixedProductAdapter,
    (observation) => transcriptionFailureNotifier.observe(observation),
    sharedTranscription,
  );
  // EPIC-13 S2: hosted WhatsApp lines for agent builders, only on a standalone instance that switches them on.
  if (hostedLinesEnabled(env) && instance.mode !== "standalone") {
    throw new Error("PHYLAX_HOSTED_LINES needs a standalone Phylax instance; never Zenod's own line");
  }
  let hostedLines: HostedLines | null = null;
  const hostedLineTestPhones = hostedLinesTestPhonesEnabled(env) ? new HostedLineTestPhones() : null;
  const runtime = new PhylaxPortedRuntime(storage.dataDir, organ, env, {
    ...(hostedLineTestPhones
      ? { whatsappSessionSocketFactory: hostedLineTestPhones.factory(defaultSocketFactory, (tenantId) => hostedLines?.isTestTenant(tenantId) ?? false) }
      : {}),
    ...(hostedLinesEnabled(env)
      ? { hostedLineInbound: (event, helpers) => hostedLines ? hostedLines.handleInbound(event, helpers) : Promise.resolve(false) }
      : {}),
    verifyInbound({ channel, sender, username, text }) {
      const verified =
        channel === "whatsapp"
          ? tenantSettings.verifyInboundReceipt(sender, text)
          : tenantSettings.verifyTelegramInbound(sender, text, username);
      if (!verified && channel === "whatsapp") {
        // E26-S3: a code that linked nobody leaves one line (no number, code or account), so "never sent" and "sent
        // from another phone, or late" can be told apart; the sender form shows a @lid sender with no phone number.
        const why = tenantSettings.explainUnmatchedCode(sender, text);
        if (why) {
          const form = /@lid$/i.test(sender) ? "lid" : /@s\.whatsapp\.net$/i.test(sender) ? "phone" : "other";
          console.log(`[whatsapp][link] code message not matched: shape=${why.shape} reason=${why.reason} sender=${form}`);
        }
      }
      if (verified && !verified.replayed) {
        hostedChannelAudit.recordVerification(
          channel,
          verified.settings.tenantId,
          sender,
          tenantSettings.bindingRevision(verified.settings.tenantId, channel),
        );
      }
      if (verified && !verified.replayed && channel === "whatsapp") {
        const welcome = whatsappWelcome.take(verified.settings.tenantId);
        if (welcome) return welcome;
      }
      return verified
        ? channel === "whatsapp"
          ? ZENOD_WHATSAPP_VERIFICATION_REPLY
          : ZENOD_TELEGRAM_VERIFICATION_REPLY
        : null;
    },
    beginVoiceTranscriptionUsage(input) {
      const transcription = tenantSettings.transcriptionConfig(input.tenantId);
      return usageMeter.beginTranscription({
        ...input,
        provider: transcription.provider,
        model: transcription.model,
      });
    },
    completeVoiceTranscriptionUsage(claim, succeeded) {
      usageMeter.completeTranscription(claim, succeeded);
    },
    maintainVoiceTranscriptionUsage(claim) {
      return usageMeter.maintainTranscriptionLease(claim);
    },
    beginDeliveryUsage(input) {
      return usageMeter.beginDelivery(input);
    },
    completeDeliveryUsage(claim, providerReceiptId) {
      usageMeter.completeDelivery(claim, providerReceiptId);
    },
    abandonDeliveryUsage(claim) {
      usageMeter.abandonDelivery(claim);
    },
    recoverDeliveryReceipt(input) {
      return usageMeter.recoverDeliveryReceipt(input);
    },
  });
  runtimeRef = runtime;
  if (hostedLinesEnabled(env)) {
    const stripeKey = hostedLinesStripeKey(env);
    hostedLines = new HostedLines({
      dataDir: storage.dataDir,
      env,
      tenantStore,
      settings: tenantSettings,
      runtime: () => ({
        sessions: runtime.whatsapp.sessions,
        async sendFromLine(tenantId, sessionId, recipient, text) {
          return (await runtime.whatsapp.sendText(recipient, text, undefined, tenantId, undefined, sessionId)).sentMessageId;
        },
      }),
      stripe: options.hostedLinesStripe
        ?? (stripeKey ? new Stripe(stripeKey, { appInfo: { name: "zenod-hosted-line" } }) as unknown as HostedLinesStripe : null),
      testPhones: hostedLineTestPhones,
      grantAllowance(input) {
        allowanceLedger.grantAllowance({
          ...input,
          source: "hosted-line:stripe-test",
          tariffVersion: usageMeter.tariff.version,
          auditReason: "EPIC-13 S2: one paid month of a hosted WhatsApp line (Stripe test mode)",
        });
      },
    });
    console.log(`[hosted-lines] on: stripe ${stripeKey || options.hostedLinesStripe ? "test" : "not set"}, test phones ${hostedLineTestPhones ? "on" : "off"}`);
  }
  usageMeter.setWorkReadyCallback(() => runtime.wakeAllowanceWork());
  const bootLocalModel = env.PHYLAX_LOCAL_WHISPER_MODEL?.trim();
  if (env.PHYLAX_PREWARM_LOCAL_MODEL !== "0") {
    void prepareModel(
      bootLocalModel && isValidWhisperModel(bootLocalModel)
        ? bootLocalModel
        : PHYLAX_DEFAULT_LOCAL_WHISPER_MODEL,
    );
  }

  const base = createUnit({
    name: "phylax",
    version: VERSION,
    conduct: {
      toolKinds: {
        read: [
          "channel_status",
          "notify_receipt",
          "whatsapp_numbers",
          "get_recent_conversation_transcript",
          // EPIC-13 S2: a hosted line's agent reads its owner's replies.
          "line_replies",
          "wait_for_reply",
          "phylax_management_v1_capabilities",
          "phylax_management_v1_channel_status",
          "phylax_management_v1_credit_query",
        ],
      },
    },
    toolProfiles: {
      [PHYLAX_MANAGEMENT_PROFILES[instance.commercialOwner]]:
        PHYLAX_MANAGEMENT_TOOL_NAMES,
      [PHYLAX_NOTIFY_PROFILE]: PHYLAX_NOTIFY_TOOL_NAMES,
    },
    tenantAuth: { store: tenantStore },
    controlPlane: {
      ...options.controlPlane,
      store: tenantStore,
      env,
    },
    oauth: {
      server: true,
      store: createSqliteOAuthStore({ dataDir: storage.dataDir }),
    },
    singleTenant: {
      store: tenantStore,
      tokenEnvVar: "PHYLAX_API_TOKEN",
      env,
      tenant: {
        id: env.PHYLAX_TENANT_ID?.trim() || "self-host",
        name: env.PHYLAX_TENANT_NAME?.trim() || "Self-hosted Phylax",
        plan: "self-hosted",
      },
    },
    storage,
    metering: { dataDir: storage.dataDir },
    ui: {
      displayName: PHYLAX_AGENT.displayName,
      tagline: PHYLAX_AGENT.tagline,
      panels: ["mcp", "transcription", "connections"],
    },
    tools(server, context) {
      registerPhylaxManagementTools(server, context, {
        settings: tenantSettings,
        runtime,
        audit: hostedChannelAudit,
        ledger: allowanceLedger,
        usageMeter,
        challengeSecret: artifactCapabilitySecret,
        welcome: whatsappWelcome,
      });
      registerTenantChannelTools(server, context, runtime, tenantSettings, notifyBatch, hostedLines);
      if (hostedLines && context.tenant?.id) registerHostedLineTools(server, hostedLines, context.tenant.id);
      options.registerAdditionalTools?.(server, context);
    },
  });
  const customer = instance.mode === "standalone"
    ? createPhylaxCustomerLayer(
      { dataDir: storage.dataDir },
      {
        ...options.customer,
        env,
        tenantStore,
        projectUsage: (account) => account.tenant_id
          ? projectPhylaxCustomerUsage(allowanceLedger.customerProjection(account.tenant_id))
          : { percentageUsed: null, state: "unavailable", resetsAt: null },
      },
    )
    : null;
  if (!customer) {
    // Zenod-mode Phylax has no customer layer; still remove the dead managed-AI files (D30). Files only.
    try {
      cleanupLegacyManagedAi({
        dataDir: storage.dataDir,
        accountsPath: join(storage.dataDir, "customer-accounts-phylax.json"),
      });
    } catch (error) {
      console.error("[legacy-managed-ai-cleanup] failed:", (error as Error).message);
    }
  }
  void runtime.start().catch((error) => console.error("phylax channels failed to start:", error));

  const app = new Hono<{ Bindings: HttpBindings }>();
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header(
      "Referrer-Policy",
      c.req.path === "/api/vault/drive/oauth/callback" ? "no-referrer" : "same-origin",
    );
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(self)");
    const contentSecurityPolicy =
      "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https://github.com https://avatars.githubusercontent.com; connect-src 'self'; form-action 'self' https://checkout.stripe.com";
    c.header(
      "Content-Security-Policy",
      env.NODE_ENV === "production" ? `${contentSecurityPolicy}; upgrade-insecure-requests` : contentSecurityPolicy,
    );
    if (
      (c.req.path.startsWith("/api/") || c.req.path.startsWith("/auth/") || c.req.path.startsWith("/checkout/"))
      && !c.res.headers.has("cache-control")
    ) {
      c.header("Cache-Control", "no-store");
    }
    if (env.NODE_ENV === "production") {
      c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
  });
  if (hostedLines) mountHostedLineRoutes(app, hostedLines, env);
  app.get("/api/health", (c) => {
    const now = Date.now();
    const whatsapp = runtime.whatsapp.status();
    const worker = runtime.workerHealth();
    const receivePathObservableDegradation =
      whatsapp.receivePath.status !== "ready" && whatsapp.receivePath.status !== "disabled";
    const outageForMs = whatsapp.receivePath.outageSince === null
      ? 0
      : Math.max(0, now - whatsapp.receivePath.outageSince);
    const transportRestartRequired =
      whatsapp.receivePath.restartable && outageForMs >= transportRestartAfterMs;
    const workerRestartRequired = worker.status === "degraded";
    const restartRequired = transportRestartRequired || workerRestartRequired;
    const degraded = receivePathObservableDegradation || workerRestartRequired;
    return c.json({
      status: restartRequired ? "unhealthy" : degraded ? "degraded" : "ok",
      name: PHYLAX_AGENT.name,
      version: VERSION,
      sha: resolvedPhylaxGitSha(env),
      instance: {
        id: instance.instanceId,
        mode: instance.mode,
        downstreamAdapter: instance.downstreamAdapter,
        customerConfigurableDownstream: instance.customerConfigurableDownstream,
        commercialOwner: instance.commercialOwner,
        serviceNumberId: instance.serviceNumberId,
        adminOrigin: instance.adminOrigin,
        runtime: "phylax",
      },
      worker,
      // ZAL-A10: kept voice notes and their automatic save retries (counts only).
      captureRetries: runtime.whatsappStore.voiceCaptureRetryCounts(),
      // EPIC-24 M38: voice jobs from the database (state, last failure reason, tries), readable after a deploy.
      voiceJobs: runtime.whatsappStore.voiceJobHealth(now),
      // EPIC-20 A12: voice notes that reached the gateway in the last 24 h and are not filed 45 min later (counts and
      // times only): how many, the oldest, and how many senders were told.
      voiceUnfiled: (() => {
        const notes = runtime.whatsappStore.unfiledVoiceNotes(now);
        return {
          count: notes.length,
          told: notes.filter((note) => note.alerted).length,
          oldestReceivedAt: notes.length ? notes[0]!.receivedAt : null,
        };
      })(),
      eventLoop: eventLoopHealth(),
      restart: {
        required: restartRequired,
        reason: workerRestartRequired
          ? "event-loop-heartbeat-stale"
          : transportRestartRequired
            ? "transport-outage-sustained"
            : null,
        transportRestartAfterMs,
        outageForMs,
      },
      channels: {
        whatsapp: {
          providerMode: whatsapp.providerMode,
          state: whatsapp.state,
          receivePath: whatsapp.receivePath,
          scope: "transport-lifecycle-only",
        },
      },
    }, restartRequired ? 503 : 200);
  });
  mountPhylaxHostedChannelRoutes(app, {
    env,
    settings: tenantSettings,
    runtime,
    audit: hostedChannelAudit,
  });
  if (customer) {
  app.get("/api/phylax/settings", (c) => {
    const tenantId = activeTenantId(c, customer, env);
    if (!tenantId) return c.json({ error: "unauthorized" }, 401);
    c.header("cache-control", "private, no-store");
    const account = customer.accounts.list().find((candidate) => candidate.tenant_id === tenantId);
    const token = account ? customer.tokenVault.get(account.account_id) : null;
    return c.json({
      settings: tenantSettings.view(tenantId),
      // Durable last transcription failure so settings/status can show e.g.
      // "OpenRouter credit exhausted — add credits" without reading logs.
      transcriptionFailure: runtime.whatsappStore.latestVoiceFailure(tenantId),
      phylaxNumber: runtime.whatsapp.sharedNumber() ?? runtime.whatsapp.status().linkedNumber,
      mcp: token
        ? {
            url: `${(env.CUSTOMER_APP_URL || "https://phylax.zenod.dev").replace(/\/$/, "")}/mcp/${token}`,
            token,
          }
        : null,
    });
  });
  app.get("/api/phylax/transcription/options", async (c) => {
    const tenantId = activeTenantId(c, customer, env);
    if (!tenantId) return c.json({ error: "unauthorized" }, 401);
    c.header("cache-control", "private, no-store");
    const catalog = await openRouterTranscriptionModels(
      Number.POSITIVE_INFINITY,
      { forceRefresh: c.req.query("refresh") === "1" },
    );
    return c.json({
      defaults: {
        local: PHYLAX_DEFAULT_LOCAL_WHISPER_MODEL,
        groq: GROQ_STT_MODEL,
        openai: OPENAI_STT_MODEL,
        openrouter: DEFAULT_OPENROUTER_STT_MODEL,
      },
      localModels: WHISPER_MODELS,
      openrouterModels: catalog.models,
      openrouterCatalog: {
        cached: catalog.cached,
        fallback: catalog.fallback,
      },
    });
  });
  app.post("/api/phylax/downstream/tools", async (c) => {
    const tenantId = activeTenantId(c, customer, env);
    if (!tenantId) return c.json({ error: "unauthorized" }, 401);
    c.header("cache-control", "private, no-store");
    const credentials = tenantSettings.downstreamCredentials(tenantId);
    if (!credentials) {
      return c.json({
        error: "Save this tenant's memory-scoped MCP URL and token before discovering tools.",
      }, 409);
    }
    const discovery = await discoverPeerTools({
      name: "phylax-memory-downstream",
      url: credentials.url,
      token: credentials.token,
    });
    if (discovery.tools !== "ready") {
      return c.json({
        error: discovery.transport === "connected"
          ? "Authenticated downstream tools/list failed. Check the memory-scoped token and tool schemas."
          : "Could not connect to the tenant's downstream MCP. Check its URL, memory-scoped token, and availability.",
      }, 502);
    }
    return c.json({
      tools: discovery.specs.map((tool) => ({
        name: tool.mcp,
        description: tool.description,
        inputSchema: tool.inputSchema ?? { type: "object" },
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      })),
    });
  });
  app.put("/api/phylax/settings", async (c) => {
    const tenantId = activeTenantId(c, customer, env);
    if (!tenantId) return c.json({ error: "unauthorized" }, 401);
    try {
      const body = parsePhylaxSettingsUpdate(await c.req.json<unknown>());
      assertCustomerDownstreamMutationAllowed(instance, body as Record<string, unknown>);
      const normalized = normalizePhylaxTranscriptionUpdate(tenantSettings, tenantId, body);
      const settings = tenantSettings.update(tenantId, normalized);
      runtime.retryPendingVoiceCaptures(tenantId);
      return c.json({ settings });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "invalid settings" }, 400);
    }
  });
  app.post("/api/phylax/transcription/check", async (c) => {
    const tenantId = activeTenantId(c, customer, env);
    if (!tenantId) return c.json({ error: "unauthorized" }, 401);
    try {
      const body = parsePhylaxTranscriptionCheck(await c.req.json<unknown>());
      const current = tenantSettings.transcriptionConfig(tenantId);
      const provider = body.provider ?? current.provider;
      const configured = tenantSettings.transcriptionConfig(tenantId, provider);
      const model = body.model?.trim()
        || (provider === current.provider ? current.model : null)
        || defaultPhylaxTranscriptionModel(provider);
      const key = body.key === undefined || body.key === null ? configured.key : body.key.trim() || null;
      const configurationError = phylaxTranscriptionConfigurationError({ provider, model, key });
      if (configurationError) return c.json({ ok: false, provider, model, message: configurationError });
      const openRouterCatalog = provider === "openrouter"
        ? await openRouterTranscriptionModels()
        : undefined;
      return c.json(await probePhylaxTranscriptionProvider({
        provider,
        model,
        key,
        env,
        openRouterCatalog,
      }));
    } catch (error) {
      return c.json(
        { ok: false, message: error instanceof Error ? error.message : "could not check transcription provider" },
        400,
      );
    }
  });
  app.delete("/api/phylax/transcription/key", async (c) => {
    const tenantId = activeTenantId(c, customer, env);
    if (!tenantId) return c.json({ error: "unauthorized" }, 401);
    try {
      const body = parsePhylaxTranscriptionKeyRemoval(await c.req.json<unknown>());
      return c.json({
        settings: tenantSettings.clearTranscriptionKey(tenantId, body.provider),
      });
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : "could not remove provider key" },
        400,
      );
    }
  });
  app.post("/api/phylax/phone-registration", async (c) => {
    const tenantId = activeTenantId(c, customer, env);
    if (!tenantId) return c.json({ error: "unauthorized" }, 401);
    const body = await c.req
      .json<{ phoneNumber?: string; numberId?: string }>()
      .catch((): { phoneNumber?: string; numberId?: string } => ({}));
    try {
      const registration = tenantSettings.registerPhone(tenantId, body.phoneNumber ?? "", body.numberId);
      return c.json({
        ...registration,
        phylaxNumber: runtime.whatsapp.sharedNumber() ?? runtime.whatsapp.status().linkedNumber,
        instruction: `WhatsApp ${registration.keyword} to ${runtime.whatsapp.sharedNumber() ?? "the Phylax number"}`,
      });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "invalid phone number" }, 400);
    }
  });
  }
  app.get("/artifacts/:tenantId/:file", async (c) => {
    const tenantId = c.req.param("tenantId");
    const file = c.req.param("file");
    if (
      !file
      || basename(file) !== file
      || file === "."
      || file === ".."
      || !verifyPhylaxArtifactCapability({
        secret: artifactCapabilitySecret,
        tenantId,
        file,
        expires: c.req.query("expires"),
        signature: c.req.query("signature"),
      })
    ) {
      return c.json({ error: "not found" }, 404);
    }
    const path = join(phylaxWhatsAppPaths(storage.dataDir).artifacts, tenantId, file);
    try {
      const bytes = await readFile(path);
      const extension = file.split(".").pop()?.toLowerCase();
      const contentType = extension === "ogg" ? "audio/ogg"
        : extension === "mp3" ? "audio/mpeg"
        : extension === "wav" ? "audio/wav"
        : extension === "png" ? "image/png"
        : extension === "jpg" || extension === "jpeg" ? "image/jpeg"
        : extension === "webp" ? "image/webp"
        : extension === "gif" ? "image/gif"
        : "application/octet-stream";
      return c.body(bytes, 200, { "content-type": contentType, "cache-control": "private, no-store" });
    } catch {
      return c.json({ error: "not found" }, 404);
    }
  });

  const adminOnly: MiddlewareHandler<{ Bindings: HttpBindings }> = async (c, next) => {
    const session = readCustomerSession(c, env);
    if (!session || session.login.toLowerCase() !== PHYLAX_ADMIN_GITHUB_LOGIN.toLowerCase()) {
      return c.req.path.startsWith("/api/")
        ? c.json({ error: "not found" }, 404)
        : c.text("Not Found", 404);
    }
    await next();
  };
  app.use("/admin", adminOnly);
  app.use("/admin/*", adminOnly);
  app.use("/api/whatsapp/*", adminOnly);
  app.use("/api/telegram/*", adminOnly);
  app.use("/api/phylax/admin/*", adminOnly);
  app.get("/api/phylax/admin/metering", (c) => {
    c.header("cache-control", "private, no-store");
    return c.json({
      tenants: allowanceLedger.tenantIds().map((tenantId) =>
        allowanceLedger.operatorProjection(tenantId)
      ),
    });
  });
  app.get("/api/phylax/admin/compatibility", (c) => {
    c.header("cache-control", "private, no-store");
    return c.json({ migrations: compatibilityMigration.migrateExisting() });
  });
  mountPhylaxAdminChannelRoutes(app, runtime);
  if (options.webDist) {
    if (!customer) {
      // Fixed product instances expose only the owner operator shell. Vite emits
      // absolute /assets URLs, so protect those files with the same owner gate
      // instead of mounting the standalone customer's public static surface.
      app.use("/assets/*", adminOnly);
      app.use("/assets/*", serveStatic({
        root: options.webDist,
        onFound: (_path, c) => c.header("Cache-Control", "no-cache, no-store, must-revalidate"),
      }));
    }
    app.get("/admin", serveStatic({
      root: options.webDist,
      path: "index.html",
      onFound: (_path, c) => c.header("Cache-Control", "no-cache, no-store, must-revalidate"),
    }));
  }

  if (customer) {
    app.route("/", customer.app);
    // Product APIs are always resolved before SPA fallbacks. This makes the
    // absence of Zenod memory/Drive/application routes an observable 404.
    app.all("/api/*", (c) => forwardPhylaxUnitRequest(c, base, customer, tenantStore, env));
    mountStaticSurfaces(app, {
      webDist: options.webDist,
      siteDist: options.siteDist,
      publicSiteHost: "phylax.zenod.dev",
    });
    app.all("*", (c) => forwardPhylaxUnitRequest(c, base, customer, tenantStore, env));
  } else {
    app.route("/", base.app);
  }

  return {
    ...base,
    app,
    storage,
    tenantStore,
    customerAccounts: customer?.accounts ?? null,
    customerTokenVault: customer?.tokenVault ?? null,
    phylaxRuntime: runtime,
    phylaxTenantSettings: tenantSettings,
    phylaxInstance: instance,
    hostedChannelAudit,
    phylaxAllowanceLedger: allowanceLedger,
    phylaxUsageMeter: usageMeter,
    phylaxCompatibilityMigration: compatibilityMigration,
    ringCaptureTickets: captureTickets,
    phylaxNotifyBatch: notifyBatch,
    async close() {
      clearInterval(notifyBatchTimer);
      const failures: unknown[] = [];
      for (const result of await Promise.allSettled([
        runtime.close(),
        captureTickets.close(),
        Promise.resolve().then(() => customer?.close()),
      ])) {
        if (result.status === "rejected") failures.push(result.reason);
      }
      for (const close of [
        () => hostedChannelAudit.close(),
        () => compatibilityMigration.close(),
        () => usageMeter.close(),
        () => allowanceLedger.close(),
      ]) {
        try {
          close();
        } catch (error) {
          failures.push(error);
        }
      }
      if ("close" in tenantStore && typeof tenantStore.close === "function") {
        try {
          tenantStore.close();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length > 0) throw new AggregateError(failures, "Phylax unit shutdown failed");
    },
  };
}

type PhylaxSettingsUpdate = Parameters<PhylaxTenantSettingsStore["update"]>[1];

function optionalString(
  record: Record<string, unknown>,
  key: string,
  maxLength: number,
): string | null | undefined {
  const value = record[key];
  if (value === undefined || value === null) return value;
  if (typeof value !== "string" || value.length > maxLength) throw new Error(`${key} must be a string`);
  return value;
}

function optionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
  return value;
}

export function parsePhylaxSettingsUpdate(value: unknown): PhylaxSettingsUpdate {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("settings body must be an object");
  const record = value as Record<string, unknown>;
  const allowed = new Set([
    "downstreamUrl",
    "downstreamToken",
    "assistantUrl",
    "assistantToken",
    "ringTicketUrl",
    "ringTicketToken",
    "transcriptionEnabled",
    "transcriptionProvider",
    "transcriptionModel",
    "transcriptionKey",
    "voiceDefault",
    "turnBindings",
    "telegramBinding",
    "telegramLegacyBinding",
    "notificationPrefs",
  ]);
  const unknown = Object.keys(record).find((key) => !allowed.has(key));
  if (unknown) throw new Error(`unsupported setting: ${unknown}`);
  const provider = record.transcriptionProvider;
  if (
    provider !== undefined &&
    (typeof provider !== "string" || !["local", "groq", "openai", "openrouter"].includes(provider))
  ) throw new Error("invalid transcription provider");
  const voiceDefault = record.voiceDefault;
  if (
    voiceDefault !== undefined
    && (typeof voiceDefault !== "string" || !["capture", "assistant"].includes(voiceDefault))
  ) throw new Error("invalid voiceDefault");
  if (
    record.turnBindings !== undefined
    && (!record.turnBindings || typeof record.turnBindings !== "object" || Array.isArray(record.turnBindings))
  ) throw new Error("turnBindings must be an object");
  let notificationPrefs: { whatsapp?: boolean; telegram?: boolean } | undefined;
  if (record.notificationPrefs !== undefined) {
    if (!record.notificationPrefs || typeof record.notificationPrefs !== "object" || Array.isArray(record.notificationPrefs)) {
      throw new Error("notificationPrefs must be an object");
    }
    const prefs = record.notificationPrefs as Record<string, unknown>;
    const unknownPref = Object.keys(prefs).find((key) => key !== "whatsapp" && key !== "telegram");
    if (unknownPref) throw new Error(`unsupported notification preference: ${unknownPref}`);
    notificationPrefs = {
      ...(prefs.whatsapp !== undefined ? { whatsapp: optionalBoolean(prefs, "whatsapp") } : {}),
      ...(prefs.telegram !== undefined ? { telegram: optionalBoolean(prefs, "telegram") } : {}),
    };
  }
  return {
    ...(record.downstreamUrl !== undefined ? { downstreamUrl: optionalString(record, "downstreamUrl", 4_096) } : {}),
    ...(record.downstreamToken !== undefined ? { downstreamToken: optionalString(record, "downstreamToken", 8_192) } : {}),
    ...(record.assistantUrl !== undefined ? { assistantUrl: optionalString(record, "assistantUrl", 4_096) } : {}),
    ...(record.assistantToken !== undefined ? { assistantToken: optionalString(record, "assistantToken", 8_192) } : {}),
    ...(record.ringTicketUrl !== undefined ? { ringTicketUrl: optionalString(record, "ringTicketUrl", 4_096) } : {}),
    ...(record.ringTicketToken !== undefined ? { ringTicketToken: optionalString(record, "ringTicketToken", 8_192) } : {}),
    ...(record.transcriptionEnabled !== undefined
      ? { transcriptionEnabled: optionalBoolean(record, "transcriptionEnabled") }
      : {}),
    ...(provider !== undefined ? { transcriptionProvider: provider as PhylaxSettingsUpdate["transcriptionProvider"] } : {}),
    ...(record.transcriptionModel !== undefined
      ? { transcriptionModel: optionalString(record, "transcriptionModel", 256) }
      : {}),
    ...(record.transcriptionKey !== undefined
      ? { transcriptionKey: optionalString(record, "transcriptionKey", 8_192) }
      : {}),
    ...(voiceDefault !== undefined
      ? { voiceDefault: voiceDefault as PhylaxSettingsUpdate["voiceDefault"] }
      : {}),
    ...(record.turnBindings !== undefined
      ? { turnBindings: record.turnBindings as PhylaxSettingsUpdate["turnBindings"] }
      : {}),
    ...(record.telegramBinding !== undefined ? { telegramBinding: optionalString(record, "telegramBinding", 256) } : {}),
    ...(record.telegramLegacyBinding !== undefined
      ? { telegramLegacyBinding: optionalString(record, "telegramLegacyBinding", 256) }
      : {}),
    ...(notificationPrefs ? { notificationPrefs } : {}),
  };
}

export function parsePhylaxTranscriptionCheck(value: unknown): {
  provider?: "local" | "groq" | "openai" | "openrouter";
  model?: string | null;
  key?: string | null;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("check body must be an object");
  const record = value as Record<string, unknown>;
  const unknown = Object.keys(record).find((key) => !["provider", "model", "key"].includes(key));
  if (unknown) throw new Error(`unsupported check field: ${unknown}`);
  const provider = record.provider;
  if (
    provider !== undefined &&
    (typeof provider !== "string" || !["local", "groq", "openai", "openrouter"].includes(provider))
  ) throw new Error("invalid transcription provider");
  return {
    ...(provider !== undefined ? { provider: provider as "local" | "groq" | "openai" | "openrouter" } : {}),
    ...(record.model !== undefined ? { model: optionalString(record, "model", 256) } : {}),
    ...(record.key !== undefined ? { key: optionalString(record, "key", 8_192) } : {}),
  };
}

export function parsePhylaxTranscriptionKeyRemoval(value: unknown): {
  provider: "groq" | "openai" | "openrouter";
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("key removal body must be an object");
  }
  const record = value as Record<string, unknown>;
  const unknown = Object.keys(record).find((key) => key !== "provider");
  if (unknown) throw new Error(`unsupported key removal field: ${unknown}`);
  if (!["groq", "openai", "openrouter"].includes(String(record.provider))) {
    throw new Error("invalid transcription provider");
  }
  return {
    provider: record.provider as "groq" | "openai" | "openrouter",
  };
}

export function defaultPhylaxTranscriptionModel(
  provider: "local" | "groq" | "openai" | "openrouter",
): string | null {
  if (provider === "local") return PHYLAX_DEFAULT_LOCAL_WHISPER_MODEL;
  if (provider === "groq") return GROQ_STT_MODEL;
  if (provider === "openai") return OPENAI_STT_MODEL;
  return DEFAULT_OPENROUTER_STT_MODEL;
}

export function normalizePhylaxTranscriptionUpdate(
  settings: PhylaxTenantSettingsStore,
  tenantId: string,
  input: PhylaxSettingsUpdate,
): PhylaxSettingsUpdate {
  const current = settings.transcriptionConfig(tenantId);
  const provider = input.transcriptionProvider ?? current.provider;
  const providerConfig = settings.transcriptionConfig(tenantId, provider);
  const providerChanged = provider !== current.provider;
  const model = input.transcriptionModel !== undefined
    ? input.transcriptionModel?.trim() || defaultPhylaxTranscriptionModel(provider)
    : providerChanged
      ? defaultPhylaxTranscriptionModel(provider)
      : current.model ?? defaultPhylaxTranscriptionModel(provider);
  const canonicalModel =
    provider === "groq" || provider === "openai"
      ? defaultPhylaxTranscriptionModel(provider)
      : model;
  const key = input.transcriptionKey !== undefined && input.transcriptionKey !== null
    ? input.transcriptionKey.trim() || null
    : providerConfig.key;
  const enabled = input.transcriptionEnabled ?? current.enabled;
  if (enabled) {
    const configurationError = phylaxTranscriptionConfigurationError({
      provider,
      model: canonicalModel,
      key,
    });
    if (configurationError) throw new Error(configurationError);
  }
  return {
    ...input,
    ...(providerChanged ||
    input.transcriptionModel !== undefined ||
    provider === "groq" ||
    provider === "openai"
      ? { transcriptionModel: canonicalModel }
      : {}),
  };
}

function createTenantOrgan(
  dataDir: string,
  tenantSettings: PhylaxTenantSettingsStore,
  env: NodeJS.ProcessEnv,
  artifactCapabilitySecret: string,
  instance: PhylaxInstanceConfig,
  usageMeter: PhylaxUsageMeter,
  compatibilityMigration: PhylaxCompatibilityMigration,
  fixedProductAdapter?: PhylaxFixedProductAdapter,
  onTranscriptionFailure?: (observation: {
    tenantId: string;
    failure: PhylaxTranscriptionFailure;
  }) => void,
  sharedTranscription?: PhylaxSharedTranscriptionBudget,
): PhylaxChannelsOrgan {
  const configuredDeadline = Number(env.PHYLAX_TRANSCRIPTION_DEADLINE_MS ?? 60_000);
  const configuredVoiceJobDeadline = Number(
    env.PHYLAX_VOICE_JOB_DEADLINE_MS
      ?? 2 * 60 * 60_000,
  );
  return new PhylaxChannelsOrgan({
    dataDir,
    transcriptionDeadlineMs: configuredDeadline,
    voiceJobDeadlineMs: configuredVoiceJobDeadline,
    routes: {
      resolve: (channel, sender) => {
        const route = resolvePhylaxRuntimeRoute(
          instance,
          tenantSettings,
          channel,
          sender,
          fixedProductAdapter,
        );
        if (route) compatibilityMigration.migrateTenant(route.tenantId);
        return route;
      },
      reportDownstreamCredentialStatus: (tenantId, credentialRevision, status) =>
        tenantSettings.reportDownstreamCredentialStatus(tenantId, credentialRevision, status),
    },
    recordInboundUsage(input) {
      usageMeter.recordInboundMessage(input);
    },
    beginTranscriptionUsage(input) {
      const transcription = tenantSettings.transcriptionConfig(input.tenantId);
      return usageMeter.beginTranscription({
        ...input,
        provider: transcription.provider,
        model: transcription.model,
      });
    },
    completeTranscriptionUsage(claim, succeeded) {
      usageMeter.completeTranscription(claim, succeeded);
    },
    maintainTranscriptionUsage(claim) {
      return usageMeter.maintainTranscriptionLease(claim);
    },
    ...(fixedProductAdapter ? { fixedProductAdapter } : {}),
    async callDownstream(call) {
      const result = await callPeerTool(
        {
          name: `phylax-memory-${call.route.tenantId}`,
          url: call.route.downstreamUrl,
          token: call.route.downstreamToken,
          wallet: false,
        },
        call.tool,
        call.arguments,
      );
      return result;
    },
    transcriber: {
      async transcribe(input) {
        const transcription = tenantSettings.transcriptionConfig(input.tenantId);
        if (!transcription.enabled) {
          const disabled: PhylaxTranscriptionFailure = {
            code: "disabled",
            reason: "disabled",
            message: "tenant transcription is disabled",
          };
          onTranscriptionFailure?.({ tenantId: input.tenantId, failure: disabled });
          return { transcription_failed: disabled };
        }
        const configurationError = phylaxTranscriptionConfigurationError(transcription);
        if (configurationError) {
          const unconfigured: PhylaxTranscriptionFailure = {
            code: "not_configured",
            reason: "not_configured",
            message: configurationError,
            ...(transcription.provider ? { provider: transcription.provider } : {}),
          };
          onTranscriptionFailure?.({ tenantId: input.tenantId, failure: unconfigured });
          return { transcription_failed: unconfigured };
        }
        const shared = sharedTranscription?.route() ?? null;
        const result = await transcribeAudio(
          Buffer.from(input.bytes),
          input.fileName ?? "voice.ogg",
          phylaxTranscriptionOptions(transcription, env, input.signal, shared),
        );
        if (result.success && result.transcript?.trim()) {
          // ZAL-A15: which provider transcribed each note (names only, never a key).
          console.log(JSON.stringify({
            event: "transcription.done",
            tenant_id: input.tenantId,
            configured: transcription.provider,
            provider: result.provider ?? null,
            central: String(result.provider ?? "").startsWith("central"),
            elevenlabs: String(result.provider ?? "").startsWith("elevenlabs"),
            shared_openai:
              usesSharedTranscription(transcription.provider, shared) && String(result.provider ?? "").startsWith("openai"),
            local_fallback:
              (transcription.provider !== "local" || usesSharedTranscription(transcription.provider, shared)) &&
              String(result.provider ?? "").startsWith("whisper.cpp"),
          }));
        }
        if (!result.success || !result.transcript?.trim()) {
          const reason = input.signal.aborted
            ? "timeout"
            : result.noSpeech
              ? "no_speech"
              : result.failureReason ?? "unavailable";
          const failure: PhylaxTranscriptionFailure = {
            code: reason,
            reason,
            message: result.error ?? "transcription failed",
            ...(result.httpStatus !== undefined ? { http_status: result.httpStatus } : {}),
            ...(result.providerCode ? { provider_code: result.providerCode } : {}),
            ...(result.provider ? { provider: transcriptionProviderId(result.provider) } : {}),
            ...(result.attempts !== undefined ? { attempts: result.attempts } : {}),
          };
          onTranscriptionFailure?.({ tenantId: input.tenantId, failure });
          return {
            ...(result.provider ? { transcription_source: result.provider } : {}),
            ...(result.timing ? { transcription_timing: result.timing } : {}),
            transcription_failed: failure,
          };
        }
        return {
          text_transcript: result.transcript.trim(),
          ...(result.provider ? { transcription_source: result.provider } : {}),
          ...(result.timing ? { transcription_timing: result.timing } : {}),
        };
      },
    },
    artifactUrl(tenantId, artifactId) {
      return createPhylaxArtifactCapabilityUrl({
        baseUrl: env.CUSTOMER_APP_URL || "https://phylax.zenod.dev",
        secret: artifactCapabilitySecret,
        tenantId,
        file: artifactId,
        // ZAL-A16: a media save replayed after a filing outage fetched a link
        // that had expired after 24 h and was answered 404. Keep links valid
        // for the whole retry window.
        expiresAt: Date.now() + PHYLAX_ARTIFACT_LINK_TTL_MS,
      });
    },
  });
}

/**
 * Data-plane adapter authority for one deployment island.
 *
 * Persisted destinations/credentials remain tenant-specific for rolling
 * compatibility. Product-bound modes never inherit persisted tool bindings:
 * Zenod uses its frozen adapter. PM remains fail-closed unless its composition
 * root injects the explicit server-owned fixed-product adapter.
 */
export function resolvePhylaxRuntimeRoute(
  instance: PhylaxInstanceConfig,
  tenantSettings: PhylaxTenantSettingsStore,
  channel: "whatsapp" | "telegram",
  sender: string,
  fixedProductAdapter?: PhylaxFixedProductAdapter,
) {
  const route = tenantSettings.resolve(channel, sender);
  if (!route) return null;
  if (instance.mode === "pm" && fixedProductAdapter?.mode !== "pm") return null;
  return {
    ...route,
    turnBindings: fixedProductAdapter
      ? undefined
      : instance.mode === "zenod"
      ? defaultPhylaxTurnBindings()
      : effectivePhylaxTurnBindings(tenantSettings.get(route.tenantId)),
  };
}
/** "openrouter openai/whisper…" -> "openrouter"; used for stable failure copy. */
export function transcriptionProviderId(provider: string | undefined): string | undefined {
  const first = provider?.trim().split(/\s+/)[0]?.toLowerCase();
  return first || undefined;
}

export function phylaxTranscriptionConfigurationError(transcription: {
  provider: "local" | "groq" | "openai" | "openrouter";
  model?: string | null;
  key: string | null;
}): string | null {
  if (transcription.provider !== "local" && !transcription.key) {
    return `${transcription.provider} transcription requires a tenant-configured provider key`;
  }
  if (transcription.provider === "local" && transcription.model?.trim() && !isValidWhisperModel(transcription.model.trim())) {
    return `unsupported local transcription model: ${transcription.model.trim()}`;
  }
  return null;
}

/**
 * EPIC-20 A4: the shared OpenAI key serves tenants on local or the platform OpenRouter path; a tenant
 * that brought its own Groq or OpenAI key keeps it.
 */
export function usesSharedTranscription(
  provider: "local" | "groq" | "openai" | "openrouter",
  shared: PhylaxSharedTranscriptionRoute | null | undefined,
): shared is PhylaxSharedTranscriptionRoute {
  return Boolean(shared) && (provider === "local" || provider === "openrouter");
}

export function phylaxTranscriptionOptions(
  transcription: {
    provider: "local" | "groq" | "openai" | "openrouter";
    model: string | null;
    key: string | null;
  },
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  shared: PhylaxSharedTranscriptionRoute | null = null,
): Exclude<TranscribeOptions, (percent: number) => void> {
  const requestedLocalModel = transcription.provider === "local" ? transcription.model?.trim() : null;
  const configuredLocalModel = env.PHYLAX_LOCAL_WHISPER_MODEL?.trim();
  const localModel = requestedLocalModel && isValidWhisperModel(requestedLocalModel)
    ? requestedLocalModel
    : configuredLocalModel && isValidWhisperModel(configuredLocalModel)
      ? configuredLocalModel
      : PHYLAX_DEFAULT_LOCAL_WHISPER_MODEL;
  if (usesSharedTranscription(transcription.provider, shared)) {
    // EPIC-20 A4: OpenAI first on the shared key, metered against the monthly stop; any error
    // falls back to local whisper.cpp, never to the tenant's OpenRouter key.
    return {
      model: localModel,
      groqApiKey: "",
      openaiApiKey: shared.key,
      openaiModel: shared.model,
      openrouterApiKey: "",
      longTranscriptionProvider: "openai",
      // EPIC-20 A10: ElevenLabs (first when its shared key is set) is not this OpenAI key's spend.
      onUsage: (report) => report.provider !== "elevenlabs" && shared.record({
        estimatedCostUsd: report.estimatedCostUsd ?? 0,
        status: report.status === "succeeded" ? "succeeded" : "failed",
      }),
      allowLocalFallback: true,
      signal,
      includeTiming: true,
    };
  }
  const key = transcription.key ?? "";
  return {
    model: localModel,
    groqApiKey: transcription.provider === "groq" ? key : "",
    openaiApiKey: transcription.provider === "openai" ? key : "",
    openrouterApiKey: transcription.provider === "openrouter" ? key : "",
    ...(transcription.provider === "groq" ? { longTranscriptionProvider: "groq" as const } : {}),
    ...(transcription.provider === "openai" ? { longTranscriptionProvider: "openai" as const } : {}),
    ...(transcription.provider === "openrouter"
      ? { openrouterModel: transcription.model ?? undefined, longTranscriptionProvider: "openrouter" as const }
      : {}),
    // ZAL-A15: a voice note is never lost to a paid provider's refusal (402 out of credit, a
    // rejected key, an outage): every tenant falls back to the local whisper-cli in the image.
    allowLocalFallback: true,
    signal,
    includeTiming: true,
  };
}

function activeTenantId(
  c: AppContext,
  customer: ReturnType<typeof createPhylaxCustomerLayer>,
  env: NodeJS.ProcessEnv,
): string | null {
  const session = readCustomerSession(c, env);
  if (!session) return null;
  return customer.accounts.resolveActiveTenantForUser(session.user_id)?.tenant_id ?? null;
}

async function forwardPhylaxUnitRequest(
  c: AppContext,
  unit: ReturnType<typeof createUnit>,
  customer: ReturnType<typeof createPhylaxCustomerLayer>,
  tenantStore: TenantProvisioningStore,
  env: NodeJS.ProcessEnv,
): Promise<Response> {
  const session = readCustomerSession(c, env);
  if (!session) return unit.app.fetch(c.req.raw, c.env);
  if (
    c.req.path === "/mcp"
    || c.req.path.startsWith("/mcp/")
    || c.req.path === "/internal"
    || c.req.path.startsWith("/internal/")
    || c.req.path === "/api/tenants"
    || c.req.path.startsWith("/api/tenants/")
  ) {
    return c.json({ error: "forbidden" }, 403);
  }
  if (!c.req.path.startsWith("/api/")) {
    return unit.app.fetch(c.req.raw, c.env);
  }
  const account = customer.accounts.resolveActiveTenantForUser(session.user_id);
  const token = account ? customer.tokenVault.get(account.account_id) : null;
  const record = token ? await tenantStore.resolveTokenHash(hashToken(token)) : null;
  if (
    !account?.tenant_id
    || !token
    || !record
    || record.tenant.id !== account.tenant_id
    || (record.status ?? "active") !== "active"
  ) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const headers = new Headers(c.req.raw.headers);
  headers.delete("cookie");
  headers.set("authorization", `Bearer ${token}`);
  return unit.app.fetch(new Request(c.req.raw, { headers }), c.env);
}

/**
 * Send one notify to the tenant's own channels now: WhatsApp (with the picture) and Telegram, as the tenant's
 * notification preferences say. Shared by the `notify` tool and the E7-S38 batch timer.
 */
async function notifyTenantNow(
  runtime: PhylaxPortedRuntime,
  settings: PhylaxTenantSettingsStore,
  tenantId: string,
  text: string,
  image?: PhylaxNotifyImage,
): Promise<PhylaxDeliveryReceipt[]> {
  const tenant = settings.get(tenantId);
  const delivery = runtime.delivery(tenantId);
  const send = (channel: PhylaxPortedChannel, recipient: string, body: string, picture?: PhylaxNotifyImage) => {
    if (!settings.ownsRecipient(tenantId, channel, recipient)) {
      throw new PhylaxChannelError("delivery_error", "That recipient is not connected to this Zenod account.");
    }
    return picture ? delivery.send(channel, recipient, body, picture) : delivery.send(channel, recipient, body);
  };
  const requests: Array<Promise<PhylaxDeliveryReceipt>> = [];
  if (tenant.notificationPrefs.whatsapp && tenant.verified && tenant.phoneNumber) {
    // EPIC-20 A3: only WhatsApp carries the picture; Telegram keeps the text.
    requests.push(send("whatsapp", tenant.phoneNumber, text, image));
  }
  if (tenant.notificationPrefs.telegram && tenant.telegramBinding) {
    requests.push(send("telegram", tenant.telegramBinding, text));
  }
  return Promise.all(requests);
}

function registerTenantChannelTools(
  server: McpServer,
  context: UnitContext,
  runtime: PhylaxPortedRuntime,
  settings: PhylaxTenantSettingsStore,
  notifyBatch?: PhylaxNotifyBatch,
  hostedLines?: HostedLines | null,
): void {
  const tenantId = context.tenant?.id;
  if (!tenantId) throw new Error("Phylax channel tools require a tenant");
  // EPIC-13 S2: a hosted line account has no "default number": its notify goes out from its own line.
  const hostedTenant = hostedLines?.isHostedTenant(tenantId) ?? false;
  const delivery = runtime.delivery(tenantId);
  const send = async (channel: PhylaxPortedChannel, recipient: string, text: string, image?: PhylaxNotifyImage, from?: string) => {
    if (!settings.ownsRecipient(tenantId, channel, recipient)) {
      throw new PhylaxChannelError("delivery_error", "That recipient is not connected to this Zenod account.");
    }
    if (from) return delivery.send(channel, recipient, text, image, from);
    return image ? delivery.send(channel, recipient, text, image) : delivery.send(channel, recipient, text);
  };
  // EPIC-20 A9: the account's extra WhatsApp numbers, each its own session beside the default Zenod number.
  const sessions = runtime.whatsapp.sessions;
  const whatsappNumbers: PhylaxTenantDelivery["whatsappNumbers"] = sessions
    ? {
        list() {
          const shared = runtime.whatsapp.status();
          const defaultNumber: PhylaxWhatsAppNumberView = {
            sessionId: null,
            label: "Zenod",
            state: shared.state,
            number: runtime.whatsapp.sharedNumber(),
            isDefault: true,
          };
          return [...(hostedTenant ? [] : [defaultNumber]), ...sessions.list(tenantId).map((view) => ({
            sessionId: view.sessionId,
            label: view.label,
            state: view.state,
            number: view.number,
            qr: view.qr,
            lastError: view.lastError,
            isDefault: false,
          }))];
        },
        async pair(input) {
          try {
            const view = await sessions.pair(tenantId, input);
            return { sessionId: view.sessionId, label: view.label, state: view.state, number: view.number, qr: view.qr, lastError: view.lastError, isDefault: false };
          } catch (error) {
            if (error instanceof WhatsAppSessionError) throw new PhylaxChannelError("invalid_input", error.message);
            throw error;
          }
        },
        async remove(sessionId) {
          try {
            await sessions.remove(tenantId, sessionId);
          } catch (error) {
            if (error instanceof WhatsAppSessionError) throw new PhylaxChannelError("invalid_input", error.message);
            throw error;
          }
        },
      }
    : undefined;
  const tenantDelivery: PhylaxTenantDelivery = {
    send,
    ...(whatsappNumbers ? { whatsappNumbers } : {}),
    async notify(text, image, requestedFrom) {
      const tenant = settings.get(tenantId);
      const from = requestedFrom ?? (hostedTenant ? hostedLines?.defaultFrom(tenantId) ?? undefined : undefined);
      if (hostedTenant && !from) {
        throw new PhylaxChannelError("delivery_error", "This line is not connected yet: scan its QR code on the sign-up page first.");
      }
      if (from) {
        // EPIC-20 A9: a notify from one of the account's extra numbers goes to its verified WhatsApp only.
        if (!tenant.verified || !tenant.phoneNumber) {
          throw new PhylaxChannelError("delivery_error", "This Zenod account has no verified WhatsApp number to notify.");
        }
        return [await send("whatsapp", tenant.phoneNumber, text, image, from)];
      }
      return notifyTenantNow(runtime, settings, tenantId, text, image);
    },
    ...(notifyBatch && !hostedTenant
      ? {
          async queue(text: string) {
            const tenant = settings.get(tenantId);
            if (!(tenant.notificationPrefs.whatsapp && tenant.verified && tenant.phoneNumber)
              && !(tenant.notificationPrefs.telegram && tenant.telegramBinding)) {
              throw new PhylaxChannelError("delivery_error", "This Zenod account has no channel to notify.");
            }
            const held = notifyBatch.add(tenantId, text);
            // No message id yet: the batch gets one when it goes out. `whatsapp::queued` is the receipt line.
            return [{ channel: "whatsapp" as const, recipient: "owner", sentMessageId: "", status: "queued" as const, at: new Date(held.dueAt).toISOString() }];
          },
        }
      : {}),
    status() {
      return {
        settings: settings.view(tenantId),
        providers: delivery.status(),
      };
    },
    readConversationTranscript(query) {
      return runtime.whatsappStore.recentTranscript({ ...query, tenantId });
    },
    deliveryReceipt(sentMessageId) {
      return runtime.whatsappStore.outboundDeliveryReceipt(tenantId, sentMessageId);
    },
  };
  registerPhylaxChannelTools(server, tenantDelivery);
  registerPhylaxNumberPairingTools(server, tenantDelivery);
}
