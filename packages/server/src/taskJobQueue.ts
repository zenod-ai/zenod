import {
  LlmAllowanceExceededError,
  VaultPublicationError,
  isLlmAllowanceExceededError,
  stopSlicedWork,
  type BrainEngine,
  type Reply,
  type StoreResult,
} from "zenod";
import { recoverInterruptedFiling } from "./vaultRecovery.js";
import { opsAlert } from "./opsAlert.js";
import { aiAllowanceArchivedMediaMessage } from "./customerMetering.js";
import { withFeature, type UsageFeature } from "./limits.js";
import { archiveRawArtifact, type ArtifactArchiveHandle } from "./artifactArchive.js";
import { driveClientFromSettings } from "./drive.js";
import { extractArtifact, isExtractableArtifactMimeType } from "./artifactExtraction.js";
import type { Settings } from "./settings.js";
import { assertDurableStoreReceipt, assertDurableWorkReceipt } from "./durableReceipt.js";
import {
  TASK_JOB_LEASE_MS,
  type MediaIngestReceipt,
  type TaskJob,
  type TaskJobInput,
  type TaskJobKind,
  type TaskJobResult,
  type TaskJobStore,
  type TreeSweepJobResult,
} from "./taskJobStore.js";
import type { EntryStoredListener } from "./subscribers.js";
import { isAudioMimeType, transcribeAudio } from "./transcribe.js";

const VAULT_RECOVERY_COOLDOWN_MS = 5 * 60_000;
/** EPIC-24 M2: a save (store or media_ingest) still queued or running this long after it arrived is stuck. */
export const STUCK_SAVE_MS = 15 * 60_000;
const STUCK_SAVE_CHECK_MS = 5 * 60_000;

/**
 * Background worker that drains durable jobs independently from HTTP requests.
 * Agentic/capture work remains serial by design: each turn runs a
 * multi-minute LLM loop and the vault is a single serialized writer, so running
 * them concurrently only contends the write queue and hammers the provider —
 * the durable queue lets fan-out callers enqueue freely and poll for results
 * instead of holding a connection open until the (proxy/client) timeout.
 * Conversational chat has one separate lane so a slow Drive archive or image
 * extraction cannot make an unrelated user message appear unanswered. A
 * restart marks in-flight jobs interrupted (see TaskJobStore).
 */
/**
 * The memory desk's part of the queue (EPIC-14 S3), set by the tenant runtime: run a desk job,
 * report one that failed, and look at a capture from a chat channel ("run it?" in the inbox).
 */
export interface TaskJobDeskHooks {
  run(job: TaskJob, engine: BrainEngine, assertActive: () => void): Promise<TaskJobResult>;
  failed(job: TaskJob, error: string): void;
  afterCapture?(job: TaskJob): void;
}

/**
 * EPIC-20 A1: a typed WhatsApp message gets the cloud chat's brain (decide, checked answer, desk
 * job to the inbox) instead of the old engine.chat loop. Set by the tenant runtime.
 */
export type TaskJobChannelBrain = (job: TaskJob, engine: BrainEngine) => Promise<Reply>;

/**
 * EPIC-24 M35: every queue in this process, so the shutdown (one SIGTERM for all tenants' runtimes) can stop them
 * taking jobs the moment it starts and hand their running filing jobs back before Swarm's grace runs out.
 */
const liveQueues = new Set<TaskJobQueue>();

/** SIGTERM: no queue claims another job (a job already queued stays in the database for the replacement). */
export function stopTakingJobs(): void {
  for (const queue of liveQueues) queue.stopTakingJobs();
  // E24-M47: a running tree sweep stops at its next ~20 ms slice and reverts its writes (sliceClock.ts).
  stopSlicedWork();
}

/** Shortly before the stop grace ends: every running filing job goes back to its queue. Returns how many. */
export function handBackRunningJobs(): number {
  let handed = 0;
  for (const queue of liveQueues) handed += queue.handBackRunningJobs();
  return handed;
}

/** How long a closing queue still waits for its drains after the hand-back (a slow AI call must not hold it). */
const AFTER_HAND_BACK_WAIT_MS = 1_000;
/** The replacement looks for queued jobs this often (a job handed back by a process that is stopping, EPIC-24 M35). */
const PICKUP_POLL_MS = 60_000;

