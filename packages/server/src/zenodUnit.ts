import { CONTACT_FROM_SIGNIN, onTesterPass } from "./customerAccounts.js";
import { applicationNameByCode, CONTACT_FROM_GITHUB, CONTACT_FROM_GOOGLE, mountTesterFactsRoute, NAME_FROM_GOOGLE, personFacts, signinNameFromDisplay, type ApplicationRecord, type PersonFacts } from "./testerFacts.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { eventLoopHealth } from "./eventLoopHealth.js";
import type { HttpBindings } from "@hono/node-server";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { USAGE_FEATURES, usageView, zenodLimits } from "./limits.js";
import { readFeatureSpend } from "./usageStore.js";
import { nextUtcMonthlyReset } from "./customerMetering.js";
import { Hono, type MiddlewareHandler } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import {
  ChassisStorage,
  createSqliteOAuthStore,
  createSqliteTenantStore,
  createUnit,
  hashToken,
  type ControlPlaneOptions,
  type TenantProvisioningStore,
  type TenantTokenStore,
  type UnitHonoEnv,
  type UnitContext,
} from "@zenod/mcp-chassis";
import {
  VERSION,
  createGithubIssue,
  editGithubIssue,
} from "zenod";
import { ZENOD_AGENT, type AgentDefinition } from "./agent.js";
import { createApp, resolvedGitSha, type AppOptions } from "./app.js";
import { ChassisCredentialVault } from "./credentialVault.js";
import { buildDriveTools } from "./driveTools.js";
import {
  driveClientFromSettings,
  exchangeGoogleDriveOAuthCode,
  googleDriveOAuthUrl,
} from "./drive.js";
import { buildMcpServer } from "./mcp.js";
import { rawArtifactStoreFromSettings } from "./rawArtifactRead.js";
import { Runtime } from "./runtime.js";
import type {
  GoogleDriveOAuthAuthority,
  SettingKey,
} from "./settings.js";
import {
  jevSettingFallbacks,
  platformLlmFromEnv,
  tenantAllowanceEnforcedFromEnv,
  tenantMonthlyAllowanceFromEnv,
} from "./settings.js";
import type { TelegramManagedInbound } from "./telegramGateway.js";
import type { ChatTestAuditStore, ChatTurnInterceptor } from "./testHarness.js";
import { createCustomerLayer, customerAuthEnabled, type CustomerLayerOptions } from "./customerLayer.js";
import type { VaultBindingStatus, VaultProviderBindingRecord } from "./googleDriveVaultContract.js";
import type { CustomerProductConfig } from "./customerBilling.js";
import { readCustomerSession } from "./customerSession.js";
import { FailedAttemptLimiter, isMcpToken } from "./mcpTokens.js";
import {
  hostedChannelsConfigured,
  mountHostedChannelsCustomerRoutes,
} from "./hostedChannels.js";
import {
  loadZenodPhylaxConfig,
  ZenodPhylaxAdapter,
  compedAccountIdsFromEnv,
  isAccountEntitled,
} from "./zenodPhylax.js";
import { cloudflareHttpsRedirect, isWebAppPath, mountStaticSurfaces, siteNotFound } from "./staticSurfaces.js";
import { mountTesterApplications } from "./testerApplications.js";
import { mountPublicCounts, PublicCounts, readApplications, tenantSavesSince, tenantSpendBetween, tenantWhatsAppSaves, WhatsAppLinkCache, type TenantCap } from "./publicCounts.js";
import { cachedWhatsAppState, isWhatsAppLinked, mountTesterApplicants, signInEmailsByUser, tenantFirstSave } from "./testerApplicants.js";
import { setHelpersBuilding } from "./personaRunner.js";
import { markQuickStart, QUICK_START_READ_TOOLS, toolFoundSomething } from "./quickStart.js";
import { mountTesterFlowRoutes, testerFlowFromEnv, testerMail, type TesterFlow } from "./testerFlow.js";
import { MailGrantStore, googleMailClientFromEnv, mailSenderFromEnv } from "./mailGrant.js";
import { mountMailSenderRoutes } from "./mailSenderPage.js";
import { cloudflareMailConfigured, mailerFromEnv } from "./zenodMail.js";
import { TesterMarks, teamEmailsFromEnv } from "./testerMarks.js";
import { mountTesterWhatsAppSetupRoute } from "./testerWhatsAppSetup.js";
import { mountMemoriesDayRoute } from "./memoriesDay.js";
import { mountTesterProgressRoute, TesterLastSeen, tenantJobCounts, tenantMcpReads, vaultState } from "./testerProgress.js";
import { mountTesterFeedbackRoutes, readTesterFeedback } from "./testerFeedback.js";
import { mountTesterWelcomeOnceRoutes, TesterWelcomeOnce } from "./testerWelcomeOnce.js";
import { mountTesterFirstNoteNudgeRoutes, parseFirstNoteNudgeMode, TesterFirstNoteNudge } from "./testerFirstNoteNudge.js";
import { mountTesterWhatsAppNudgeRoutes, parseNudgeMode, TesterWhatsAppNudge } from "./testerWhatsAppNudge.js";
import { mountTesterSetupEmailRoutes, parseSetupEmailMode, TesterSetupEmail } from "./testerSetupEmail.js";
import { mountTesterSignupWelcomeRoutes, parseSignupWelcomeMode, TesterSignupWelcome } from "./testerSignupWelcome.js";
import type { CustomerAccount } from "./customerAccounts.js";
import { mountTesterMailQueueRoutes, TesterOnboarding, testerThanksMail, parseOnboardingMode, accountEmail, TESTER_ONBOARDING_MODES, type TesterOnboardingMode } from "./testerOnboarding.js";
import { bearerMatches } from "./testerFlow.js";
import { welcomeMailerFromEnv } from "./welcomeMail.js";
import { lastUsedFromTenantData, TesterMonthEnd, type MonthEndStripe } from "./testerMonthEnd.js";
import { OFFER_LINK_TTL_MS, offerMailerFromEnv, signedOfferUrl } from "./endOfTestOffer.js";
import { mountTesterOffer, tenantSavedMemories, testerFreeMemories } from "./testerFreeMemories.js";
import { customerLinkSecret } from "./customerSession.js";
import { mountClientErrorReports } from "./clientErrors.js";
import { loadSharedGithubApp, sharedGithubSettingFallbacks, type SharedGithubApp } from "./sharedGithubApp.js";
import { walletFleetAllowlist } from "./walletUrl.js";
import { mountSubscriberApi } from "./subscriberApi.js";
import { SUBSCRIBER_ACTOR_HEADER } from "./subscriberRoutes.js";
import { subscribersEnabled } from "./subscribers.js";
import { CREDIT_PROVIDER, creditCallHealth, creditRouteFor, creditRouteFromEnv, type CreditRoute } from "./creditRoute.js";

/**
 * EPIC-14 S41 round 2: whether the Anthropic credit route is on and for how many accounts; never the key or the ids.
 * E7-S1 round 2: also the answer model, the per-account monthly cap and how its calls went since start.
 */
function anthropicCreditHealth(env: NodeJS.ProcessEnv): { on: boolean; model?: string; askModel?: string; capUsd?: number; accounts?: number | "all"; calls?: ReturnType<typeof creditCallHealth> } {
  const route: CreditRoute | null = creditRouteFromEnv(env);
  return route
    ? { on: true, model: route.model, askModel: route.askModel, capUsd: route.monthlyUsd, accounts: route.tenants === "all" ? "all" : route.tenants.size, calls: creditCallHealth() }
    : { on: false };
}

/**
 * E7-S1 round 2: the background provider /api/health reports. With every account on Anthropic
 * (ZENOD_CREDIT_TENANTS=all) filing, desk work, helpers and reflection all run there; DeepSeek and
 * OpenRouter are then only the fallback switch (unset ZENOD_CREDIT_TENANTS), named as such.
 */
export function backgroundProviderHealth(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const route = creditRouteFromEnv(env);
  if (route?.tenants !== "all") return { ...backgroundHealth() };
  const calls = creditCallHealth();
  return {
    provider: "anthropic",
    model: route.model,
    jobs: { filing: "anthropic", desk: "anthropic", personas: "anthropic", reflection: "anthropic" },
    state: calls.state,
    fallback: { deepseek: backgroundHealth().provider === "deepseek" ? "standby" : "off", switch: "ZENOD_CREDIT_TENANTS" },
  };
}
import { backgroundHealth, backgroundRouteFromEnv, openRouterKeyHealth, startBackgroundBalanceMonitor, startOpenRouterKeyMonitor, type BackgroundRoute } from "./backgroundRoute.js";
import {
  ZENOD_PUBLISHED_SKILL,
  ZENOD_SKILL_BUNDLE_PATH,
  zenodSkillBundle,
} from "./zenodSkill.js";

export const MEMORY_CHANNEL_MCP_TOOLS = Object.freeze([
  "ask_brain",
  "chat_with_zenod",
  "get_task_result",
  "ingest_memory",
  "search_memory",
  "store_memory",
] as const);

/**
 * EPIC-10 R1: the MCP surface a hosted customer's own clients see (Claude, ChatGPT and
 * other directory connectors over OAuth, or a `zmt_` token): the memory tools only.
 * Operator tools (backlog, issues, tasking, vault reorganisation, usage) stay on the
 * operator's tenant and on self-hosted and control-plane tenants.
 */
export const HOSTED_CUSTOMER_MCP_TOOLS = Object.freeze([
  "ask_brain",
  "get_ingest_result",
  "get_memory",
  "get_task_result",
  "ingest_memory",
  "memory_cloud",
  "search_memory",
  "store_memory",
] as const);

/**
 * The tenant's canonical credential is the one Phylax holds to deliver WhatsApp and
 * Telegram turns; it also needs the durable chat tool those channels call.
 */
export const HOSTED_CHANNEL_MCP_TOOLS = Object.freeze([
  ...HOSTED_CUSTOMER_MCP_TOOLS,
  "chat_with_zenod",
] as const);

function requestCredential(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (authorization?.startsWith("Bearer ")) return authorization.slice("Bearer ".length).trim() || null;
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/mcp/")) return null;
  return decodeURIComponent(path.slice("/mcp/".length).split("/")[0] ?? "") || null;
}

export class ZenodRuntimePool {
  private readonly runtimes = new Map<string, Runtime>();
  private readonly apps = new Map<string, ReturnType<typeof createApp>>();
  private backgroundRouteCache: { route: BackgroundRoute | null } | null = null;

  /** Resolve the background route now, starting its balance monitor when the key exists. */
  startBackgroundRoute(): void {
    void this.backgroundRoute;
    // EPIC-26 S8: the platform OpenRouter key's credit, next to DeepSeek's balance on /api/health.
    startOpenRouterKeyMonitor(this.env.ZENOD_PLATFORM_OPENROUTER_KEY);
  }

  /** EPIC-14 S10 round 4: background jobs on DeepSeek once the host has its key; starts the balance monitor /api/health reads. */
  private get backgroundRoute(): BackgroundRoute | null {
    if (!this.backgroundRouteCache) {
      const route = backgroundRouteFromEnv(this.env);
      startBackgroundBalanceMonitor(route);
      this.backgroundRouteCache = { route };
    }
    return this.backgroundRouteCache.route;
  }

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly sharedGithubApp: SharedGithubApp | null = null,
    private readonly agent: AgentDefinition = ZENOD_AGENT,
    private readonly appOptionsForTenant?: (tenantId: string, runtime: Runtime) => Pick<AppOptions, "chatInterceptor">,
    private readonly managedTelegramInbound?: (tenantId: string, input: TelegramManagedInbound) => Promise<void>,
    private readonly hostedCustomerTenant?: (tenantId: string) => boolean,
    private readonly googleDriveOAuthAuthorityForTenant?: (
      tenantId: string,
    ) => GoogleDriveOAuthAuthority,
    private readonly vaultProviderBindingForTenant?: (
      tenantId: string,
    ) => VaultProviderBindingRecord | null,
    private readonly onVaultBindingUpdateForTenant?: (
      tenantId: string,
      input: {
        status?: VaultBindingStatus;
        folderId?: string;
        manifestFileId?: string;
        expectedAuthorizationEpoch?: number;
      },
    ) => void,
  ) {}

  forContext(context: UnitContext): Runtime {
    if (!context.tenant || !context.storage) {
      throw new Error("Zenod requires an authenticated chassis tenant context");
    }
    return this.forTenantStorage(context.tenant.id, context.storage);
  }

  /** Host-owned wake paths may resume a tenant without an active HTTP request. */
  forTenantStorage(tenantId: string, tenantStorage: NonNullable<UnitContext["storage"]>): Runtime {
    const existing = this.runtimes.get(tenantId);
    if (existing) {
      if (existing.dataDir !== tenantStorage.rootDir) {
        throw new Error("chassis tenant storage root changed during process lifetime");
      }
      return existing;
    }
    const runtime = new Runtime(tenantStorage.rootDir, this.agent, {
      seedFromEnv: false,
      tenantId,
      credentialVault: new ChassisCredentialVault(tenantStorage, {
        legacyMasterKey: this.env.ZENOD_CREDENTIAL_MASTER_KEY,
      }),
      settingFallbacks: {
        ...sharedGithubSettingFallbacks(this.sharedGithubApp),
        ...jevSettingFallbacks(this.env),
      },
      platformLlm: platformLlmFromEnv(this.env),
      backgroundRoute: this.backgroundRoute,
      creditRoute: creditRouteFromEnv(this.env),
      subscriberEnv: this.env,
      tenantMonthlyAllowanceUsd: tenantMonthlyAllowanceFromEnv(this.env),
      tenantAllowanceEnforced: tenantAllowanceEnforcedFromEnv(this.env),
      ...(this.googleDriveOAuthAuthorityForTenant
        ? {
            googleDriveOAuthAuthority: () =>
              this.googleDriveOAuthAuthorityForTenant!(tenantId),
          }
        : {}),
      ...(this.vaultProviderBindingForTenant
        ? { vaultProviderBinding: () => this.vaultProviderBindingForTenant!(tenantId) }
        : {}),
      ...(this.onVaultBindingUpdateForTenant
        ? { onVaultBindingUpdate: (input) => this.onVaultBindingUpdateForTenant!(tenantId, input) }
        : {}),
      ...(this.managedTelegramInbound
        ? { managedTelegramInbound: (input) => this.managedTelegramInbound!(tenantId, input) }
        : {}),
      ...(this.hostedCustomerTenant
        ? { managedTelegramInboundEnabled: () => this.hostedCustomerTenant!(tenantId) }
        : {}),
    });
    if (runtime.settings.get("artifact_archive_provider") === null) {
      runtime.settings.set(
        "artifact_archive_provider",
        this.env.NODE_ENV === "production" ? "drive" : "local",
      );
    }
    if (runtime.settings.get("artifact_archive_local_dir") === null) {
      runtime.settings.set("artifact_archive_local_dir", tenantStorage.dir("media"));
    }
    this.runtimes.set(tenantId, runtime);
    // EPIC-9 E9-2d: the weekly memory tree sweep runs for every active tenant.
    runtime.startTreeSweepSchedule();
    // ZAL-A8: drain jobs left queued by the last restart and check the vault for an interrupted filing.
    runtime.taskJobQueue.resumeAtStart();
    return runtime;
  }

  get(tenantId: string): Runtime | null {
    return this.runtimes.get(tenantId) ?? null;
  }

  appForContext(context: UnitContext): ReturnType<typeof createApp> {
    if (!context.tenant) {
      throw new Error("Zenod requires an authenticated chassis tenant context");
    }
    const existing = this.apps.get(context.tenant.id);
    if (existing) return existing;
    const runtime = this.forContext(context);
    const app = createApp(runtime, {
      agent: this.agent,
      trustedChassisAuth: true,
      walletFleetAllowlist: walletFleetAllowlist(this.env),
      ...this.appOptionsForTenant?.(context.tenant.id, runtime),
    });
    this.apps.set(context.tenant.id, app);
    return app;
  }

  async close(): Promise<void> {
    const results = await Promise.allSettled([...this.runtimes.values()].map((runtime) => runtime.close()));
    this.apps.clear();
    this.runtimes.clear();
    const failures = results
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason);
    if (failures.length > 0) throw new AggregateError(failures, "Tenant runtime shutdown failed");
  }
}

/**
 * Client address for failed-attempt throttling. Behind the reverse proxy the socket
 * peer is the proxy, so prefer the right-most X-Forwarded-For entry (the hop the
 * trusted proxy itself appended; earlier entries are client-controlled).
 */
/**
 * The alpha9 visits and sign-ups counter (ZAL-A13, agent_team E85-S1): zenod.dev
 * pages ask it for a 1x1 image; no cookie, nothing about the visitor is kept.
 * The CSP is widened for this one origin only.
 */
const SITE_COUNTER_ORIGIN = "https://signup.alpha9.io";

export function clientAddress(c: { req: { header(name: string): string | undefined }; env?: unknown }): string {
  const forwarded = c.req.header("x-forwarded-for")?.split(",").map((part) => part.trim()).filter(Boolean).pop();
  if (forwarded) return forwarded;
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? "unknown";
}

/**
 * EPIC-26 S15: the quick start's step 4 from Claude or Codex. A read tool (search, get, cloud, ask)
 * that brings a memory back ticks it for this tenant; the tool's own result is passed on untouched.
 */
function quickStartReads(server: McpServer, dataDir: string): McpServer {
  return new Proxy(server, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property !== "registerTool" || typeof value !== "function") {
        return typeof value === "function" ? value.bind(target) : value;
      }
      return (name: string, config: unknown, handler: unknown) => {
        if (!QUICK_START_READ_TOOLS.has(name) || typeof handler !== "function") return value.call(target, name, config, handler);
        return value.call(target, name, config, async (...input: unknown[]) => {
          const result = await (handler as (...args: unknown[]) => unknown)(...input);
          if (toolFoundSomething(name, result)) markQuickStart(dataDir, "found");
          return result;
        });
      };
    },
  });
}

function registerZenodTools(
  server: McpServer,
  runtime: Runtime,
  agent: AgentDefinition = ZENOD_AGENT,
  chatInterceptor?: ChatTurnInterceptor,
): void {
  const { settings } = runtime;
  const chatTestAudit = runtime.state as unknown as ChatTestAuditStore;
  const tracked = quickStartReads(server, runtime.dataDir);
  buildMcpServer(
    () => runtime.getEngine(),
    settings.googleDriveOAuthAuthority().mode === "hosted-managed"
      ? undefined
      : () => buildDriveTools(settings, runtime.ingestQueue),
    () => runtime.cleanSlate(),
    (input) => chatTestAudit.recordChatTestRun(input),
    {
      enqueue: (kind, input, idempotencyKey) => runtime.taskJobQueue.enqueue(kind, input, idempotencyKey),
      get: (id) => runtime.taskJobQueue.get(id),
      recent: (limit) => runtime.taskJobQueue.recent(limit),
      captureReceipts: (evidenceRef) => runtime.taskJobQueue.captureReceipts(evidenceRef),
      captureReceiptsAsync: (evidenceRef) => runtime.taskJobQueue.captureReceiptsAsync(evidenceRef),
      captureContent: (id) => runtime.taskJobQueue.captureContent(id),
      admit: (kind, input) => runtime.taskJobQueue.admit(kind, input),
      hostedArchiveOnlyDrive: settings.googleDriveOAuthAuthority().mode === "hosted-managed",
    },
    (input) => editGithubIssue(settings, input),
    (input) => createGithubIssue(settings, input),
    agent.name,
    undefined,
    undefined,
    undefined,
    // Conversation transport audit belongs to the Console/Phylax operational
    // surface. It is deliberately not part of Zenod's memory API.
    undefined,
    undefined,
    undefined,
    (query) => runtime.usageStore.timeline(query),
    settings.get("instance_name") ?? "",
    {
      async enqueueAudio({ bytesRef, filename, hints, contentHint, sourceHint }) {
        const client = driveClientFromSettings(settings);
        if (!client) {
          throw new Error("Google Drive evidence archive is not connected");
        }
        const file = await client.getFile(bytesRef);
        const filingHints = [
          ...(hints ?? []),
          ...(contentHint ? [`content hint: ${contentHint}`] : []),
          ...(sourceHint ? [`source: ${sourceHint}`] : []),
        ];
        return runtime.ingestQueue.enqueue(
          bytesRef,
          filename ?? file.name,
          filingHints,
        );
      },
      get: (id) => runtime.ingestStore.get(id),
    },
    tracked,
    chatInterceptor,
    () => settings.githubConnectionConfigured(),
    () => {
      settings.revokeGithubAuthorization();
      runtime.invalidate();
    },
    // EPIC-14 S29: ask_brain reads the quick index first, for the AI apps a person connects.
    agent.name === "zenod" ? (question) => runtime.readAs(question) : undefined,
    // EPIC-21 V8: this tenant's own archive, read only. Not in HOSTED_CUSTOMER_MCP_TOOLS, so on hosted Zenod only
    // the operator (owner) tenant, which has no allowlist, can call it.
    agent.name === "zenod" ? () => rawArtifactStoreFromSettings(settings) : undefined,
  );
}

export interface CreateZenodUnitOptions {
  dataDir?: string;
  /** Reuse one storage owner when a composed unit must build adapters first. */
  storage?: ChassisStorage;
  webDist?: string;
  siteDist?: string;
  tenantStore?: TenantProvisioningStore;
  controlPlane?: Omit<ControlPlaneOptions, "store">;
  customer?: CustomerLayerOptions;
  env?: NodeJS.ProcessEnv;
  /** Internal port seam used by units that duplicate Zenod's proven chassis. */
  agent?: AgentDefinition;
  unitName?: string;
  tokenEnvVar?: string;
  defaultTenantName?: string;
  panels?: string[];
  customerProduct?: CustomerProductConfig;
  /** Register unit-specific tools on the same instrumented MCP server. */
  registerAdditionalTools?: (server: McpServer, context: UnitContext, runtime: Runtime) => void;
  /** Mount authenticated unit-specific API routes before the shared /api proxy. */
  mountAdditionalRoutes?: (
    routes: Hono<UnitHonoEnv>,
    runtimes: ZenodRuntimePool,
  ) => void;
  /** Bind tenant-aware hooks into the duplicated chat application. */
  appOptionsForTenant?: (tenantId: string, runtime: Runtime) => Pick<AppOptions, "chatInterceptor">;
  additionalReadTools?: readonly string[];
  /** Host-internal memory-context tools allowed on this unit's scoped channel token. */
  additionalMemoryChannelTools?: readonly string[];
  /** Unit-owned least-privilege MCP credential profiles. */
  additionalToolProfiles?: Readonly<Record<string, readonly string[]>>;
  customerAdmin?: {
    githubLogin: string;
    mountRoutes?: (app: Hono<{ Bindings: HttpBindings }>) => void;
    close?: () => void | Promise<void>;
  };
}

export const ZENOD_READ_TOOLS = [
  "ask_brain",
  "get_ingest_result",
  "get_memory",
  "get_raw_artifact",
  "get_task_result",
  "list_drive_files",
  "memory_cloud",
  "read_llm_timeline",
  "search_memory",
] as const;

export const ZENOD_LONG_TOOLS = {
  chat_with_zenod: { pollTool: "get_task_result", allowSynchronousResult: true },
  store_memory: { pollTool: "get_task_result" },
  ingest_memory: { pollTool: "get_task_result" },
  task_brain: { pollTool: "get_task_result" },
  run_task: { pollTool: "get_task_result" },
} as const;

const HOSTED_INTERNAL_CONTROL_PREFIXES = [
  "/api/agent/",
  "/api/ring",
  "/api/phylax",
  "/api/team",
  "/api/peers",
  "/api/provision",
  "/api/tenants",
  "/api/exec",
  "/api/executions",
  "/api/executor",
  "/api/journeys",
  "/api/journey-steps",
  "/api/tasks",
  "/internal",
] as const;