export class TaskJobQueue {
  private deskHooks: TaskJobDeskHooks | null = null;
  private channelBrain: TaskJobChannelBrain | null = null;
  private activeChatDrain: Promise<void> | null = null;
  private activeDurableDrain: Promise<void> | null = null;
  private chatDrainAgain = false;
  private durableDrainAgain = false;
  private leaseTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  /** M35: set at SIGTERM; no new job is claimed, jobs already running finish or are handed back. */
  private draining = false;
  private readonly running = new Map<string, TaskJob>();
  /** M35: jobs this process handed back; whatever they do from then on (a late result, a lost claim) is silent. */
  private readonly handed = new Set<string>();
  private handedBack: Promise<void>;
  private markHandedBack: () => void = () => {};
  private pickupPoll: ReturnType<typeof setInterval> | null = null;
  private recovery: Promise<void> | null = null;
  private lastRecoveryAt = 0;
  private startCheck: ReturnType<typeof setTimeout> | null = null;
  private stuckCheck: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly store: TaskJobStore,
    private readonly getEngine: () => Promise<BrainEngine>,
    private readonly settings?: Settings,
    private readonly onCaptureComplete?: (result: StoreResult) => Promise<unknown> | void,
    /**
     * The tenant's enforced AI allowance stop for a feature (null while it may run; limits.ts). Checked
     * when a job starts so a capped tenant gets the reason as the job's answer, with no model call: chat
     * completes with the message as its reply text (what a channel delivers verbatim) and keeps a
     * channel's words as a note, media is archived raw but not read or filed, a store always runs (the
     * engine keeps the words even when filing is stopped), and other kinds fail with the message.
     */
    private readonly aiAllowanceBlock?: (feature: UsageFeature) => { message: string; resetsAt: string } | null,
    /** agent_team E42-S22: told (best effort, never awaited) when a capture is durably stored; see subscribers.ts. */
    private readonly onEntryStored?: EntryStoredListener,
  ) {
    this.handedBack = new Promise<void>((resolve) => { this.markHandedBack = resolve; });
    liveQueues.add(this);
  }

  /** M35: take no new job from now on; the queued ones wait in the database for the replacement process. */
  stopTakingJobs(): void {
    this.draining = true;
  }

  /**
   * M35: give back the filing jobs still running here (see TaskJobStore.handBack) and stop waiting for them. Called
   * once the shutdown has given them most of Swarm's grace; the replacement runs them again. Returns the count.
   */
  handBackRunningJobs(): number {
    this.draining = true;
    let handed = 0;
    for (const job of [...this.running.values()]) {
      try { if (this.store.handBack(job)) { handed++; this.handed.add(job.id); } } catch { /* the store is closing: the restart recovers it */ }
    }
    this.markHandedBack();
    if (handed > 0) console.warn(`[task-job] shutdown: handed back ${handed} running filing job(s) to the queue, they run again after the restart tenant=${this.store.tenant}`);
    return handed;
  }

  setDeskHooks(hooks: TaskJobDeskHooks | null): void {
    this.deskHooks = hooks;
  }

  setChannelBrain(brain: TaskJobChannelBrain | null): void {
    this.channelBrain = brain;
  }

  /** Enqueue a job and start draining; returns immediately with the queued job. */
  enqueue(kind: TaskJobKind, input: TaskJobInput, idempotencyKey?: string): TaskJob {
    if (this.closed) throw new Error("TaskJobQueue is closed");
    const rejection = this.admit(kind, input);
    if (rejection) throw new Error(rejection.message);
    const job = this.store.enqueue(kind, input, idempotencyKey);
    this.requestDrains();
    return job;
  }

  get(id: string): TaskJob | null {
    return this.store.get(id);
  }

  private entryStored(evidenceRef: string | null | undefined, contentType: string | undefined, source: string | undefined, capturedAt?: string, forwardedBy?: string, announceTo?: string[], toNumber?: string): void {
    if (!evidenceRef || !this.onEntryStored) return;
    try {
      this.onEntryStored({ evidenceRef, ...(contentType ? { contentType } : {}), ...(source ? { source } : {}), ...(capturedAt ? { capturedAt } : {}), ...(forwardedBy ? { forwardedBy } : {}), ...(announceTo?.length ? { announceTo } : {}), ...(toNumber ? { toNumber } : {}) });
    } catch {
      console.warn("[subscribers] notification failed after durable capture");
    }
  }

  recent(limit?: number): TaskJob[] {
    return this.store.recent(limit);
  }

  /** EPIC-24 M15: lean finished capture receipts (TaskJobStore.captureReceipts). */
  captureReceipts(evidenceRef?: string): TaskJob[] {
    return this.store.captureReceipts(evidenceRef);
  }

  /** The same receipts read on a worker thread, so a big history never holds the main thread (EPIC-24 M34 round 4). */
  captureReceiptsAsync(evidenceRef?: string): Promise<TaskJob[]> {
    return this.store.captureReceiptsAsync(evidenceRef);
  }

  captureContent(id: string): { content?: string; contentHint?: string } | null {
    return this.store.captureContent(id);
  }

  /** Fail closed before durable admission or source/provider access. */
  admit(kind: TaskJobKind, input: TaskJobInput): TaskJobAdmissionRejection | null {
    if (
      kind === "media_ingest" &&
      isDriveFileReference(input.bytesRef) &&
      this.settings?.googleDriveOAuthAuthority().mode === "hosted-managed"
    ) {
      return {
        code: "hosted_drive_source_disabled",
        message: "Hosted Google Drive is archive/export-only and cannot be used as an ingest_memory source.",
      };
    }
    return null;
  }

  /** Resume after boot: pick up anything still queued. */
  resume(): void {
    if (this.closed) return;
    this.requestDrains();
  }

  /**
   * Hosted tenant runtimes start here (ZAL-A8, #1496 follow-up): drain anything left queued, then shortly after
   * check the vault once, so an interrupted filing is recovered (and the writes it blocked retried) without
   * waiting for a save to fail.
   */
  resumeAtStart(delayMs = 30_000): void {
    this.resume();
    if (this.closed) return;
    this.startPickupPoll();
    if (this.startCheck) return;
    this.startCheck = setTimeout(() => {
      this.startCheck = null;
      this.requestVaultRecovery("start check skipped");
    }, delayMs);
    this.startCheck.unref?.();
    if (!this.stuckCheck) {
      this.stuckCheck = setInterval(() => this.checkStuckSaves(), STUCK_SAVE_CHECK_MS);
      this.stuckCheck.unref?.();
    }
  }

  /**
   * EPIC-24 M2: log one `[ops-alert] save stuck` line while any save waits longer than STUCK_SAVE_MS, so the
   * health page turns its saves row red and alerts the team (counts and minutes only). Returns the count.
   */
  checkStuckSaves(now: number = Date.now()): number {
    if (this.closed) return 0;
    try {
      const stuck = this.store.stuckCaptures(now - STUCK_SAVE_MS);
      if (stuck.count > 0 && stuck.oldestAt !== null) {
        opsAlert("save", "stuck", { n: stuck.count, oldest_min: Math.floor((now - stuck.oldestAt) / 60_000) });
      }
      return stuck.count;
    } catch {
      return 0;
    }
  }

  /**
   * Single-flight, throttled self-heal of an interrupted filing (see vaultRecovery.ts). Runs whenever a job is
   * refused with filing_recovery_pending, and once shortly after a tenant runtime starts (resumeAtStart); never
   * awaited by the job that tripped it.
   */
  private requestVaultRecovery(failureLabel = "failed"): void {
    if (this.closed || this.recovery || Date.now() - this.lastRecoveryAt < VAULT_RECOVERY_COOLDOWN_MS) return;
    this.lastRecoveryAt = Date.now();
    const active = recoverInterruptedFiling({
      store: this.store,
      getEngine: this.getEngine,
      enqueue: (kind, input, key) => this.enqueue(kind, input, key),
      kick: () => this.requestDrains(),
      isClosed: () => this.closed,
      tenant: this.store.tenant,
    }).then(() => undefined, (error) => console.error(`[vault-recovery] ${failureLabel}:`, error instanceof Error ? error.message : error, `tenant=${this.store.tenant}`));
    this.recovery = active;
    void active.finally(() => { if (this.recovery === active) this.recovery = null; });
  }

  private requestDrains(): void {
    if (this.closed || this.draining) return;
    this.requestChatDrain();
    this.requestDurableDrain();
  }

  /** M35: a replacement process finds a job another process handed back (or a lease that expired) within a minute. */
  private startPickupPoll(): void {
    if (this.pickupPoll || this.closed) return;
    this.pickupPoll = setInterval(() => { if (!this.closed && !this.draining) this.requestDrains(); }, PICKUP_POLL_MS);
    this.pickupPoll.unref?.();
  }

  private requestChatDrain(): void {
    // A request made while the lane is finishing is remembered and run once it ends: a job queued in that gap
    // (EPIC-20 A8: a chat job that keeps a note at once) must not wait for the next poll.
    if (this.activeChatDrain) { this.chatDrainAgain = true; return; }
    const active = this.drain(["chat"]);
    this.activeChatDrain = active;
    void active
      .catch((error) => console.error("[task-job] chat lane failed:", error))
      .finally(() => {
        if (this.activeChatDrain === active) this.activeChatDrain = null;
        if (this.chatDrainAgain) { this.chatDrainAgain = false; if (!this.closed && !this.draining) this.requestChatDrain(); }
      });
  }

  private requestDurableDrain(): void {
    if (this.activeDurableDrain) { this.durableDrainAgain = true; return; }
    // The weekly tree sweep shares this serial lane, so it never runs alongside a live filing.
    const active = this.drain(["task", "work", "store", "media_ingest", "enrich_memory", "tree_sweep", "desk_job"]);
    this.activeDurableDrain = active;
    void active
      .catch((error) => console.error("[task-job] durable lane failed:", error))
      .finally(() => {
        if (this.activeDurableDrain === active) this.activeDurableDrain = null;
        if (this.durableDrainAgain) { this.durableDrainAgain = false; if (!this.closed && !this.draining) this.requestDurableDrain(); }
      });
  }

  /**
   * EPIC-24 M3: file once every Log entry since `since` (YYYY-MM-DD) that is filed nowhere (no filed line, no
   * receipt, no citing page). Read-only on the vault: it only queues filing jobs. An entry whose filing job is
   * queued or running is left alone; one whose last job ended without filing it is put back once (the same job,
   * as vault recovery does); one with no job gets one keyed `enrich-sweep:<ref>`. An entry the sweep already
   * re-queued and that finished is not tried again, so the sweep is safe to run on every start.
   * Counts only in the log line.
   */
  async refileUnfiled(since: string): Promise<RefileUnfiledCounts> {
    const counts: RefileUnfiledCounts = { found: 0, queued: 0, requeued: 0, active: 0, alreadyTried: 0 };
    if (this.closed) return counts;
    const engine = await this.getEngine();
    if (!engine.unfiledEvidence || !engine.enrichEvidence) return counts;
    const inputs = await engine.unfiledEvidence(since);
    counts.found = inputs.length;
    for (const input of inputs) {
      if (this.closed) break;
      const latest = this.store.enrichmentJobsFor(input.evidenceRef)[0] ?? null;
      if (latest && (latest.status === "queued" || latest.status === "running")) counts.active += 1;
      else if (latest && this.store.wasSwept(latest.id)) counts.alreadyTried += 1;
      else if (latest) {
        if (this.store.requeueSwept(latest.id)) counts.requeued += 1;
      } else {
        const job = this.store.enqueue("enrich_memory", { ...input }, `enrich-sweep:${input.evidenceRef}`);
        this.store.markSwept(job.id);
        counts.queued += 1;
      }
    }
    console.log(`[filing-sweep] since ${since}: ${JSON.stringify(counts)}`);
    if (counts.queued || counts.requeued) this.requestDrains();
    return counts;
  }

  private async drain(kinds: readonly TaskJobKind[]): Promise<void> {
    if (this.leaseTimer) {
      clearTimeout(this.leaseTimer);
      this.leaseTimer = null;
    }
    try {
      this.store.recoverExpiredRunning();
      let job: TaskJob | null;
      // EPIC-24 M3: a closing process takes no new job. Shutdown hard-exits after 8.5 s, so a filing started
      // now would be cut off half-written and block the replacement's queue (it is recovered, but not lost).
      while (!this.closed && !this.draining && (job = this.store.claimNextQueued(Date.now(), kinds))) {
        const claimed = job;
        await withFeature(featureForJob(claimed.kind), () => this.process(claimed));
      }
    } finally {
      this.scheduleLeaseRecovery();
    }
  }

  private async process(job: TaskJob): Promise<void> {
    const leaseHeartbeat = setInterval(
      () => this.store.renewClaim(job),
      Math.max(1_000, Math.floor(TASK_JOB_LEASE_MS / 3)),
    );
    leaseHeartbeat.unref?.();
    this.running.set(job.id, job);
    try {
      let completed = false;
      // The tree sweep calls no model, so the AI allowance does not stop it. A store is never stopped
      // here: capture is always kept (EPIC-14 S10), and past the filing limit the engine keeps the
      // words with filing pending when its model call is refused.
      const allowanceBlock = job.kind === "tree_sweep" || job.kind === "store"
        ? null
        : this.aiAllowanceBlock?.(featureForJob(job.kind)) ?? null;
      if (job.kind === "tree_sweep") {
        completed = this.store.updateClaimed(job, { status: "done", result: await this.runTreeSweep(job) });
      } else if (allowanceBlock) {
        completed = await this.completeOverAllowance(job, allowanceBlock);
      } else if (job.kind === "desk_job") {
        if (!this.deskHooks) throw new Error("the memory desk is not available here");
        const engine = await this.getEngine();
        completed = this.store.updateClaimed(job, { status: "done", result: await this.deskHooks.run(job, engine, () => this.store.assertClaim(job)) });
      } else if (job.kind === "chat" && job.input.source === "whatsapp" && this.channelBrain) {
        const engine = await this.getEngine();
        completed = this.store.updateClaimed(job, { status: "done", result: await this.channelBrain(job, engine) });
      } else if (job.kind === "chat") {
        const engine = await this.getEngine();
        const result = await engine.chat(
          job.input.text ?? "",
          job.input.source ?? "mcp",
          { conversationKey: job.input.conversationKey ?? "mcp" },
        );
        completed = this.store.updateClaimed(job, { status: "done", result });
      } else if (job.kind === "task") {
        const engine = await this.getEngine();
        const result = await engine.handleTasking({
          text: job.input.text ?? "",
          surface: "mcp",
          conversationKey: job.input.conversationKey ?? "mcp",
        });
        completed = this.store.updateClaimed(job, { status: "done", result });
      } else if (job.kind === "store") {
        const engine = await this.getEngine();
        const result = await engine.store({
          content: job.input.content ?? "",
          source: job.input.source ?? "mcp",
          ...(job.input.hints ? { hints: job.input.hints } : {}),
          ...(job.input.verbatim !== undefined ? { verbatim: job.input.verbatim } : {}),
          ...(job.input.contentType ? { contentType: job.input.contentType } : {}),
          ...(job.input.capturedAt ? { capturedAt: job.input.capturedAt } : {}),
          ...(job.input.sourceId ? { sourceId: job.input.sourceId } : {}),
        });
        assertDurableStoreReceipt(result);
        completed = this.store.updateClaimed(job, { status: "done", result });
        if (completed) this.entryStored(result.evidenceRef, job.input.contentType, job.input.source, job.input.capturedAt, undefined, job.input.announceTo, job.input.toNumber);
        if (completed && (job.input.source === "whatsapp" || job.input.source === "telegram")) {
          try { this.deskHooks?.afterCapture?.(job); } catch { console.warn("[memory-desk] could not look at a chat capture"); }
        }
      } else if (job.kind === "media_ingest") {
        const rejection = this.admit(job.kind, job.input);
        if (rejection) throw new Error(rejection.message);
        if (!this.settings) {
          completed = this.store.updateClaimed(job, {
            status: "done",
            result: mediaIngestUnavailableReceipt(job.input, null),
          });
        } else {
          const archived = await archiveMediaInput(this.settings, job.input);
          const result = await processMediaIngest(
            this.settings,
            job.input,
            archived,
            () => this.getEngine(),
            job.idempotencyKey ?? job.id,
            (input, idempotencyKey) => this.enqueue("enrich_memory", input, idempotencyKey),
          );
          completed = this.store.updateClaimed(job, { status: "done", result });
          if (completed && result.status === "done" && result.digest.evidenceRef) {
            this.entryStored(result.digest.evidenceRef, job.input.contentType ?? job.input.mediaType, sourceFromHint(job.input.sourceHint), job.input.capturedAt, job.input.forwardedBy, undefined, job.input.toNumber);
          }
        }
      } else if (job.kind === "enrich_memory") {
        const engine = await this.getEngine();
        if (!engine.enrichEvidence || !job.input.evidenceRef) {
          throw new Error("capture-first enrichment is unavailable");
        }
        const result = await engine.enrichEvidence({
          assertActive: () => this.store.assertClaim(job),
          evidenceRef: job.input.evidenceRef,
          ...(job.input.semanticRange ? { semanticRange: job.input.semanticRange } : {}),
          content: job.input.content ?? "",
          source: job.input.source ?? "mcp",
          ...(job.input.hints ? { hints: job.input.hints } : {}),
          ...(job.input.verbatim !== undefined ? { verbatim: job.input.verbatim } : {}),
          ...(job.input.contentType ? { contentType: job.input.contentType } : {}),
          ...(job.input.capturedAt ? { capturedAt: job.input.capturedAt } : {}),
          ...(job.input.sourceId ? { sourceId: job.input.sourceId } : {}),
        });
        assertDurableStoreReceipt(result);
        completed = this.store.resumePending(job, result) || this.store.updateClaimed(job, { status: "done", result });
        if (completed && job.input.notifyCaptureCompletion && this.store.get(job.id)?.status === "done") {
          try { await this.onCaptureComplete?.(result); }
          catch { console.warn("[task-job] Capture completion notification failed after durable completion"); }
        }
      } else {
        const engine = await this.getEngine();
        const result = await engine.work({
          objective: job.input.objective ?? "",
          ...(job.input.plan ? { plan: job.input.plan } : {}),
        });
        assertDurableWorkReceipt(result);
        completed = this.store.updateClaimed(job, { status: "done", result });
      }
      if (completed) console.log(`[task-job] ${job.id} ${this.store.get(job.id)?.status ?? "updated"}: ${job.kind}`);
      else console.warn(`[task-job] ${job.id} result ignored after claim ownership changed`);
    } catch (err) {
      // M35: a job handed back at shutdown belongs to the replacement now; its late error is not a failure here.
      if (this.handed.has(job.id)) {
        console.warn(`[task-job] ${job.id} stopped after the shutdown handed it back (${job.kind}); it runs again after the restart`);
        return;
      }
      if (job.kind === "chat" && isLlmAllowanceExceededError(err)) {
        // The allowance ran out mid-turn: answer with the reason instead of a generic failure.
        const reply: Reply = { text: err.message, sources: [] };
        if (this.store.updateClaimed(job, { status: "done", result: reply })) {
          console.warn(`[task-job] ${job.id} stopped at the AI allowance: chat`);
          return;
        }
      }
      console.error(`[task-job] ${job.id} failed (${job.kind}):`, err);
      if (job.kind === "desk_job") {
        try { this.deskHooks?.failed(job, (err as Error).message ?? String(err)); } catch { /* the inbox is best effort */ }
      }
      if (err instanceof Error && err.message === "filing_recovery_pending") this.requestVaultRecovery();
      if (job.kind === "enrich_memory" && err instanceof VaultPublicationError && err.failure.retryable
        && this.store.resumePublicationFailure(job, err.message)) return;
      if (!this.store.updateClaimed(job, { status: "error", error: (err as Error).message })) {
        console.warn(`[task-job] ${job.id} error ignored after claim ownership changed`);
      }
    } finally {
      clearInterval(leaseHeartbeat);
      this.running.delete(job.id);
    }
  }

  private async runTreeSweep(job: TaskJob): Promise<TreeSweepJobResult> {
    let engine: BrainEngine;
    try {
      engine = await this.getEngine();
    } catch (error) {
      return { kind: "tree_sweep", status: "skipped", reason: `no vault: ${(error as Error).message}`, committed: false, revision: null };
    }
    if (!engine.sweepTree) return { kind: "tree_sweep", status: "skipped", reason: "engine has no tree sweep", committed: false, revision: null };
    const result = await engine.sweepTree({
      skipEvidenceRefs: this.store.activeFilingEvidenceRefs(),
      assertActive: () => this.store.assertClaim(job),
    });
    if (!result.report.hasTree) return { kind: "tree_sweep", status: "skipped", reason: "vault has no Tree.md", committed: false, revision: null };
    const c = result.report.counts;
    console.log(`[tree-sweep] ${job.id} swept: receipts seen=${c.receiptsSeen} refiled=${c.receiptsRefiled} archived=${c.receiptsArchived} skipped=${c.receiptsSkipped}; root-only citations=${c.rootOnlyCitations} deepened=${c.citationsDeepened}; working roots=${c.workingRoots}; tree lint errors ${c.treeLintErrorsBefore}→${c.treeLintErrorsAfter}; ${result.committed ? `one commit ${result.revision?.id.slice(0, 12) ?? "?"}` : "no changes"}`);
    return {
      kind: "tree_sweep",
      status: "swept",
      counts: result.report.counts,
      committed: result.committed,
      revision: result.revision?.id ?? null,
    };
  }

  private async completeOverAllowance(job: TaskJob, block: { message: string; resetsAt: string }): Promise<boolean> {
    console.warn(`[task-job] ${job.id} stopped at the AI allowance: ${job.kind}`);
    if (job.kind === "chat") {
      // Answers stopped, capture did not: a channel's or the app's words are kept as a note.
      const source = job.input.source;
      if ((source === "whatsapp" || source === "telegram" || source === "web") && job.input.text?.trim()) {
        try {
          this.enqueue("store", {
            content: job.input.text,
            source,
            contentType: "text",
            ...(job.input.capturedAt ? { capturedAt: job.input.capturedAt } : {}),
          }, `${source}-keep:${job.idempotencyKey ?? job.id}`);
        } catch (error) {
          console.warn(`[task-job] ${job.id} could not keep the words while answers are stopped:`, (error as Error).message);
        }
      }
      const reply: Reply = { text: block.message, sources: [] };
      return this.store.updateClaimed(job, { status: "done", result: reply });
    }
    if (job.kind === "media_ingest" && this.settings) {
      // Raw custody needs no AI: keep the original safe, skip transcription/extraction/filing.
      let archived: ArchivedMediaInput | null = null;
      try {
        if (!this.admit(job.kind, job.input)) archived = await archiveMediaInput(this.settings, job.input);
      } catch (error) {
        console.warn(`[task-job] ${job.id} raw archive failed while over the AI allowance:`, (error as Error).message);
      }
      return this.store.updateClaimed(job, {
        status: "done",
        result: allowanceExhaustedMediaReceipt(job.input, archived?.handle ?? null, block),
      });
    }
    throw new LlmAllowanceExceededError(block.message, block.resetsAt);
  }

  private scheduleLeaseRecovery(): void {
    if (this.closed) return;
    const expiresAt = this.store.nextRunningLeaseExpiry();
    if (expiresAt === null) return;
    const delay = Math.max(1, expiresAt - Date.now() + 1);
    this.leaseTimer = setTimeout(() => {
      this.leaseTimer = null;
      this.requestDrains();
    }, delay);
    this.leaseTimer.unref?.();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.pickupPoll) {
      clearInterval(this.pickupPoll);
      this.pickupPoll = null;
    }
    if (this.stuckCheck) {
      clearInterval(this.stuckCheck);
      this.stuckCheck = null;
    }
    if (this.startCheck) {
      clearTimeout(this.startCheck);
      this.startCheck = null;
    }
    if (this.leaseTimer) {
      clearTimeout(this.leaseTimer);
      this.leaseTimer = null;
    }
    // A running job is waited for (an answer or a filing that finishes inside the grace costs nothing). Once the
    // shutdown handed the filing jobs back they are not ours any more: a slow AI call may not hold the close.
    const drains = Promise.all([this.activeChatDrain, this.activeDurableDrain]);
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const afterHandBack = this.handedBack.then(() => new Promise<void>((resolve) => { waitTimer = setTimeout(resolve, AFTER_HAND_BACK_WAIT_MS); }));
    // Still listed while it waits: the shutdown's hand-back (after this close started) must reach it.
    try { await Promise.race([drains, afterHandBack]); } finally {
      if (waitTimer) clearTimeout(waitTimer);
      liveQueues.delete(this);
    }
  }
}

interface ArchivedMediaInput {
  handle: ArtifactArchiveHandle;
  data: Buffer;
  mediaType: string;
  filename: string;
  sourceLink?: string;
  sourceKind: "mcp" | "url" | "drive";
}

interface MediaExtraction {
  body: string;
  provider: string;
  kind: "audio" | "image" | "pdf" | "text";
  filename: string;
  label: string;
  transcriptionStatus?: "transcribed" | "skipped_duration_limit" | "skipped_unavailable";
}

function parseDataUrl(bytesRef: string): { data: Buffer; mediaType: string } {
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/s.exec(bytesRef);
  if (!match) throw new Error("bytesRef data URL is malformed");
  const mediaType = match[1] || "application/octet-stream";
  const isBase64 = bytesRef.slice(0, bytesRef.indexOf(",")).includes(";base64");
  const data = isBase64 ? Buffer.from(match[2]!, "base64") : Buffer.from(decodeURIComponent(match[2]!), "utf8");
  return { data, mediaType };
}

async function archiveMediaInput(settings: Settings, input: TaskJobInput): Promise<ArchivedMediaInput> {
  const source = input.sourceHint ?? "mcp";
  const timestamp = input.senderTimestamp;
  const filename = input.filename ?? `${input.mediaType ?? "artifact"}.bin`;

  if (input.artifactUrl) {
    const response = await fetch(input.artifactUrl);
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`artifact download failed (${response.status}): ${detail.slice(0, 200)}`);
    }
    const mediaType = inferMimeType(input, filename, response.headers.get("content-type")?.split(";")[0]?.trim() || null);
    const data = Buffer.from(await response.arrayBuffer());
    const handle = await archiveRawArtifact(settings, {
      data,
      mediaType,
      filename,
      source,
      timestamp,
      metadata: {
        bytesRefKind: "transport-capability",
        mediaTypeHint: input.mediaType,
        contentHint: input.contentHint,
        hints: input.mediaHints,
      },
    });
    return { handle, data, mediaType, filename, sourceLink: input.artifactUrl, sourceKind: "url" };
  }

  if (input.bytesRef?.startsWith("data:")) {
    const { data, mediaType } = parseDataUrl(input.bytesRef);
    const inferredMediaType = inferMimeType(input, filename, mediaType);
    const handle = await archiveRawArtifact(settings, {
      data,
      mediaType: inferredMediaType,
      filename,
      source,
      timestamp,
      metadata: {
        bytesRefKind: "data-url",
        mediaTypeHint: input.mediaType,
        contentHint: input.contentHint,
        hints: input.mediaHints,
      },
    });
    return { handle, data, mediaType: inferredMediaType, filename, sourceKind: "mcp" };
  }

  const driveFileId = driveFileIdFromRef(input.bytesRef);
  if (driveFileId) {
    const client = driveClientFromSettings(settings);
    if (!client) throw new Error("Drive media ingest requested, but Google Drive is not connected");
    const file = await client.getFile(driveFileId);
    const sourceLink = file.webViewLink ?? `https://drive.google.com/file/d/${file.id}/view`;
    const driveFilename = input.filename ?? file.name;
    const data = file.mimeType.startsWith("application/vnd.google-apps.")
      ? Buffer.from(await client.exportText(file.id), "utf8")
      : await client.download(file.id);
    const mediaType = file.mimeType.startsWith("application/vnd.google-apps.")
      ? "text/plain"
      : inferMimeType(input, driveFilename, file.mimeType);
    const handle = await archiveRawArtifact(settings, {
      data,
      mediaType,
      filename: driveFilename,
      source,
      timestamp,
      metadata: {
        bytesRefKind: "drive",
        driveFileId,
        sourceLink,
        mediaTypeHint: input.mediaType,
        contentHint: input.contentHint,
        hints: input.mediaHints,
      },
    });
    return { handle, data, mediaType, filename: driveFilename, sourceLink, sourceKind: "drive" };
  }

  if (input.bytesRef) {
    const data = Buffer.from(`${JSON.stringify({ bytesRef: input.bytesRef, sourceHint: input.sourceHint, contentHint: input.contentHint })}\n`);
    const mediaType = "application/vnd.zenod.artifact-ref+json";
    const handle = await archiveRawArtifact(settings, {
      data,
      mediaType: "application/vnd.zenod.artifact-ref+json",
      filename: input.filename ?? "artifact-ref.json",
      source,
      timestamp,
      metadata: {
        bytesRef: input.bytesRef,
        mediaTypeHint: input.mediaType,
        contentHint: input.contentHint,
        hints: input.mediaHints,
      },
    });
    return { handle, data, mediaType, filename: input.filename ?? "artifact-ref.json", sourceKind: "mcp" };
  }

  throw new Error("media ingest requires artifactUrl or bytesRef");
}