const HOSTED_CUSTOMER_HTTP_OPERATIONS = new Set([
  "GET /api/agent",
  "GET /api/auth/status",
  "GET /api/overview",
  "GET /api/settings",
  "PUT /api/settings",
  "GET /api/drive/status",
  "GET /api/drive/oauth/start",
  "GET /api/drive/oauth/callback",
  "POST /api/drive/disconnect",
  "GET /api/github/app/status",
  "GET /api/github/app/start",
  "GET /api/github/repos",
  "POST /api/github/app/disconnect",
  "GET /api/vault",
  "POST /api/vault/sync",
  "POST /api/vault/reclone",
  "GET /api/vault/lint",
  "POST /api/vault/import",
  "PUT /api/vault/repository",
  "POST /api/store",
  "POST /api/ask",
  "POST /api/chat",
  "POST /api/chat/stream",
  "POST /api/chat/voice/transcribe",
  "GET /api/chat/history",
  "DELETE /api/chat",
  "GET /api/search",
  "GET /api/note",
  "GET /api/ingest/jobs",
  "GET /api/token",
  "POST /api/token/regenerate",
  "GET /api/connections",
  "POST /api/connections/revoke",
  "GET /api/subscribers",
  "POST /api/subscribers",
  "GET /api/channels",
  "POST /api/channels/whatsapp/challenge",
  "POST /api/channels/whatsapp/test",
  "POST /api/channels/whatsapp/disconnect",
  "POST /api/channels/telegram/connect",
  "POST /api/channels/telegram/test",
  "POST /api/channels/telegram/disconnect",
  "GET /.well-known/oauth-protected-resource",
  "GET /.well-known/oauth-protected-resource/mcp",
  "GET /.well-known/oauth-authorization-server",
  "GET /.well-known/oauth-authorization-server/mcp",
  "POST /oauth/register",
  "GET /oauth/authorize",
  "POST /oauth/authorize/decision",
  "POST /oauth/token",
]);

function hostedCustomerHttpAllowed(method: string, path: string): boolean {
  const normalizedMethod = method.toUpperCase();
  const operation = `${normalizedMethod} ${path}`;
  if (HOSTED_CUSTOMER_HTTP_OPERATIONS.has(operation)) return true;
  if ((normalizedMethod === "GET" || normalizedMethod === "POST" || normalizedMethod === "DELETE") &&
      (path === "/mcp" || path.startsWith("/mcp/"))) return true;
  // agent_team E42-S22: the Subscribers tab (pause, test, remove one subscriber).
  if ((normalizedMethod === "PATCH" || normalizedMethod === "DELETE") && /^\/api\/subscribers\/sub_[A-Za-z0-9_-]+$/.test(path)) return true;
  if (normalizedMethod === "POST" && /^\/api\/subscribers\/sub_[A-Za-z0-9_-]+\/test$/.test(path)) return true;
  // EPIC-21 V1: remove an app that forwards voice notes in.
  if (normalizedMethod === "DELETE" && /^\/api\/subscribers\/forwarders\/grt_[A-Za-z0-9_-]+$/.test(path)) return true;
  return normalizedMethod === "POST" && /^\/api\/ingest\/jobs\/[^/]+\/(retry|cancel)$/.test(path);
}