async function processMediaIngest(
  settings: Settings,
  input: TaskJobInput,
  archived: ArchivedMediaInput,
  getEngine: () => Promise<BrainEngine>,
  captureIdentity: string,
  enqueueEnrichment: (input: TaskJobInput, idempotencyKey: string) => TaskJob,
): Promise<MediaIngestReceipt> {
  const canTranscribe = input.mediaType === "audio" || isAudioMimeType(archived.mediaType);
  const canExtractArtifact =
    isExtractableArtifactMimeType(archived.mediaType) &&
    (input.mediaType === "screenshot" ||
      input.mediaType === "image" ||
      input.mediaType === "pdf" ||
      isExtractableArtifactMimeType(archived.mediaType));
  const canReadText = input.mediaType === "document" || input.mediaType === "link" || isTextMimeType(archived.mediaType);
  if (!canTranscribe && !canExtractArtifact && !canReadText) {
    return mediaIngestUnavailableReceipt(input, archived.handle);
  }
  if (input.transcriptionDisposition === "skip_duration_limit"
    && !(typeof input.audioDurationSeconds === "number"
      && Number.isFinite(input.audioDurationSeconds)
      && input.audioDurationSeconds > 0)) {
    // EPIC-24 M38: the limit is the sender's (Phylax: 12 hours since M38, 2 hours before); it must say how long the note was.
    throw new Error("skip_duration_limit requires a reported audio duration");
  }

  const engine = await getEngine();
  const extraction: MediaExtraction = canTranscribe
    ? input.transcriptionDisposition === "skip_duration_limit"
      ? skippedDurationLimitExtraction(input, archived)
      : input.transcriptionDisposition === "skip_unavailable"
        ? skippedUnavailableExtraction(input, archived)
      : input.providedTranscript?.trim()
        ? suppliedTranscriptExtraction(input, archived)
        : await transcribeMedia(settings, archived)
    : canExtractArtifact
      ? await extractVisualMedia(engine, archived)
      : extractTextMedia(archived);

  const extractionHandle = await archiveRawArtifact(settings, {
    data: Buffer.from(extraction.body, "utf8"),
    mediaType: "text/plain",
    filename: extraction.filename,
    source: input.sourceHint ?? archived.sourceKind,
    timestamp: input.senderTimestamp,
    metadata: {
      kind: extraction.kind,
      provider: extraction.provider,
      rawArtifact: archived.handle.uri,
      ...(archived.sourceKind === "drive" && archived.sourceLink
        ? { sourceLink: archived.sourceLink }
        : {}),
      contentHint: input.contentHint,
    },
  });

  const contentType = input.contentType ?? input.mediaType ?? extraction.kind;
  const label = extraction.kind === "audio" && contentType !== "voice_note" ? "Audio" : extraction.label;
  const content = [
    `${label} "${archived.filename}" ingested through Zenod media seam.`,
    `Raw artifact: ${archived.handle.uri}`,
    ...(archived.handle.url ? [`Raw artifact URL: ${archived.handle.url}`] : []),
    `Raw artifact sha256: ${archived.handle.sha256}`,
    `Media type: ${archived.mediaType}`,
    `Source: ${input.sourceHint ?? archived.sourceKind}`,
    ...(input.sourceApp ? [`Source app: ${input.sourceApp}`] : []),
    ...(input.senderTimestamp ? [`Source timestamp: ${input.senderTimestamp}`] : []),
    ...(extraction.transcriptionStatus === "skipped_duration_limit"
      ? ["Transcription: skipped because the audio exceeds Zenod's transcription length limit."]
      : extraction.transcriptionStatus === "skipped_unavailable"
        ? [`Transcription: skipped, ${extraction.provider}.`]
      : [`${extraction.kind === "audio" ? "Transcribed" : "Extracted"} by ${extraction.provider}.`]),
    `Extraction artifact: ${extractionHandle.uri}`,
    ...(input.contentHint ? [`User context: ${input.contentHint}`] : []),
    "",
    extraction.body,
  ].join("\n");
  const semanticRange = { start: content.length - extraction.body.length, end: content.length };
  const filingHints = [...(input.mediaHints ?? []), ...(input.contentHint ? [`User context: ${input.contentHint.slice(0, 2000)}`] : [])];
  const storeInput = {
    content,
    semanticRange,
    source: sourceFromHint(input.sourceHint),
    verbatim: true,
    contentType,
    ...(input.senderTimestamp ? { capturedAt: input.senderTimestamp } : {}),
    hints: filingHints,
    sourceId: captureIdentity,
  } as const;
  const stored = engine.captureEvidence
    ? await engine.captureEvidence(storeInput)
    : await engine.store(storeInput);
  assertDurableStoreReceipt(stored);
  const enrichment = engine.captureEvidence && engine.enrichEvidence
    ? enqueueEnrichment(
        {
          content,
          semanticRange,
          source: storeInput.source,
          hints: storeInput.hints,
          verbatim: true,
          contentType: storeInput.contentType,
          ...(storeInput.capturedAt ? { capturedAt: storeInput.capturedAt } : {}),
          sourceId: captureIdentity,
          evidenceRef: stored.evidenceRef,
        },
        `enrich:${captureIdentity}`,
      )
    : null;

  return {
    status: "done",
    message: extraction.transcriptionStatus === "skipped_duration_limit"
      ? "Audio archived without transcription because it exceeds the transcription length limit; a Zenod entry pointing to the audio was filed."
      : extraction.transcriptionStatus === "skipped_unavailable"
        ? "Audio archived without another transcription attempt; a Zenod entry pointing to the audio was filed."
      : enrichment
        ? "Media artifact and extraction captured in Zenod; semantic filing continues in the background."
        : "Media artifact archived, extracted, digested, filed, and durably saved.",
    mediaType: input.mediaType ?? extraction.kind,
    source: receiptSource(input),
    rawArtifact: { handle: archived.handle.uri, archiveUrl: archived.handle.url ?? archived.handle.uri, sha256: archived.handle.sha256 },
    extraction: {
      handle: extractionHandle.uri,
      archiveUrl: extractionHandle.url ?? extractionHandle.uri,
      transcriptHandle: extraction.kind === "audio" ? extractionHandle.uri : undefined,
      ocrHandle: extraction.kind === "image" ? extractionHandle.uri : undefined,
      provider: extraction.provider,
      ...(extraction.transcriptionStatus ? { transcriptionStatus: extraction.transcriptionStatus } : {}),
      ...(input.audioDurationSeconds !== undefined ? { durationSeconds: input.audioDurationSeconds } : {}),
    },
    digest: {
      evidenceRef: stored.evidenceRef,
      ...(stored.evidenceUrl ? { evidenceUrl: stored.evidenceUrl } : {}),
      pagesTouched: stored.pagesTouched,
      ...(stored.pageUrls ? { pageUrls: stored.pageUrls } : {}),
      revision: stored.revision ?? null,
      urls: stored.urls ?? [],
      ...(stored.commitSha !== undefined ? { commitSha: stored.commitSha } : {}),
      ...(stored.githubUrls !== undefined ? { githubUrls: stored.githubUrls } : {}),
      ...(stored.filing ? { filing: stored.filing } : {}),
      ...(enrichment ? { enrichmentJobId: enrichment.id } : {}),
    },
  };
}

function sourceFromHint(sourceHint: string | undefined): "mcp" | "whatsapp" | "telegram" | "drive" | "web" {
  const normalized = sourceHint?.trim().toLowerCase() ?? "";
  // E14-S1: a voice note recorded in the web app's chat.
  if (normalized.startsWith("zenod app")) return "web";
  if (normalized.startsWith("whatsapp")) return "whatsapp";
  if (normalized.startsWith("telegram")) return "telegram";
  if (normalized.startsWith("drive")) return "drive";
  return "mcp";
}

async function transcribeMedia(
  settings: Settings,
  archived: ArchivedMediaInput,
): Promise<MediaExtraction> {
  const result = await transcribeAudio(archived.data, archived.filename, {
    model: settings.whisperModel(),
    groqApiKey: settings.get("groq_api_key"),
    openaiApiKey: settings.get("openai_api_key"),
    openrouterApiKey: settings.openrouterApiKey(),
    openrouterUser: settings.openrouterUser(),
    openrouterModel: settings.openrouterTranscriptionModel(),
    longTranscriptionProvider: settings.longTranscriptionProvider(),
    useOpenAiForLongAudio: settings.useOpenAiForLongTranscription(),
    onUsage: settings.transcriptionUsageSink(),
  });
  if (!result.success) throw new Error(`transcription failed: ${result.error}`);
  return {
    body: result.transcript ?? "",
    provider: result.provider ?? "audio transcription",
    kind: "audio",
    filename: `${stripKnownExtension(archived.filename)}.transcript.txt`,
    label: "Voice note",
    transcriptionStatus: "transcribed",
  };
}