export function hostedCapabilityViolation(
  method: string,
  path: string,
): "raw_usage" | "managed_settings" | "internal_controls" | "customer_capability" | null {
  const normalizedMethod = method.toUpperCase();
  if (hostedCustomerHttpAllowed(normalizedMethod, path)) return null;
  if (path === "/api/usage" || path.startsWith("/api/usage/")) return "raw_usage";
  if (path === "/api/keys" || path.startsWith("/api/transcription/") || path.startsWith("/api/executor/")) {
    return "managed_settings";
  }
  if (HOSTED_INTERNAL_CONTROL_PREFIXES.some((prefix) =>
    path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`)
  )) {
    return "internal_controls";
  }
  return "customer_capability";
}

const HOSTED_CUSTOMER_SETTING_KEYS = new Set<string>([
  "instance_name",
  "vault_repo",
  "vault_branch",
  "artifact_archive_provider",
  "telegram_enabled",
  "telegram_allowed_users",
  "telegram_accept_all",
  "telegram_rich",
] satisfies readonly SettingKey[]);

// Must stay aligned with the Hosted edition profile in the customer portal.
// These are product sections, not the chassis settings-panel capabilities.
const HOSTED_CUSTOMER_PANELS = Object.freeze([
  "chat",
  "graph",
  "overview",
  "memory",
  "connect",
  "subscribers",
  "channels",
  "vault",
  "usage",
  "account",
] as const);

export const HOSTED_DRIVE_STATUS_PUBLIC_KEYS = Object.freeze([
  "configured",
  "oauthAvailable",
  "oauthClientConfigured",
  "accountEmail",
  "folderId",
  "archiveConfigured",
  "archiveReason",
] as const);

function projectHostedDriveStatus(
  body: Record<string, unknown>,
  oauthAvailable: boolean,
): Record<(typeof HOSTED_DRIVE_STATUS_PUBLIC_KEYS)[number], unknown> {
  const oauthClientConfigured = body.oauthClientConfigured === true;
  const configured = body.configured === true && body.authMode === "oauth";
  const folderId = typeof body.folderId === "string" && body.folderId.trim()
    ? body.folderId
    : null;
  const archiveConfigured = configured && body.archiveConfigured === true;
  const accountEmail = configured && typeof body.oauthEmail === "string"
    ? body.oauthEmail
    : null;
  const archiveReason = archiveConfigured
    ? null
    : !oauthAvailable
      ? "Google Drive connection is unavailable."
      : !oauthClientConfigured
        ? "Google Drive connection is not configured by the Zenod operator."
      : !configured
        ? "Connect Google Drive to enable archive/export copies."
        : !folderId
          ? "Reconnect Google Drive so Zenod can prepare its managed archive folder."
          : "Google Drive archiving is not ready.";
  return {
    configured,
    oauthAvailable,
    oauthClientConfigured,
    accountEmail,
    folderId,
    archiveConfigured,
    archiveReason,
  };
}

async function projectHostedCustomerResponse(
  path: string,
  response: Response,
  hostedDriveAllowed: boolean,
  directToken: string | null,
): Promise<Response> {
  if (
    path === "/api/drive/oauth/start" &&
    response.status === 400 &&
    response.headers.get("content-type")?.includes("application/json")
  ) {
    const body = await response.clone().json().catch(() => null) as Record<string, unknown> | null;
    if (body?.error === "save the Google OAuth client ID and secret first") {
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      headers.set("cache-control", "no-store");
      if (!hostedDriveAllowed) {
        return Response.json({
          error: "google_drive_oauth_unavailable",
          message: "Google Drive connection is unavailable for this tenant.",
          oauthAvailable: false,
        }, { status: 503, headers });
      }
      return Response.json({
        error: "google_drive_oauth_unavailable",
        message: "Google Drive connection is unavailable for this tenant.",
        oauthAvailable: false,
      }, { status: 503, headers });
    }
  }
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return response;
  if (!["/api/agent", "/api/settings", "/api/overview", "/api/drive/status", "/api/auth/status", "/api/vault", "/api/connections"].includes(path)) {
    return response;
  }
  const body = await response.clone().json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return response;
  let projected: Record<string, unknown>;
  if (path === "/api/agent") {
    projected = {
      name: body.name,
      displayName: body.displayName,
      tagline: body.tagline,
      panels: HOSTED_CUSTOMER_PANELS,
      vaultless: Boolean(body.vaultless),
      hostedMode: "managed",
    };
  } else if (path === "/api/settings") {
    const settings = body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)
      ? Object.fromEntries(
          Object.entries(body.settings as Record<string, unknown>)
            .filter(([key]) => HOSTED_CUSTOMER_SETTING_KEYS.has(key)),
        )
      : {};
    projected = { settings, configured: true, hostedManagedAi: true };
  } else if (path === "/api/overview") {
    projected = { ...body, usage: null };
  } else if (path === "/api/drive/status") {
    projected = projectHostedDriveStatus(body, hostedDriveAllowed);
  } else if (path === "/api/vault") {
    projected = {
      repo: body.repo ?? null,
      branch: body.branch ?? "main",
      vaultConfigured: Boolean(body.vaultConfigured),
      configured: Boolean(body.configured),
      cloned: Boolean(body.cloned),
      headSha: body.headSha ?? null,
    };
  } else if (path === "/api/connections") {
    projected = {
      token: directToken ?? "",
      mcpPath: directToken ? `/mcp/${directToken}` : "/mcp",
      clients: [],
      grants: [],
    };
  } else {
    projected = { needsSetup: false, configured: true, hostedMode: "managed" };
  }
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return Response.json(projected, { status: response.status, headers });
}

async function hostedSettingsBodyViolation(request: Request): Promise<boolean> {
  if (request.method.toUpperCase() !== "PUT" || new URL(request.url).pathname !== "/api/settings") return false;
  const body = await request.clone().json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return true;
  return Object.entries(body).some(([key, value]) =>
    !HOSTED_CUSTOMER_SETTING_KEYS.has(key) || typeof value !== "string"
  );
}

function hostedSensitiveMcpRead(raw: Uint8Array): boolean {
  try {
    const payload = JSON.parse(Buffer.from(raw).toString("utf8")) as {
      method?: unknown;
      params?: { name?: unknown };
    };
    return payload.method === "tools/call" && payload.params?.name === "read_llm_timeline";
  } catch {
    return false;
  }
}

export function createZenodUnit(options: CreateZenodUnitOptions) {
  const env = options.env ?? process.env;
  // Hosted tenants share one operator-owned public OAuth client configuration,
  // captured once at process composition. Tenant settings never seed or override
  // this pair, while every refresh token and Drive binding remains tenant-local.
  const hostedDriveOAuthCredentials = env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET
    ? Object.freeze({
        clientId: env.GOOGLE_OAUTH_CLIENT_ID,
        clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      })
    : null;
  const agent = options.agent ?? ZENOD_AGENT;
  const unitName = options.unitName ?? "zenod";
  const storage = options.storage ?? new ChassisStorage({
    dataDir: options.dataDir,
    vaultEncryptionKey: env.CHASSIS_VAULT_MASTER_KEY,
  });
  const tenantStore =
    options.tenantStore ??
    createSqliteTenantStore({
      dataDir: storage.dataDir,
      busyTimeoutMs: 30_000,
    });
  const zenodPhylax = agent.name === "zenod"
    ? new ZenodPhylaxAdapter(storage.dataDir, loadZenodPhylaxConfig(env))
    : null;
  const sharedGithubApp = loadSharedGithubApp(storage.dataDir, env);
  let managedTelegramAdmission: ((tenantId: string, input: TelegramManagedInbound) => Promise<void>) | null = null;
  let isHostedCustomerTenant: (tenantId: string) => boolean = () => false;
  let isOperatorTenant: (tenantId: string) => boolean = () => false;
  let googleDriveOAuthAuthorityForTenant: (
    tenantId: string,
  ) => GoogleDriveOAuthAuthority = () => ({ mode: "self-hosted" });
  let vaultProviderBindingForTenant: (
    tenantId: string,
  ) => VaultProviderBindingRecord | null = () => null;
  let onVaultBindingUpdateForTenant: (
    tenantId: string,
    input: {
      status?: VaultBindingStatus;
      folderId?: string;
      manifestFileId?: string;
      expectedAuthorizationEpoch?: number;
    },
  ) => void = () => {};
  const runtimes = new ZenodRuntimePool(
    env,
    sharedGithubApp,
    agent,
    options.appOptionsForTenant,
    async (tenantId, input) => {
      if (!managedTelegramAdmission) throw new Error("Hosted Telegram admission is not initialized");
      await managedTelegramAdmission(tenantId, input);
    },
    (tenantId) => isHostedCustomerTenant(tenantId),
    (tenantId) => googleDriveOAuthAuthorityForTenant(tenantId),
    (tenantId) => vaultProviderBindingForTenant(tenantId),
    (tenantId, input) => onVaultBindingUpdateForTenant(tenantId, input),
  );
  // EPIC-14 S10 round 4: start the DeepSeek balance monitor at boot (a no-op without DEEPSEEK_API_KEY) so health reports it before any tenant loads.
  runtimes.startBackgroundRoute();
  const oauthStore = createSqliteOAuthStore({ dataDir: storage.dataDir });
  // Tenant tokens and OAuth grants resolve exactly as before. A hash that matches
  // neither falls through to the account's static `zmt_` MCP tokens, which resolve
  // to the same tenant identity with the same (unprofiled) permissions.
  const mcpTokenFailures = new FailedAttemptLimiter();
  const tenantOrMcpTokenStore: TenantTokenStore = {
    async resolveTokenHash(tokenHash) {
      return (await tenantStore.resolveTokenHash(tokenHash)) ?? (await customer.resolveMcpTokenRecord(tokenHash));
    },
  };
  const unit = createUnit({
    name: unitName,
    version: VERSION,
    ...(agent.name === "zenod" ? { skill: ZENOD_PUBLISHED_SKILL } : {}),
    conduct: {
      toolKinds: { read: [...ZENOD_READ_TOOLS, ...(options.additionalReadTools ?? [])] },
      longTools: ZENOD_LONG_TOOLS,
    },
    tenantAuth: { store: tenantOrMcpTokenStore },
    toolProfiles: {
      "memory-channel": [
        ...MEMORY_CHANNEL_MCP_TOOLS,
        ...(options.additionalMemoryChannelTools ?? []),
      ],
      ...(options.additionalToolProfiles ?? {}),
    },
    ...(agent.name === "zenod" ? {
      async tenantToolAllowlist({ tenant, request }) {
        if (!isHostedCustomerTenant(tenant.id) || isOperatorTenant(tenant.id)) return null;
        const token = requestCredential(request);
        const record = token ? await tenantStore.resolveTokenHash(hashToken(token)) : null;
        return record && !record.profile?.trim() && record.tenant.id === tenant.id
          ? HOSTED_CHANNEL_MCP_TOOLS
          : HOSTED_CUSTOMER_MCP_TOOLS;
      },
    } : {}),
    // Enable the RFC 7591 dynamic-client-registration authorization server so MCP
    // connectors can self-register (POST /oauth/register) and complete the OAuth
    // handshake. Without it, discovery falls through to the SPA and connectors fall
    // back to POST /register → 404. Persist to SQLite so registrations and refresh
    // tokens survive redeploys (the default in-memory store would strand every
    // connected client on each deploy).
    oauth: {
      server: {
        enabled: true,
        ...(customerAuthEnabled(env) || (options.customer?.identity || options.customer?.identityProviders) ? {
          browserAuth: {
            signInUrl: (returnTo: string) => `/auth/mcp/signin?return_to=${encodeURIComponent(returnTo)}`,
            async resolve(c) {
              const session = readCustomerSession(c, env);
              if (!session) return null;
              customer.principalForSession(session);
              const account = customer.accounts.resolveActiveTenantForUser(session.user_id);
              const token = account ? customer.tokenVault.get(account.account_id) : null;
              const record = token ? await tenantStore.resolveTokenHash(hashToken(token)) : null;
              const expiresAt = record?.expiresAt == null ? Infinity : new Date(record.expiresAt).getTime();
              if (
                !account?.tenant_id || !record || record.profile?.trim() ||
                record.tenant.id !== account.tenant_id ||
                (record.status ?? "active") !== "active" ||
                !(expiresAt > Date.now()) ||
                (account.subscription_status !== "active" && account.subscription_status !== "past_due")
              ) return c.text("Your Zenod account does not have an active workspace available for this connection. Open your Zenod account to check access, then reconnect your agent.", 403);
              return { subject: String(session.user_id), label: session.login, tenant: record.tenant };
            },
          },
        } : {}),
      },
      store: oauthStore,
    },
    controlPlane: {
      ...options.controlPlane,
      store: tenantStore,
      env,
    },
    singleTenant: {
      store: tenantStore,
      tokenEnvVar: options.tokenEnvVar ?? "ZENOD_API_TOKEN",
      env,
      tenant: {
        id: env.ZENOD_TENANT_ID?.trim() || "self-host",
        name: env.ZENOD_TENANT_NAME?.trim() || options.defaultTenantName || "Self-hosted Zenod",
        plan: "self-hosted",
      },
    },
    storage,
    metering: { dataDir: storage.dataDir },
    ui: {
      ...(options.webDist ? { webDist: options.webDist } : {}),
      // ZAL-A19: with the public site mounted, unknown paths are a real 404.
      ...(options.siteDist ? { spaPath: isWebAppPath, notFound: siteNotFound(options.siteDist) } : {}),
      displayName: agent.displayName,
      tagline: agent.tagline,
      panels: options.panels ?? [
        "chat",
        "vault",
        "keys",
        "transcription",
        "connections",
        "costs",
        "test",
      ],
    },
    tools(server, context) {
      const runtime = runtimes.forContext(context);
      const chatInterceptor = options.appOptionsForTenant?.(context.tenant!.id, runtime).chatInterceptor;
      registerZenodTools(server, runtime, agent, chatInterceptor);
      options.registerAdditionalTools?.(server, context, runtime);
    },
    routes(routes) {
      options.mountAdditionalRoutes?.(routes, runtimes);
      routes.all("/api/*", async (c, next) => {
        if (
          [
            "/api/overview",
            "/api/operating-rules",
            "/api/mcp-config",
            "/api/skills",
          ].includes(c.req.path)
        ) {
          return next();
        }
        const context = c.get("unitContext");
        return runtimes.appForContext(context).fetch(c.req.raw, c.env);
      });
    },
  });
  // EPIC-26 T2: one welcome email per account after checkout (off until its switch and key are set).
  const welcomeMailer = agent.name === "zenod" ? welcomeMailerFromEnv(storage.dataDir, env) : null;
  welcomeMailer?.start();
  // EPIC-26 E26-S26: set with the mail sender routes below.
  let testerOnboarding: TesterOnboarding | null = null;
  let testerFirstNoteNudge: TesterFirstNoteNudge | null = null;
  const customer = createCustomerLayer(
    {
      dataDir: storage.dataDir,
      runtimeForAccount: (account) =>
        account.tenant_id
          ? runtimes.get(account.tenant_id) ??
            runtimes.forTenantStorage(account.tenant_id, storage.forTenant({ id: account.tenant_id }))
          : null,
      sharedGithubApp,
    },
    {
      ...options.customer,
      env,
      tenantStore,
      // EPIC-23 U7: codes Zenod made itself; the tester flow is created further down.
      testerCoupon: (code, accountId) => testerFlow?.redeem(code, accountId) ?? null,
      // E26-S29: a tester (a 100% code that ends, like the tester coupon) sees their free memories used.
      testerFreeMemories: (account) =>
        account.fully_discounted && account.free_until
          ? { used: tenantSavedMemories(storage.dataDir, account.tenant_id ?? null), limit: testerFreeMemories(env) }
          : null,
      // E26-S25: a Stripe tester code links the account to its applicant, whatever email checkout got.
      testerStripeCodeUsed: (code, accountId) => void testerFlow?.linkStripeCode(code, accountId),
      // EPIC-26 S15: the quick start's step 2, from the chassis' OAuth sign-ins to this tenant.
      quickStartAssistantSignIn: (tenantId) => {
        const signIn = oauthStore.firstSignInForTenant(tenantId);
        return signIn ? { clientName: signIn.clientName, at: signIn.createdAt } : null;
      },
      driveVaultOAuth: {
        authorizationUrl: googleDriveOAuthUrl,
        exchangeCode: exchangeGoogleDriveOAuthCode,
      },
      product: options.customerProduct ?? options.customer?.product,
      async onCheckoutWelcome(account, email) {
        await options.customer?.onCheckoutWelcome?.(account, email);
        welcomeMailer?.queue(account.account_id, email);
      },
      async onEntitlementChanged(account, input) {
        await options.customer?.onEntitlementChanged?.(account, input);
        await zenodPhylax?.setEntitlement(account, input.entitled);
      },
      async onBillingNotice(account, notice) {
        await options.customer?.onBillingNotice?.(account, notice);
        await zenodPhylax?.notifyAccount(account, notice);
      },
      async projectUsage(account, local) {
        const productLocal = options.customer?.projectUsage
          ? await options.customer.projectUsage(account, local)
          : local;
        return zenodPhylax
          ? zenodPhylax.usageForAccount(account, productLocal)
          : productLocal;
      },
    },
  );
  zenodPhylax?.setDownstreamTokenResolver((accountId) =>
    customer.tokenVault.get(accountId));
  const isCustomerAdminSession = (session: ReturnType<typeof readCustomerSession>): boolean => {
    if (!session || !options.customerAdmin) return false;
    const principal = customer.principalForSession(session);
    return Boolean(
      principal.github_login &&
      principal.github_login.toLowerCase() === options.customerAdmin.githubLogin.toLowerCase(),
    );
  };
  let phylaxRefreshTimer: NodeJS.Timeout | null = null;
  let phylaxRefreshStopped = false;
  let phylaxRefreshRun: Promise<void> | null = null;
  const configuredPhylaxRefreshDelay = Number(env.ZENOD_PHYLAX_LEGACY_REFRESH_RETRY_MS);
  const initialPhylaxRefreshDelayMs = Number.isSafeInteger(configuredPhylaxRefreshDelay) &&
    configuredPhylaxRefreshDelay > 0
    ? configuredPhylaxRefreshDelay
    : 30_000;
  const configuredHealthyPhylaxRefresh = Number(env.ZENOD_PHYLAX_HEALTHY_REFRESH_MS);
  const healthyPhylaxRefreshMs = Number.isSafeInteger(configuredHealthyPhylaxRefresh) &&
    configuredHealthyPhylaxRefresh > 0
    ? configuredHealthyPhylaxRefresh
    : 5 * 60_000;
  let phylaxRefreshDelayMs = initialPhylaxRefreshDelayMs;
  if (zenodPhylax?.config.enabled) {
    const schedulePhylaxRefresh = (delayMs: number) => {
      if (phylaxRefreshStopped || phylaxRefreshTimer) return;
      phylaxRefreshTimer = setTimeout(() => {
        phylaxRefreshTimer = null;
        void runPhylaxRefresh();
      }, delayMs);
      phylaxRefreshTimer.unref?.();
    };
    const runPhylaxRefresh = (): Promise<void> => {
      if (phylaxRefreshRun) return phylaxRefreshRun;
      const run = (async () => {
        const refreshed = await customer.refreshAuthoritativeSubscriptions();
        await zenodPhylax.bootstrapAccounts(customer.accounts.list());
        if (refreshed.failedAccountIds.length > 0) {
          schedulePhylaxRefresh(phylaxRefreshDelayMs);
          phylaxRefreshDelayMs = Math.min(phylaxRefreshDelayMs * 2, 5 * 60_000);
        } else {
          phylaxRefreshDelayMs = initialPhylaxRefreshDelayMs;
          schedulePhylaxRefresh(healthyPhylaxRefreshMs);
        }
      })().catch((error) => {
        console.error("[zenod-phylax] authoritative refresh/bootstrap failed:", error);
        schedulePhylaxRefresh(phylaxRefreshDelayMs);
        phylaxRefreshDelayMs = Math.min(phylaxRefreshDelayMs * 2, 5 * 60_000);
      }).finally(() => {
        if (phylaxRefreshRun === run) phylaxRefreshRun = null;
      });
      phylaxRefreshRun = run;
      return run;
    };
    queueMicrotask(() => {
      void runPhylaxRefresh();
    });
  }
  isHostedCustomerTenant = (tenantId) => customer.accounts.resolveForTenantId(tenantId) !== null;
  // EPIC-23 U7: Zenod goes live as memory only. Helpers are still building for every hosted customer
  // but the operator; ZENOD_HELPERS_FOR_TESTERS=1 opens them again.
  if (agent.name === "zenod" && env.ZENOD_HELPERS_FOR_TESTERS !== "1") {
    setHelpersBuilding((tenantId) => isHostedCustomerTenant(tenantId) && !isOperatorTenant(tenantId));
  }
  // EPIC-14 S27: a tenant's schedules (helpers, the tree sweep, the quick index) start when its
  // runtime loads, and a restart loaded none until the tenant's next request, so a night after a
  // production roll ran nothing. Shortly after boot, load every entitled hosted tenant once.
  // ZENOD_WARM_TENANTS=0 turns it off; =1 turns it on in tests.
  // EPIC-24 M3: ZENOD_REFILE_UNFILED_SINCE=YYYY-MM-DD files once, for the operator's account, every Log entry since
  // that day that is filed nowhere (operator path: set it, roll, read the `[filing-sweep]` line, unset it).
  const refileSince = refileUnfiledSinceFromEnv(env);
  if (agent.name === "zenod" && (env.ZENOD_WARM_TENANTS === "1" || (env.NODE_ENV !== "test" && env.ZENOD_WARM_TENANTS !== "0"))) {
    const warm = setTimeout(() => {
      let loaded = 0;
      const searchable: Runtime[] = [];
      for (const tenantId of new Set(customer.accounts.list().flatMap((account) =>
        account.tenant_id && (account.subscription_status === "active" || account.subscription_status === "past_due" || isOperatorTenant(account.tenant_id))
          ? [account.tenant_id] : []))) {
        try {
          const runtime = runtimes.get(tenantId) ?? runtimes.forTenantStorage(tenantId, storage.forTenant({ id: tenantId }));
          loaded += 1;
          // E24-M7: a tenant that has searched before keeps its index file; warm it below.
          if (existsSync(join(runtime.dataDir, "memory-index.sqlite"))) searchable.push(runtime);
          if (refileSince && isOperatorTenant(tenantId)) scheduleRefileUnfiled(runtime.taskJobQueue, refileSince);
        } catch (error) {
          console.error("[warm] a tenant did not load:", error instanceof Error ? error.message : String(error));
        }
      }
      console.log(`[warm] ${loaded} tenants loaded, their schedules running`);
      // E24-M7: the first memory search after a restart built the index caches and the tree itself
      // (5.6 s on production at 08:44 UTC on 10 Nov). Do it now, one tenant at a time, in the background.
      void (async () => {
        for (const runtime of searchable) {
          try {
            const warmed = await (await runtime.getEngine()).warmMemorySearch?.();
            if (warmed) console.log(`[warm] memory search ready for a tenant in ${warmed.ms} ms (${warmed.rows} rows)`);
          } catch (error) {
            console.warn("[warm] memory search not warmed:", error instanceof Error ? error.message : String(error));
          }
        }
      })();
    }, Number(env.ZENOD_WARM_TENANTS_MS) || 30_000);
    warm.unref();
  }
  // The operator's tenant is the one bound to the customer admin's GitHub login.
  isOperatorTenant = (tenantId) => {
    const admin = options.customerAdmin?.githubLogin.trim().toLowerCase();
    if (!admin) return false;
    return customer.accounts.list().some((account) =>
      account.tenant_id === tenantId &&
      (account.github_login?.toLowerCase() === admin ||
        customer.identities.resolveUser(account.user_id)?.github_login?.toLowerCase() === admin));
  };
  googleDriveOAuthAuthorityForTenant = (tenantId) => {
    const allAccounts = customer.accounts.list();
    const accounts = allAccounts.filter(
      (candidate) => candidate.tenant_id === tenantId,
    );
    if (accounts.length === 0) return { mode: "self-hosted" };
    const account = customer.accounts.resolveForTenantId(tenantId);
    const accountIds = new Set(accounts.map((candidate) => candidate.account_id));
    const userIds = new Set(accounts.map((candidate) => candidate.user_id));
    const activeForOwner = account
      ? customer.accounts.resolveActiveTenantForUser(account.user_id)
      : null;
    const accountCollision = account
      ? allAccounts.some((candidate) =>
          candidate.account_id === account.account_id &&
          (candidate.user_id !== account.user_id ||
            (candidate.tenant_id !== null && candidate.tenant_id !== tenantId)))
      : true;
    if (
      !account ||
      accountIds.size !== 1 ||
      userIds.size !== 1 ||
      accountCollision ||
      activeForOwner?.tenant_id !== tenantId ||
      activeForOwner.account_id !== account.account_id
    ) {
      return { mode: "hosted-managed", credentials: null };
    }
    const entitled = account.subscription_status === "active" ||
      account.subscription_status === "past_due";
    const token = customer.tokenVault.get(account.account_id);
    const tenantRecord = token
      ? tenantStore.resolveTokenHash(hashToken(token))
      : null;
    const synchronousRecord = tenantRecord && typeof tenantRecord === "object" &&
      !("then" in tenantRecord)
      ? tenantRecord
      : null;
    const tenantActive = synchronousRecord?.tenant.id === tenantId &&
      (synchronousRecord.status ?? "active") === "active";
    return {
      mode: "hosted-managed",
      credentials: entitled && tenantActive ? hostedDriveOAuthCredentials : null,
    };
  };
  vaultProviderBindingForTenant = (tenantId) => {
    return customer.accounts.resolveVaultAuthorityForTenantId(tenantId)?.binding ?? null;
  };
  onVaultBindingUpdateForTenant = (tenantId, input) => {
    const account = customer.accounts.resolveVaultAuthorityForTenantId(tenantId)?.account ?? null;
    if (!account || account.vault_provider !== "google_drive") return;
    if (
      input.expectedAuthorizationEpoch !== undefined &&
      (account.vault_authorization_epoch ?? 0) !== input.expectedAuthorizationEpoch
    ) return;
    customer.accounts.upsert(account.session_id, {
      ...(input.status ? { vault_binding_status: input.status } : {}),
      ...(input.folderId ? { vault_drive_folder_id: input.folderId } : {}),
      ...(input.manifestFileId ? { vault_drive_manifest_file_id: input.manifestFileId } : {}),
      vault_binding_updated_at: new Date().toISOString(),
    });
  };
  managedTelegramAdmission = async (tenantId, telegramInput) => {
    const account = customer.accounts.resolveForTenantId(tenantId);
    if (!account?.tenant_id || (account.subscription_status !== "active" && account.subscription_status !== "past_due")) {
      throw new Error("Hosted Telegram tenant is not entitled");
    }
    const runtime = runtimes.get(tenantId) ??
      runtimes.forTenantStorage(tenantId, storage.forTenant({ id: tenantId }));
    let replyText: string;
    try {
      replyText = (await runtime.telegram.processManagedInbound(telegramInput)).replyText;
    } catch (error) {
      console.error(
        `[telegram] managed inbound failed for tenant ${tenantId}:`,
        error instanceof Error ? error.message : String(error),
      );
      replyText = "⚠️ I could not finish processing your message. Please try again later.";
    }
    await runtime.telegram.sendManagedNotice(telegramInput.chatId, replyText);
  };
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.use("*", cloudflareHttpsRedirect());
  // E7-S17: when each signed-in person last used the app (one small write per person every 5 minutes), for the daily
  // tester picture's "logged in in the last 24 h". Customer API calls only; it never blocks or fails a request.
  const testerLastSeen = new TesterLastSeen(storage.dataDir);
  app.use("/api/*", async (c, next) => {
    try {
      if (!c.req.path.startsWith("/api/ops/") && !c.req.path.startsWith("/api/public/") && c.req.path !== "/api/health") {
        const session = readCustomerSession(c, env);
        if (session) testerLastSeen.touch(session.user_id);
      }
    } catch {
      // never break a request for the record
    }
    await next();
  });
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
      `default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https://github.com https://avatars.githubusercontent.com ${SITE_COUNTER_ORIGIN}; connect-src 'self' ${SITE_COUNTER_ORIGIN}`;
    // Native MCP OAuth clients use RFC 8252 loopback redirects such as
    // http://127.0.0.1:<ephemeral-port>. Applying upgrade-insecure-requests to
    // the consent page or its decision response rewrites that browser-only
    // callback to HTTPS and strands the authorization flow. The authorization
    // form also needs to follow redirects to registered HTTPS or loopback
    // callbacks; the OAuth handler still enforces an exact registered URI.
    // Keep every other production route upgraded and limited to the checkout
    // form target while leaving these two routes OAuth-client compatible.
    const isMcpOAuthBrowserRoute =
      c.req.path === "/oauth/authorize" ||
      c.req.path === "/oauth/authorize/decision" ||
      c.req.path === "/oauth/subscribers/decision";
    // E26-S28: the Connect mail sender form posts to /admin/mail/connect, which redirects to
    // Google's consent screen; browsers check form-action on that redirect too, so without
    // Google's origin here the button silently did nothing.
    const isMailSenderRoute = c.req.path === "/admin/mail" || c.req.path === "/admin/mail/connect";
    const formActionPolicy = isMcpOAuthBrowserRoute
      ? "form-action 'self' https: http://127.0.0.1:* http://[::1]:* http://localhost:*"
      : isMailSenderRoute
        ? "form-action 'self' https://accounts.google.com"
        : "form-action 'self' https://checkout.stripe.com";
    const routeContentSecurityPolicy = `${contentSecurityPolicy}; ${formActionPolicy}`;
    c.header(
      "Content-Security-Policy",
      env.NODE_ENV === "production" && !isMcpOAuthBrowserRoute
        ? `${routeContentSecurityPolicy}; upgrade-insecure-requests`
        : routeContentSecurityPolicy,
    );
    if (
      c.req.path.startsWith("/api/") ||
      c.req.path.startsWith("/auth/") ||
      c.req.path.startsWith("/checkout/") ||
      c.req.path.startsWith("/oauth/")
    ) {
      c.header("Cache-Control", "no-store");
    }
    if (env.NODE_ENV === "production") {
      c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
  });
  if (agent.name === "zenod") {
    app.get("/.well-known/atomic-unit-skill.json", (c) =>
      unit.app.fetch(c.req.raw, c.env),
    );
    app.get(ZENOD_SKILL_BUNDLE_PATH, (c) =>
      c.json(zenodSkillBundle(), 200, {
        "Content-Type":
          "application/vnd.zenod.agent-skill+json; charset=utf-8",
      }),
    );
  }
  app.get("/api/health", (c) =>
    c.json({ status: "ok", name: agent.name, version: VERSION, sha: resolvedGitSha(), eventLoop: eventLoopHealth(), background: backgroundProviderHealth(env), credit: { openrouter: openRouterKeyHealth(), anthropic: anthropicCreditHealth(env) } }),
  );
  if (
    agent.name === "zenod" &&
    (zenodPhylax?.config.enabled || hostedChannelsConfigured(env))
  ) {
    mountHostedChannelsCustomerRoutes(app, {
      env,
      ...(zenodPhylax?.config.enabled
        ? { transport: { request: (tenant, action) => zenodPhylax.channels(tenant, action) } }
        : {}),
      routeVisible(c) {
        const session = readCustomerSession(c, env);
        return Boolean(
          session && customer.accounts.resolveForUser(session.user_id),
        );
      },
      async resolveTenant(c) {
        const session = readCustomerSession(c, env);
        if (!session) return null;
        const account = customer.accounts.resolveActiveTenantForUser(session.user_id);
        const downstreamToken = account
          ? customer.tokenVault.get(account.account_id)
          : null;
        const record = downstreamToken
          ? await tenantStore.resolveTokenHash(hashToken(downstreamToken))
          : null;
        if (
          !account?.tenant_id ||
          !downstreamToken ||
          !record ||
          record.tenant.id !== account.tenant_id ||
          (record.status ?? "active") !== "active" ||
          (account.subscription_status !== "active" &&
            account.subscription_status !== "past_due")
        ) return null;
        return zenodPhylax?.config.enabled
          ? zenodPhylax.customerTenant(account, downstreamToken)
          : {
              tenantId: account.tenant_id,
              downstreamToken,
              processingPaused: !isAccountEntitled(account, compedAccountIdsFromEnv(env)),
            };
      },
    });
  } else if (agent.name === "zenod") {
    app.all("/api/channels", (c) => c.json({ error: "not found" }, 404));
    app.all("/api/channels/*", (c) => c.json({ error: "not found" }, 404));
  }
  if (options.customerAdmin) {
    const admin = options.customerAdmin;
    const adminOnly: MiddlewareHandler<{ Bindings: HttpBindings }> = async (c, next) => {
      const session = readCustomerSession(c, env);
      if (!isCustomerAdminSession(session)) {
        return c.req.path.startsWith("/api/")
          ? c.json({ error: "not found" }, 404)
          : c.text("Not Found", 404);
      }
      await next();
    };
    app.use("/admin", adminOnly);
    app.use("/admin/*", adminOnly);
    app.use("/api/admin/*", adminOnly);
    app.use("/api/whatsapp/*", adminOnly);
    app.use("/api/telegram/*", adminOnly);
    app.get("/api/admin/overview", (c) => {
      const accounts = customer.accounts.list()
        .sort((left, right) => right.claimed_at.localeCompare(left.claimed_at));
      const uniqueAccounts = [...new Map(
        accounts.map((account) => [account.account_id, account]),
      ).values()];
      const subscriptions = {
        active: uniqueAccounts.filter((account) => account.subscription_status === "active").length,
        pastDue: uniqueAccounts.filter((account) => account.subscription_status === "past_due").length,
        paused: uniqueAccounts.filter((account) => account.subscription_status === "paused").length,
        canceled: uniqueAccounts.filter((account) => account.subscription_status === "canceled").length,
        pending: uniqueAccounts.filter((account) =>
          account.subscription_status === null || account.subscription_status === "checkout_pending"
        ).length,
      };
      return c.json({
        service: {
          status: "ok",
          name: agent.name,
          version: VERSION,
          sha: resolvedGitSha(),
        },
        signup: { open: env.ZENOD_PUBLIC_PAID_SIGNUP === "1" },
        totals: {
          accounts: uniqueAccounts.length,
          tenantBound: uniqueAccounts.filter((account) => Boolean(account.tenant_id)).length,
          ...subscriptions,
        },
        tenants: uniqueAccounts.map((account) => ({
          accountId: account.account_id,
          githubLogin: account.github_login,
          tenantId: account.tenant_id,
          tier: account.tier,
          subscriptionStatus: account.subscription_status,
          currentPeriodEnd: account.current_period_end,
        })),
        generatedAt: new Date().toISOString(),
      });
    });
    // EPIC-14 S10: this month's AI spend per feature per tenant, against each one's allowance and the
    // limits model. Read straight from each tenant's usage file; no tenant runtime is booted for it.
    app.get("/api/admin/usage", (c) => {
      const now = Date.now();
      const since = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1);
      const allowanceUsd = tenantMonthlyAllowanceFromEnv(env);
      const limits = zenodLimits();
      const seen = new Set<string>();
      const tenants = customer.accounts.list().flatMap((account) => {
        if (!account.tenant_id || seen.has(account.tenant_id)) return [];
        seen.add(account.tenant_id);
        let path: string;
        try {
          path = join(storage.forTenant({ id: account.tenant_id }).rootDir, "usage.sqlite");
        } catch {
          return [];
        }
        const byFeature = readFeatureSpend(path, since);
        const view = usageView({ byFeature: byFeature ?? {}, allowanceUsd, resetsAt: nextUtcMonthlyReset(now) }, limits);
        return [{
          tenantId: account.tenant_id,
          githubLogin: account.github_login,
          readable: byFeature !== null,
          spentUsd: view.spentUsd,
          percentageUsed: view.percentageUsed,
          features: Object.fromEntries(view.features.map((feature) => [feature.id, { spentUsd: feature.spentUsd, state: feature.state }])),
        }];
      }).sort((left, right) => right.spentUsd - left.spentUsd);
      return c.json({
        month: new Date(since).toISOString().slice(0, 7),
        allowanceUsd,
        limits,
        totals: Object.fromEntries(USAGE_FEATURES.map((feature) => [feature, tenants.reduce((sum, tenant) => sum + (tenant.features[feature]?.spentUsd ?? 0), 0)])),
        tenants,
        generatedAt: new Date(now).toISOString(),
      });
    });
    admin.mountRoutes?.(app);
    if (agent.name === "zenod") {
      // EPIC-26 S11: one Google consent for gmail.send as Jordi's Google account (E26-S28: jordi@alpha9.io), given on /admin/mail.
      const mailSender = mailSenderFromEnv(env);
      const mail = mailerFromEnv(env, { dataDir: storage.dataDir });
      const appUrl = (env.CUSTOMER_APP_URL || "https://cloud.zenod.dev").replace(/\/$/, "");
      // EPIC-26 E26-S26: the tester welcome at the WhatsApp link (one message, one thank-you mail), one switch.
      const onboardingMarks = new TesterMarks(storage.dataDir, teamEmailsFromEnv(env));
      const findAccount = (accountId: string) => customer.accounts.list().find((account) => account.account_id === accountId) ?? null;
      const isTester = (account: CustomerAccount) => {
        if (account.fully_discounted && account.free_until) return true;
        const email = account.stripe_email?.trim().toLowerCase() ?? "";
        // E7-S40: the account that redeemed a tester's code is that tester, whatever address it paid with.
        return (testerFlow?.snapshot().testers ?? []).some((tester) => tester.status === "accepted"
          && (tester.redeemedBy === account.account_id || (email !== "" && tester.email.toLowerCase() === email)));
      };
      // E40-S151: who counts as a tester in the reads below. A tester on an extended free month has no discount left, so
      // isTester alone misses them; it stays as it is because the tester mails choose their readers with it.
      const countsAsTester = (account: CustomerAccount) => onTesterPass(account) || isTester(account);
      const isTest = (account: CustomerAccount) => {
        const email = accountEmail(account);
        return Boolean(email && onboardingMarks.isTest(email));
      };
      // E7-S40: the address and name a tester mail uses, each with where it came from (testerFacts.ts). The Google
      // sign-in name is kept on the account; an account from before that is filled once from the identity store, only
      // when every identity of the user is Google (a GitHub sign-in would have overwritten the display name).
      const withSigninName = (input: CustomerAccount): CustomerAccount => {
        if (!input.user_id) return input;
        let account = input;
        const snapshot = customer.identities.snapshot();
        const ids = snapshot.identities.filter((identity) => identity.user_id === account.user_id);
        // E7-S40 (Jordi's "Yes: Zenod fixes sign-up next"): the person's one address, kept once: their Google sign-in
        // address (verified), else the address the account was made with at sign-in; never the one typed at checkout.
        if (account.contact_email === undefined) {
          const google = ids.find((identity) => identity.provider === "google" && identity.email_verified && identity.email);
          const github = ids.find((identity) => identity.provider === "github" && identity.email);
          const [email, from] = google ? [google.email!, CONTACT_FROM_GOOGLE]
            : account.github_email ? [account.github_email, CONTACT_FROM_SIGNIN]
            : github ? [github.email!, CONTACT_FROM_GITHUB] : [null, null];
          if (email && from) {
            try {
              customer.accounts.keepContactEmail(account.user_id, email, from);
            } catch (error) {
              console.warn("[tester-facts] could not keep the address:", error instanceof Error ? error.message : error);
            }
            account = { ...account, contact_email: email, contact_email_from: from };
          }
        }
        if (account.signin_name !== undefined) return account;
        if (!ids.length || ids.some((identity) => identity.provider !== "google")) return account;
        const user = snapshot.users.find((entry) => entry.user_id === account.user_id);
        const name = signinNameFromDisplay(user?.display_name, ids[0]!.email);
        try {
          customer.accounts.keepSigninName(account.user_id, name, NAME_FROM_GOOGLE);
        } catch (error) {
          console.warn("[tester-facts] could not keep the sign-in name:", error instanceof Error ? error.message : error);
        }
        return { ...account, signin_name: name, signin_name_from: name ? NAME_FROM_GOOGLE : `${NAME_FROM_GOOGLE}: no name given` };
      };
      const testerFacts = (account: CustomerAccount): PersonFacts => personFacts(
        withSigninName(account),
        applicationNameByCode(account.account_id, testerFlow?.snapshot().testers ?? [], readApplications(storage.dataDir) as ApplicationRecord[]),
      );
      const onboarding = new TesterOnboarding({
        dataDir: storage.dataDir,
        envMode: parseOnboardingMode(env.ZENOD_TESTER_ONBOARDING) ?? "off",
        sendMail: mail,
        account: findAccount,
        isTester,
        isTest,
        facts: testerFacts,
        // E7-S10: the thank-you carries the tester's own voice feedback link (E7-S9) once the link timer made it.
        feedbackLink: (accountId) => readTesterFeedback(storage.dataDir)[accountId]?.url ?? null,
        whatsappState: (accountId) => zenodPhylax?.whatsappState(accountId) ?? Promise.resolve(null),
        sendWelcome: (account, operationId) => zenodPhylax?.sendTesterWelcome(account, operationId) ?? Promise.resolve("skipped"),
      });
      testerOnboarding = onboarding;
      zenodPhylax?.setWhatsAppWelcome((accountId) => onboarding.whatsappWelcome(accountId));
      onboarding.start();
      app.get("/api/ops/testers/onboarding", (c) => {
        if (!bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN)) return c.json({ error: "not found" }, 404);
        return c.json(onboarding.status());
      });
      app.post("/api/ops/testers/onboarding", async (c) => {
        if (!bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN)) return c.json({ error: "not found" }, 404);
        const body = await c.req.json<{ mode?: unknown; by?: unknown }>().catch(() => null);
        const mode = parseOnboardingMode(body?.mode);
        if (!mode) return c.json({ error: `mode must be one of ${TESTER_ONBOARDING_MODES.join(", ")}` }, 400);
        onboarding.setMode(mode, typeof body?.by === "string" && body.by.trim() ? `ops: ${body.by.trim()}` : "ops");
        return c.json(onboarding.status());
      });
      // E26-S28 it3 (Delivery Manager 2026-11-15): the thank-you mail goes from Jordi's mailbox through the team's Gmail connection.
      mountTesterMailQueueRoutes(app, {
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        onboarding,
      });
      // E26-S31: where each tester's WhatsApp setup stands, for the team's stuck-sign-up check.
      const testerSetups = {
        accounts: () => customer.accounts.list(),
        isTester,
        isTest,
        setup: (accountId: string) => zenodPhylax?.whatsappSetup(accountId) ?? Promise.resolve(null),
      };
      mountTesterFactsRoute(app, {
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        accounts: () => customer.accounts.list(),
        isTester,
        isTest,
        facts: testerFacts,
        vaultSet: (account) => vaultState(account).set,
      });
      mountTesterWhatsAppSetupRoute(app, {
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        ...testerSetups,
      });
      // E7-S17: the facts behind the daily tester picture (vault, WhatsApp, notes, memories, last seen), masked.
      mountTesterProgressRoute(app, {
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        ...testerSetups,
        isTester: countsAsTester,
        counts: (tenantId, sinceMs) => tenantJobCounts(join(storage.dataDir, tenantId, "tasks.sqlite"), tenantId, sinceMs),
        seenAt: (userId) => testerLastSeen.seenAt(userId),
        seenSince: () => testerLastSeen.since(),
        // E7-S31: MCP connected = the chassis' first OAuth sign-in to this tenant, or a personal MCP token used, whichever came first.
        mcpSignIn: (accountId, tenantId) => {
          const oauth = oauthStore.firstSignInForTenant(tenantId);
          const used = customer.mcpTokens.list(accountId)
            .filter((record) => record.tenantId === tenantId && record.lastUsedAt !== null)
            .map((record) => record.lastUsedAt as number)
            .sort((a, b) => a - b)[0];
          if (oauth && (used === undefined || oauth.createdAt <= used)) return { via: "oauth", at: oauth.createdAt };
          return used === undefined ? null : { via: "token", at: used };
        },
        mcpReads: (tenantId) => tenantMcpReads(join(storage.dataDir, "usage.sqlite"), tenantId),
        // E7-S27: the link welcome (the earlier of the two) or the first-note message, whichever reached this account.
        welcomeSentAt: (accountId) => onboarding.welcomeSentAt(accountId) ?? testerFirstNoteNudge?.sentAt(accountId) ?? null,
      });
      // E7-S56: the memories saved in the last 24 hours on every real account (testers, paying, team; test accounts left
      // out), split by who saved them, for the team's key-result check; counts only.
      mountMemoriesDayRoute(app, {
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        accounts: () => customer.accounts.list(),
        kind: (account) => {
          const email = accountEmail(account);
          return email ? onboardingMarks.kind(email) : "real";
        },
        isTester: countsAsTester,
        counts: (tenantId, sinceMs) => tenantJobCounts(join(storage.dataDir, tenantId, "tasks.sqlite"), tenantId, sinceMs),
      });
      // E7-S9: each tester's own voice feedback link, made on the team console by a vps3 timer and kept here; the app
      // shows it as one "Tell us what you think" entry to testers only.
      mountTesterFeedbackRoutes(app, {
        dataDir: storage.dataDir,
        accounts: () => customer.accounts.list(),
        isTester,
        isTest,
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        sessionAccount: (c) => {
          const session = readCustomerSession(c, env);
          return session ? customer.accounts.resolveActiveTenantForUser(session.user_id) : null;
        },
        facts: testerFacts,
      });
      // E26-S32 (Jordi's yes on E26-A17): one email the day after sign-up when WhatsApp is still not linked, sent by the
      // thank-you timer through the team's Gmail connection; once per tester, off with mode "off".
      mountTesterWhatsAppNudgeRoutes(app, {
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        nudge: new TesterWhatsAppNudge({
          dataDir: storage.dataDir,
          envMode: parseNudgeMode(env.ZENOD_TESTER_NUDGE) ?? "on",
          facts: testerFacts,
          ...testerSetups,
        }),
      });
      // E7-S28 (Jordi's approval on E7-A36, 22 Nov): his own setup email to a tester who signed up 48 hours ago or more and
      // has done nothing (no notes place, no WhatsApp), once per tester, sent by the same timer; off with mode "off".
      mountTesterSetupEmailRoutes(app, {
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        setupEmail: new TesterSetupEmail({
          dataDir: storage.dataDir,
          envMode: parseSetupEmailMode(env.ZENOD_TESTER_SETUP_EMAIL) ?? "on",
          ...testerSetups,
        }),
      });
      // E7-S26: one WhatsApp message from Zenod's own number to a tester whose WhatsApp code handshake finished 48 hours ago,
      // with storage set up and nothing sent since, once per tester (Jordi's terms, E7-A37). Off until the ops route (or the env) switches it on.
      const firstNoteNudge = new TesterFirstNoteNudge({
        dataDir: storage.dataDir,
        envMode: parseFirstNoteNudgeMode(env.ZENOD_TESTER_FIRST_NOTE_NUDGE) ?? "off",
        ...testerSetups,
        linkedAt: (accountId) => onboarding.linkedAt(accountId),
        noteCount: (tenantId) => {
          const counts = tenantJobCounts(join(storage.dataDir, tenantId, "tasks.sqlite"), tenantId, 0);
          return counts.whatsappNotes + counts.memoriesSaved;
        },
        send: (account, operationId) => zenodPhylax?.sendFirstNoteNudge(account, operationId) ?? Promise.resolve("skipped"),
      });
      testerFirstNoteNudge = firstNoteNudge;
      firstNoteNudge.start();
      mountTesterFirstNoteNudgeRoutes(app, {
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        nudge: firstNoteNudge,
      });
      // E26-S33 (zenod-social's EPIC-6-A4, Jordi approved 15 Nov): the welcome email with the video and five things to
      // try, once per tester when the free sign-up is finished, sent first by the same timer; off with mode "off".
      mountTesterSignupWelcomeRoutes(app, {
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        welcome: new TesterSignupWelcome({
          dataDir: storage.dataDir,
          envMode: parseSignupWelcomeMode(env.ZENOD_TESTER_SIGNUP_WELCOME) ?? "on",
          ...testerSetups,
        }),
      });
      // E7-S48 (Jordi's Yes on E7-S47, 28 Nov): the new tester welcome once to a named, already linked tester; no email.
      mountTesterWelcomeOnceRoutes(app, {
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        welcome: new TesterWelcomeOnce({
          dataDir: storage.dataDir,
          accounts: () => customer.accounts.list(),
          isTester,
          whatsappState: (accountId) => zenodPhylax?.whatsappState(accountId) ?? Promise.resolve(null),
          send: (account, operationId) => zenodPhylax?.sendTesterWelcomeOnce(account, operationId) ?? Promise.resolve({ result: "skipped" as const }),
        }),
      });
      app.post("/api/ops/testers/onboarding/test-send", async (c) => {
        if (!bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN)) return c.json({ error: "not found" }, 404);
        const body = await c.req.json<{ email?: unknown; accountId?: unknown }>().catch(() => null);
        const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
        const accountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
        const matches = accountId
          ? customer.accounts.list().filter((entry) => entry.account_id === accountId)
          : email
            ? customer.accounts.list().filter((entry) => accountEmail(entry)?.toLowerCase() === email
              || entry.github_email?.trim().toLowerCase() === email)
            : [];
        // One person can hold two accounts with one email: the welcome goes to the one whose WhatsApp is linked.
        let account = matches[0] ?? null;
        if (matches.length > 1) {
          for (const entry of matches) {
            if ((await (zenodPhylax?.whatsappState(entry.account_id) ?? Promise.resolve(null))) === "verified") {
              account = entry;
              break;
            }
          }
        }
        if (!account) return c.json({ error: "no account with that email" }, 404);
        return c.json(await onboarding.testSend(account));
      });
      mountMailSenderRoutes(app, {
        isAdmin: (c) => isCustomerAdminSession(readCustomerSession(c, env)),
        isOps: (c) => bearerMatches(c.req.header("authorization"), env.ZENOD_TESTER_OPS_TOKEN),
        store: new MailGrantStore(storage.dataDir, env.CHASSIS_VAULT_MASTER_KEY),
        client: googleMailClientFromEnv(env),
        sender: mailSender,
        preview: () => testerMail("tester@example.com", `${appUrl}/join?code=ZT-EXAMPLE`, new Date(Date.now() + 30 * 86400 * 1000)
          .toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })),
        send: async (message) => {
          if (!mail) throw new Error("Zenod has no mail sender");
          await mail(message);
        },
        onConnected: () => {
          void testerOnboarding?.thanks.process();
          void testerFlow?.process();
          void welcomeMailer?.process();
          void offerMailer?.process();
        },
        welcomeOn: env.ZENOD_WELCOME_MAIL === "1",
        onboarding: {
          status: () => onboarding.status(),
          setMode: (mode: TesterOnboardingMode) => onboarding.setMode(mode, "Jordi on /admin/mail"),
          preview: () => testerThanksMail("tester@example.com", "Ana", undefined, "https://signup.alpha9.io/api/public/feedback/example-link"),
        },
        ...(cloudflareMailConfigured(env) ? { provider: "cloudflare" as const } : {}),
        secure: env.NODE_ENV === "production",
      });
    }
    if (options.webDist) {
      app.get("/admin", serveStatic({
        root: options.webDist,
        path: "index.html",
        onFound: (_path, c) => c.header("Cache-Control", "no-cache, no-store, must-revalidate"),
      }));
    }
  }
  // agent_team E42-S22: Sign in with Zenod (voice-note grant) and /api/subscribers/v1. Mounted first: it claims only
  // /oauth/authorize with a voice_notes.* scope, zvc_ codes, zvn_ tokens and its own paths; all else falls through.
  const subscriberApi = mountSubscriberApi(app, {
    enabled: () => subscribersEnabled(env),
    dataDir: storage.dataDir,
    env,
    getClient: (clientId) => oauthStore.getClient(clientId),
    signInUrl: (returnTo) => `/auth/mcp/signin?return_to=${encodeURIComponent(returnTo)}`,
    identity(c) {
      const session = readCustomerSession(c, env);
      if (!session) return null;
      const principal = customer.principalForSession(session);
      const account = customer.accounts.resolveActiveTenantForUser(session.user_id);
      if (!account?.tenant_id || !(isOperatorTenant(account.tenant_id) ||
        account.subscription_status === "active" || account.subscription_status === "past_due")) {
        return c.text("Your Zenod account does not have an active workspace. Open your Zenod account to check access, then connect again.", 403);
      }
      return {
        userId: session.user_id,
        name: principal.display_name || session.display_name || null,
        email: principal.email,
        provider: session.provider,
        tenantId: account.tenant_id,
      };
    },
    runtimeForTenant(tenantId) {
      const account = customer.accounts.resolveForTenantId(tenantId);
      if (!account || !(isOperatorTenant(tenantId) ||
        account.subscription_status === "active" || account.subscription_status === "past_due")) return null;
      return runtimes.get(tenantId) ?? runtimes.forTenantStorage(tenantId, storage.forTenant({ id: tenantId }));
    },
  });
  app.route("/", customer.app);
  // EPIC-26 S5 round 3: a tester's free month ends at its end unless the team gives one more month.
  let testerMonthEnd: TesterMonthEnd | null = null;
  let offerMailer: ReturnType<typeof offerMailerFromEnv> | null = null;
  const monthEndStripe = customer.stripe as unknown as Partial<MonthEndStripe> | null;
  if (
    agent.name === "zenod" &&
    env.ZENOD_TESTER_MONTH_END !== "0" &&
    typeof monthEndStripe?.subscriptions?.update === "function" &&
    typeof monthEndStripe?.invoices?.createPreview === "function"
  ) {
    // EPIC-26 S13: the end-of-test offer email, queued when a free month is set to end (off until E26-A6).
    const offers = offerMailerFromEnv(storage.dataDir, env);
    offerMailer = offers;
    offers.start();
    const offerAppUrl = (env.CUSTOMER_APP_URL || "https://cloud.zenod.dev").replace(/\/$/, "");
    testerMonthEnd = new TesterMonthEnd({
      stripe: monthEndStripe as MonthEndStripe,
      // E26-S29: free until the tester's first N memories are saved, no time limit.
      freeMemories: testerFreeMemories(env),
      onFreeTimeEnding: (account, freeEndsMs) => {
        if (!account.accountId) return;
        offers.queue(`${account.subscriptionId}:${freeEndsMs}`, account.email, {
          free_ends_ms: String(freeEndsMs),
          free_memories: String(testerFreeMemories(env)),
          pay_url: signedOfferUrl(offerAppUrl, account.accountId, freeEndsMs + OFFER_LINK_TTL_MS, customerLinkSecret(env)),
        });
      },
      accounts: () =>
        customer.accounts.list().flatMap((account) =>
          account.stripe_subscription_id && account.subscription_status !== "checkout_pending"
            ? [{
                subscriptionId: account.stripe_subscription_id,
                tenantId: account.tenant_id ?? null,
                who: accountEmail(account) || account.github_login || account.tenant_slug || "a tester",
                accountId: account.account_id,
                // E7-S40: every later mail reads the person's one kept address, never the one typed at checkout first.
                email: accountEmail(account),
                savedMemories: () => tenantSavedMemories(storage.dataDir, account.tenant_id ?? null),
                usage: async () => {
                  const usage = await customer.usageForAccount(account);
                  return {
                    spendUsd: usage.monthSpendUsd ?? null,
                    allowanceUsd: usage.allowanceUsd ?? null,
                    percentUsed: usage.percentageUsed,
                  };
                },
              }]
            : []),
      lastUsed: (tenantId) => lastUsedFromTenantData(storage.dataDir, tenantId),
    });
    testerMonthEnd.start();
  }
  // EPIC-26 S2: after an application, acceptance, a code and the email with the personal link.
  let testerFlow: TesterFlow | null = null;
  if (agent.name === "zenod") {
    const marks = new TesterMarks(storage.dataDir, teamEmailsFromEnv(env));
    // EPIC-23 U7: our own test applications never take one of the testers' places.
    testerFlow = testerFlowFromEnv(storage.dataDir, env, customer.stripe, (email) => marks.isTest(email));
    // EPIC-26 S7: the funnel as counts only, for zenod-social and the console; our own tests left out.
    const flow = testerFlow;
    const comped = compedAccountIdsFromEnv(env);
    // E7-S25: who has a verified WhatsApp link now, read from Phylax every 5 minutes for the counts.
    const linkCache = zenodPhylax
      ? new WhatsAppLinkCache(
          () => customer.accounts.list().filter((a) => a.checkout_completed_at && !comped.has(a.account_id)).map((a) => a.account_id),
          (accountId) => zenodPhylax.whatsappState(accountId),
          isWhatsAppLinked,
        )
      : null;
    const counts = new PublicCounts(storage.dataDir, {
      applications: () => readApplications(storage.dataDir),
      testers: () => flow.snapshot().testers,
      accounts: () => customer.accounts.list(),
      comped,
      savesSince: (tenantId, sinceMs) => tenantSavesSince(join(storage.dataDir, tenantId, "tasks.sqlite"), tenantId, sinceMs),
      whatsappSaves: (tenantId) => tenantWhatsAppSaves(join(storage.dataDir, tenantId, "tasks.sqlite"), tenantId),
      // E7-S24: the monthly caps a tester is held to (the credit cap on Anthropic calls, the paid allowance on the
      // rest; the paid allowance alone when the tenant is not on the credit) and their spend, read only.
      caps: (tenantId) => {
        const caps: TenantCap[] = [];
        const credit = creditRouteFor(creditRouteFromEnv(env), tenantId);
        const allowance = tenantMonthlyAllowanceFromEnv(env);
        if (credit) caps.push({ usd: credit.monthlyUsd, only: { only: CREDIT_PROVIDER } });
        if (allowance) caps.push({ usd: allowance, ...(credit ? { only: { except: CREDIT_PROVIDER } } : {}) });
        return caps;
      },
      spendBetween: (tenantId, fromMs, toMs, only) => tenantSpendBetween(join(storage.dataDir, tenantId, "usage.sqlite"), fromMs, toMs, only),
      // E7-S9: filed voice feedback notes per tester link (kept by the vps3 feedback timer).
      feedbackNotes: (accountId) => readTesterFeedback(storage.dataDir)[accountId] ?? null,
      ...(linkCache ? { whatsappLinked: (accountId: string) => linkCache.has(accountId) } : {}),
      isTest: (contact, use) => marks.isTest(contact, use),
    });
    // E26-S29: the zenod.dev/testers page reads N from here, so it always matches the setting.
    mountTesterOffer(app, testerFreeMemories(env));
    mountTesterFlowRoutes(app, testerFlow, {
      ...(options.customerAdmin ? { isAdmin: (c) => isCustomerAdminSession(readCustomerSession(c, env)) } : {}),
      opsToken: env.ZENOD_TESTER_OPS_TOKEN,
      stripe: customer.stripe ?? null,
      // S7 round 2: the counts and every application with its email, on the operator's page only.
      admin: { counts: () => counts.refresh(), applications: () => readApplications(storage.dataDir), marks, freeTime: () => testerMonthEnd },
    });
    testerFlow.start();
    mountTesterApplications(app, { dataDir: storage.dataDir, clientAddress, flow: testerFlow });
    mountPublicCounts(app, counts);
    linkCache?.start();
    counts.start();
    // The first reading of the links finishes a moment after start: count again once it has, so the first answer is right.
    void linkCache?.refresh().then(() => counts.refresh()).catch(() => undefined);
    // E26-S21: who applied, from where and how far they got, for the team console only (token-gated).
    mountTesterApplicants(app, {
      token: env.ZENOD_APPLICANTS_READ_TOKEN,
      sources: {
        applications: () => readApplications(storage.dataDir),
        testers: () => flow.snapshot().testers,
        accounts: () => customer.accounts.list(),
        signInEmails: signInEmailsByUser(() => customer.identities.snapshot().identities),
        comped,
        firstSave: (tenantId) => tenantFirstSave(join(storage.dataDir, tenantId, "tasks.sqlite")),
        ...(zenodPhylax ? { whatsapp: cachedWhatsAppState((accountId) => zenodPhylax.whatsappState(accountId)) } : {}),
        isTest: (contact, use) => marks.isTest(contact, use),
      },
    });
  }
  // EPIC-24 M2: the cloud app reports its own errors (class, route, status only) for the health page.
  if (agent.name === "zenod") mountClientErrorReports(app, { clientAddress });
  // Consent needs the original browser session; the API bridge below deliberately
  // strips cookies. Mount discovery and OAuth before any SPA catch-all as well.
  app.all("/oauth/*", (c) => unit.app.fetch(c.req.raw, c.env));
  app.get("/.well-known/oauth-protected-resource", (c) => unit.app.fetch(c.req.raw, c.env));
  app.get("/.well-known/oauth-protected-resource/*", (c) => unit.app.fetch(c.req.raw, c.env));
  app.get("/.well-known/oauth-authorization-server", (c) => unit.app.fetch(c.req.raw, c.env));
  app.get("/.well-known/oauth-authorization-server/*", (c) => unit.app.fetch(c.req.raw, c.env));
  const publicSiteHost = (options.customerProduct ?? options.customer?.product)?.defaultDomain;
  mountStaticSurfaces(app, {
    webDist: options.webDist,
    siteDist: options.siteDist,
    ...(publicSiteHost ? { publicSiteHost: new URL(publicSiteHost).hostname } : {}),
  });
  app.all("*", async (c) => {
    const session = readCustomerSession(c, env);
    const authorization = c.req.header("authorization");
    const directToken = authorization?.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length).trim()
      : null;
    const pathToken = c.req.path.startsWith("/mcp/")
      ? decodeURIComponent(c.req.path.slice("/mcp/".length).split("/")[0] ?? "")
      : null;
    // Static MCP tokens are accepted only as `Authorization: Bearer` on /mcp: never
    // in a URL path, and never on /api or any other surface. Repeated failures from
    // one client are throttled before any lookup happens.
    const presentsMcpToken = isMcpToken(directToken) || isMcpToken(pathToken);
    const failureKey = presentsMcpToken ? clientAddress(c) : "";
    if (presentsMcpToken && mcpTokenFailures.isBlocked(failureKey)) {
      c.header("Retry-After", String(mcpTokenFailures.retryAfterSeconds(failureKey)));
      return c.json({ error: "too_many_attempts" }, 429);
    }
    if (isMcpToken(pathToken) || (isMcpToken(directToken) && c.req.path !== "/mcp")) {
      mcpTokenFailures.recordFailure(failureKey);
      return c.json({ error: "unauthorized" }, 401);
    }
    let bearerRecord = directToken
      ? await tenantOrMcpTokenStore.resolveTokenHash(hashToken(directToken))
      : null;
    // An unknown or revoked token falls through to the unit, which answers with the
    // unchanged 401 + OAuth WWW-Authenticate challenge.
    if (isMcpToken(directToken) && !bearerRecord) mcpTokenFailures.recordFailure(failureKey);
    // OAuth clients must pass through the same hosted entitlement, capability and
    // usage controls as manually configured clients. Resolve the current account
    // binding rather than relying only on the tenant snapshot in an OAuth grant.
    if (!bearerRecord && directToken) {
      const grant = oauthStore.resolveOAuthAccessToken(directToken);
      const account = grant ? customer.accounts.resolveForTenantId(grant.tenant.id) : null;
      if (account) {
        const token = customer.tokenVault.get(account.account_id);
        const record = token ? await tenantStore.resolveTokenHash(hashToken(token)) : null;
        const expiresAt = record?.expiresAt == null ? Infinity : new Date(record.expiresAt).getTime();
        if (
          !record || record.profile?.trim() || record.tenant.id !== grant!.tenant.id ||
          (record.status ?? "active") !== "active" || !(expiresAt > Date.now()) ||
          (account.subscription_status !== "active" && account.subscription_status !== "past_due")
        ) return c.json({ error: "unauthorized" }, 401);
        bearerRecord = record;
      }
    }
    const pathRecord = pathToken
      ? await tenantStore.resolveTokenHash(hashToken(pathToken))
      : null;
    const credentialMismatch = Boolean(
      bearerRecord && pathRecord && bearerRecord.tenant.id !== pathRecord.tenant.id,
    );
    const directRecord = bearerRecord ?? pathRecord;
    const isCustomerAdmin = isCustomerAdminSession(session);
    const hostedAccount = !isCustomerAdmin && session
      ? customer.accounts.resolveForUser(session.user_id)
      : directRecord
        ? customer.accounts.resolveForTenantId(directRecord.tenant.id)
        : null;
    const capabilityViolation = hostedAccount
      ? hostedCapabilityViolation(c.req.method, c.req.path)
      : null;
    const managedSettingsBodyViolation = hostedAccount
      ? await hostedSettingsBodyViolation(c.req.raw)
      : false;
    const hostedMcpReadViolation = hostedAccount &&
      c.req.method === "POST" &&
      (c.req.path === "/mcp" || c.req.path.startsWith("/mcp/"))
      ? hostedSensitiveMcpRead(new Uint8Array(await c.req.raw.clone().arrayBuffer()))
      : false;
    if (capabilityViolation || managedSettingsBodyViolation || hostedMcpReadViolation) {
      return c.json({
        error: "forbidden",
        capability: capabilityViolation ?? (hostedMcpReadViolation ? "raw_usage" : "managed_settings"),
      }, 403);
    }
    let downstreamRequest = c.req.raw;
    if (!session && c.req.header(SUBSCRIBER_ACTOR_HEADER)) {
      const stripped = new Headers(c.req.raw.headers);
      stripped.delete(SUBSCRIBER_ACTOR_HEADER);
      downstreamRequest = new Request(c.req.raw, { headers: stripped });
    }
    let admissionAccount = directRecord && !credentialMismatch && (directRecord.status ?? "active") === "active"
      ? customer.accounts.resolveForTenantId(directRecord.tenant.id)
      : null;
    if (session) {
      const forbidden =
        c.req.path === "/api/tenants" ||
        c.req.path.startsWith("/api/tenants/") ||
        c.req.path === "/api/exec" ||
        c.req.path.startsWith("/api/exec/") ||
        c.req.path.startsWith("/api/executions") ||
        c.req.path.startsWith("/api/executor") ||
        c.req.path.startsWith("/api/journeys") ||
        c.req.path.startsWith("/api/journey-steps") ||
        c.req.path.startsWith("/api/tasks") ||
        c.req.path === "/api/lane-secret" ||
        c.req.path.startsWith("/mcp") ||
        c.req.path === "/internal" ||
        c.req.path.startsWith("/internal/");
      if (forbidden) return c.json({ error: "forbidden" }, 403);

      const headers = new Headers(c.req.raw.headers);
      headers.delete("cookie");
      // The signed-in person, for the Subscribers card ("added by …"); a label only, never an authority.
      headers.delete(SUBSCRIBER_ACTOR_HEADER);
      try {
        const actorPrincipal = customer.principalForSession(session);
        headers.set(SUBSCRIBER_ACTOR_HEADER, JSON.stringify({
          name: actorPrincipal.display_name || session.display_name || null,
          email: actorPrincipal.email,
        }));
      } catch {
        // no label; the card then shows the date only
      }
      if (c.req.path.startsWith("/api/")) {
        const account = customer.accounts.resolveActiveTenantForUser(session.user_id);
        const token = account ? customer.tokenVault.get(account.account_id) : null;
        const record = token ? await tenantStore.resolveTokenHash(hashToken(token)) : null;
        if (
          !account?.tenant_id ||
          !token ||
          !record ||
          record.tenant.id !== account.tenant_id ||
          (record.status ?? "active") !== "active"
        ) {
          return c.json({ error: "unauthorized" }, 401);
        }
        headers.set("authorization", `Bearer ${token}`);
      }
      downstreamRequest = new Request(c.req.raw, { headers });
      admissionAccount = customer.accounts.resolveActiveTenantForUser(session.user_id);
    }
    const response = await unit.app.fetch(downstreamRequest, c.env);
    const hostedDriveAuthority = admissionAccount?.tenant_id
      ? runtimes.get(admissionAccount.tenant_id)?.settings.googleDriveOAuthAuthority()
      : undefined;
    const hostedDriveAllowed = hostedDriveAuthority?.mode === "hosted-managed" &&
      hostedDriveAuthority.credentials !== null;
    const canonicalDirectToken = session && hostedAccount
      ? customer.tokenVault.get(hostedAccount.account_id)
      : null;
    return hostedAccount &&
      (c.req.method === "GET" || (c.req.method === "PUT" && c.req.path === "/api/settings"))
      ? projectHostedCustomerResponse(c.req.path, response, hostedDriveAllowed, canonicalDirectToken)
      : response;
  });
  return {
    ...unit,
    app,
    runtimes,
    storage,
    tenantStore,
    customerAccounts: customer.accounts,
    customerIdentities: customer.identities,
    customerTokenVault: customer.tokenVault,
    customerMcpTokens: customer.mcpTokens,
    zenodPhylax,
    async close() {
      const failures: unknown[] = [];
      phylaxRefreshStopped = true;
      if (phylaxRefreshTimer) clearTimeout(phylaxRefreshTimer);
      if (phylaxRefreshRun) {
        try {
          await phylaxRefreshRun;
        } catch (error) {
          failures.push(error);
        }
      }
      for (
        const result of await Promise.allSettled([
          Promise.resolve().then(() => options.customerAdmin?.close?.()),
          Promise.resolve().then(() => {
          }),
          Promise.resolve().then(() => testerFlow?.stop()),
          Promise.resolve().then(() => welcomeMailer?.stop()),
          Promise.resolve().then(() => testerMonthEnd?.stop()),
          Promise.resolve().then(() => offerMailer?.stop()),
          Promise.resolve().then(() => testerOnboarding?.stop()),
          Promise.resolve().then(() => testerFirstNoteNudge?.stop()),
          Promise.resolve().then(() => customer.close()),
          Promise.resolve().then(() => subscriberApi.close()),
          Promise.resolve().then(() => zenodPhylax?.close()),
          runtimes.close(),
        ])
      ) {
        if (result.status === "rejected") failures.push(result.reason);
      }
      if ("close" in tenantStore && typeof tenantStore.close === "function") {
        try {
          tenantStore.close();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length > 0) throw new AggregateError(failures, "Unit shutdown failed");
    },
  };
}

/** EPIC-24 M3: the day the unfiled-entry sweep starts from, or null when unset or not a YYYY-MM-DD date. */
export function refileUnfiledSinceFromEnv(env: NodeJS.ProcessEnv): string | null {
  const value = env.ZENOD_REFILE_UNFILED_SINCE?.trim();
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    console.warn("[filing-sweep] ZENOD_REFILE_UNFILED_SINCE is not a YYYY-MM-DD date; not run");
    return null;
  }
  return value;
}

/** After the start check (30 s) has recovered any interrupted filing, run the sweep once. */
function scheduleRefileUnfiled(queue: { refileUnfiled(since: string): Promise<unknown> }, since: string, delayMs = 60_000): void {
  const timer = setTimeout(() => {
    queue.refileUnfiled(since).catch((error) => console.error("[filing-sweep] failed:", error instanceof Error ? error.message : String(error)));
  }, delayMs);
  timer.unref?.();
}