function suppliedTranscriptExtraction(input: TaskJobInput, archived: ArchivedMediaInput): MediaExtraction {
  const body = input.providedTranscript ?? "";
  if (!body.trim()) throw new Error("authenticated channel supplied an empty transcript");
  return {
    body,
    provider: input.transcriptionProvider?.trim() || "authenticated channel transcription",
    kind: "audio",
    filename: `${stripKnownExtension(archived.filename)}.transcript.txt`,
    label: "Voice note",
    transcriptionStatus: "transcribed",
  };
}

function skippedDurationLimitExtraction(input: TaskJobInput, archived: ArchivedMediaInput): MediaExtraction {
  const duration = typeof input.audioDurationSeconds === "number" && Number.isFinite(input.audioDurationSeconds)
    ? `${Math.round(input.audioDurationSeconds)} seconds`
    : "unknown";
  return {
    body: [
      "This voice note was archived without transcription because it exceeds Zenod's transcription length limit.",
      `Reported audio duration: ${duration}.`,
      "Use the raw audio archive link in this evidence entry for separate processing.",
    ].join("\n"),
    provider: "not transcribed (duration limit)",
    kind: "audio",
    filename: `${stripKnownExtension(archived.filename)}.archive-note.txt`,
    label: "Voice note",
    transcriptionStatus: "skipped_duration_limit",
  };
}

function skippedUnavailableExtraction(input: TaskJobInput, archived: ArchivedMediaInput): MediaExtraction {
  // EPIC-24 M37: Phylax files a note it could not transcribe (after its retries) with the reason as its
  // transcription provider, "not transcribed: <reason> after N tries, last <provider>".
  const reason = input.transcriptionProvider?.trim().match(/^not transcribed: (.{1,300})$/i)?.[1];
  return {
    body: [
      reason
        ? `Not transcribed: ${reason}. The audio is kept at the raw audio archive link in this evidence entry.`
        : "This voice note was archived without another transcription attempt because the authenticated channel reported transcription unavailable.",
      "Use the raw audio archive link in this evidence entry for separate processing.",
    ].join("\n"),
    provider: reason ? `not transcribed (${reason})` : "not transcribed (channel unavailable)",
    kind: "audio",
    filename: `${stripKnownExtension(archived.filename)}.archive-note.txt`,
    label: "Voice note",
    transcriptionStatus: "skipped_unavailable",
  };
}

async function extractVisualMedia(
  engine: BrainEngine,
  archived: ArchivedMediaInput,
): Promise<{ body: string; provider: string; kind: "image" | "pdf"; filename: string; label: string }> {
  const result = await extractArtifact({
    data: archived.data,
    fileName: archived.filename,
    mimeType: archived.mediaType,
    engine,
  });
  return {
    body: result.body,
    provider: result.provider ?? result.kind,
    kind: result.kind === "pdf" ? "pdf" : "image",
    filename: `${stripKnownExtension(archived.filename)}.extraction.txt`,
    label: result.kind === "pdf" ? "PDF/document" : "Screenshot/image",
  };
}

function extractTextMedia(archived: ArchivedMediaInput): { body: string; provider: string; kind: "text"; filename: string; label: string } {
  const body = archived.data.toString("utf8").trim();
  if (!body.trim()) throw new Error(`text extraction failed for ${archived.filename}: no text found`);
  return {
    body,
    provider: "plain text",
    kind: "text",
    filename: `${stripKnownExtension(archived.filename)}.extraction.txt`,
    label: "Document/link",
  };
}

function receiptSource(input: TaskJobInput): MediaIngestReceipt["source"] {
  return {
    ...(input.filename ? { filename: input.filename } : {}),
    ...(input.sourceHint ? { sourceHint: input.sourceHint } : {}),
    ...(input.senderTimestamp ? { senderTimestamp: input.senderTimestamp } : {}),
    ...(input.contentHint ? { contentHint: input.contentHint } : {}),
    ...(input.mediaHints ? { hints: input.mediaHints } : {}),
    ...(input.sourceApp ? { app: input.sourceApp } : {}),
  };
}

const DRIVE_FILE_REFERENCE_PREFIXES = ["drive://file/", "drive:", "google-drive:", "gdrive:"] as const;

export interface TaskJobAdmissionRejection {
  code: "hosted_drive_source_disabled";
  message: string;
}

export function isDriveFileReference(bytesRef: string | undefined): boolean {
  return Boolean(bytesRef && DRIVE_FILE_REFERENCE_PREFIXES.some((prefix) => bytesRef.startsWith(prefix)));
}

function driveFileIdFromRef(bytesRef: string | undefined): string | null {
  if (!bytesRef) return null;
  for (const prefix of DRIVE_FILE_REFERENCE_PREFIXES) {
    if (bytesRef.startsWith(prefix)) return bytesRef.slice(prefix.length);
  }
  return null;
}

function inferMimeType(input: TaskJobInput, filename: string, observed: string | null): string {
  if (observed && observed !== "application/octet-stream") return observed;
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf") || input.mediaType === "pdf") return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".ogg") || lower.endsWith(".oga")) return "audio/ogg";
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (input.mediaType === "audio") return "audio/ogg";
  if (input.mediaType === "screenshot" || input.mediaType === "image") return "image/png";
  if (input.mediaType === "document" || input.mediaType === "link") return "text/plain";
  return observed || "application/octet-stream";
}

function isTextMimeType(mediaType: string): boolean {
  return mediaType.startsWith("text/") || ["application/json", "application/xml", "application/x-yaml"].includes(mediaType);
}

function stripKnownExtension(filename: string): string {
  return filename.replace(/\.[A-Za-z0-9]{1,8}$/, "") || "artifact";
}

function allowanceExhaustedMediaReceipt(
  input: TaskJobInput,
  rawArtifact: ArtifactArchiveHandle | null,
  block: { message: string; resetsAt: string },
): MediaIngestReceipt {
  return {
    status: "done",
    code: "ai_allowance_exhausted",
    message: rawArtifact
      ? aiAllowanceArchivedMediaMessage(block.resetsAt)
      : block.message,
    mediaType: input.mediaType ?? "unknown",
    source: {
      ...(input.filename ? { filename: input.filename } : {}),
      ...(input.sourceHint ? { sourceHint: input.sourceHint } : {}),
      ...(input.senderTimestamp ? { senderTimestamp: input.senderTimestamp } : {}),
      ...(input.contentHint ? { contentHint: input.contentHint } : {}),
      ...(input.mediaHints ? { hints: input.mediaHints } : {}),
    },
    rawArtifact: { handle: rawArtifact?.uri ?? null, archiveUrl: rawArtifact?.url ?? null },
    extraction: { handle: null, provider: null },
    digest: { evidenceRef: null, pagesTouched: [], revision: null, urls: [] },
  };
}

function mediaIngestUnavailableReceipt(input: TaskJobInput, rawArtifact: ArtifactArchiveHandle | null = null): MediaIngestReceipt {
  return {
    status: "error",
    code: "media_ingest_processor_unavailable",
    message:
      "Media ingest MCP seam accepted the job, but raw artifact archive, transcription/OCR/extraction, and digest processors are not wired in this instance yet. Implement #660-#662 adapters before treating media ingest as green.",
    mediaType: input.mediaType ?? "unknown",
    source: {
      ...(input.filename ? { filename: input.filename } : {}),
      ...(input.sourceHint ? { sourceHint: input.sourceHint } : {}),
      ...(input.senderTimestamp ? { senderTimestamp: input.senderTimestamp } : {}),
      ...(input.contentHint ? { contentHint: input.contentHint } : {}),
      ...(input.mediaHints ? { hints: input.mediaHints } : {}),
    },
    rawArtifact: { handle: rawArtifact?.uri ?? null, archiveUrl: rawArtifact?.url ?? rawArtifact?.uri ?? null },
    extraction: {
      handle: null,
      transcriptHandle: input.mediaType === "audio" ? null : undefined,
      ocrHandle: input.mediaType === "screenshot" || input.mediaType === "image" ? null : undefined,
      provider: null,
    },
    digest: { evidenceRef: null, pagesTouched: [], revision: null, urls: [] },
    nextAdapterIssues: ["https://github.com/zenod-ai/zenod/issues/660", "https://github.com/zenod-ai/zenod/issues/661", "https://github.com/zenod-ai/zenod/issues/662"],
  };
}

/** The feature a job's model calls are counted and capped as (limits.ts). */
export interface RefileUnfiledCounts {
  /** Log entries filed nowhere. */
  found: number;
  /** New filing jobs queued for entries that had none. */
  queued: number;
  /** Earlier filing jobs that had ended without filing, put back once. */
  requeued: number;
  /** Entries whose filing job is already queued or running. */
  active: number;
  /** Entries the sweep already tried once. */
  alreadyTried: number;
}

export function featureForJob(kind: TaskJobKind): UsageFeature {
  if (kind === "chat" || kind === "task") return "chat";
  if (kind === "desk_job" || kind === "work") return "desk";
  return "filing";
}
