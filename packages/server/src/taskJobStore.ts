import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { MemoryContentType, Reply, StoreResult, Surface, TaskingReply, VaultRevision, WorkResult } from "zenod";
import { ReceiptWorkerUnavailable, receiptsOffThread } from "./receiptsOffThread.js";
import { openZenodSqlite } from "./sqlite.js";

/**
 * Durable queue for long-running agentic MCP jobs (task_brain → handleTasking,
 * run_task → work, store_memory → store) — its own SQLite file on the /data
 * volume. The MCP tools
 * enqueue and return a job id at once; a background worker (taskJobQueue.ts)
 * drains it one at a time, fully decoupled from the HTTP connection; the caller
 * polls get_task_result. This is the fix for concurrent MCP calls timing out:
 * each agentic turn runs a multi-minute LLM loop and the vault is a single
 * serialized writer, so holding the HTTP request open never scaled — fan-out
 * callers blew past the MCP client / reverse-proxy idle timeout. A restart
 * marks in-flight jobs "interrupted" (not stuck "running") so they're visible.
 */

export type TaskJobKind = "chat" | "task" | "work" | "store" | "media_ingest" | "enrich_memory" | "tree_sweep" | "desk_job";

export type TaskJobStatus = "queued" | "running" | "done" | "error" | "interrupted";

/** Non-terminal state a boot-time restart should surface as interrupted. */
const IN_FLIGHT_STATE = "running" as const;

// C-27 / #580 and D21 — "acknowledged writes are never lost". Durable capture jobs
// (`store` and `media_ingest`) interrupted by a restart are RE-QUEUED so the worker
// resumes/retries them to completion with the normal receipt. The retry bound prevents
// a repeatedly crashing job from looping forever.
const MAX_CAPTURE_RESUME_ATTEMPTS = 3;
/** A save that can run again without writing its Log entry twice: a voice note (keyed by its job key) or a store with a sourceId. */
const RERUNNABLE_CAPTURE = "(kind='media_ingest' OR (kind='store' AND COALESCE(json_extract(input_json, '$.sourceId'), '') <> ''))";
const MAX_FILING_RESUME_ATTEMPTS = 1;
export const TASK_JOB_LEASE_MS = 4 * 60_000;

export interface TaskJobInput {
  /** Only conversational capture jobs request the existing filing notification. */
  notifyCaptureCompletion?: boolean;
  /** chat/task: the instruction sent through the shared conversational/tasking loop. */
  text?: string;
  /** chat/task: correlation/thread key; defaults to "mcp". */
  conversationKey?: string;
  /** work: the objective to accomplish. */
  objective?: string;
  /** work: the user-approved plan (absent → propose mode). */
  plan?: string;
  /** store: the memory content to file through the librarian pipeline. */
  content?: string;
  /** Host-owned semantic transcript offsets preserved through the durable job. */
  semanticRange?: { start: number; end: number };
  /** store: optional filing hints. */
  hints?: string[];
  /** store: force verbatim evidence recording. */
  verbatim?: boolean;
  /** store: structural origin supplied by the integration. */
  source?: Surface;
  /** store: structural content type supplied by the integration. */
  contentType?: MemoryContentType;
  /** store: original source timestamp. */
  capturedAt?: string;
  /** store: stable source/provider entry identifier. */
  sourceId?: string;
  /** store (EPIC-20 A8): ids of the subscriptions a typed reply word matched; once kept, only they are told (subscribers.ts). */
  announceTo?: string[];
  /** chat, store, media_ingest (EPIC-20 A9): the account's WhatsApp number the message was sent TO; told to subscribers as note.to_number. */
  toNumber?: string;
  /** media_ingest: artifact class. */
  mediaType?: "audio" | "screenshot" | "image" | "pdf" | "document" | "link";
  /** media_ingest: fetchable raw artifact URL. */
  artifactUrl?: string;
  /** media_ingest: opaque staged-bytes reference from a transport/archive. */
  bytesRef?: string;
  /** media_ingest: original filename if known. */
  filename?: string;
  /** media_ingest: caller/source context. */
  sourceHint?: string;
  /** media_ingest: user filing/digest context. */
  contentHint?: string;
  /** media_ingest/audio: transcript already produced by the authenticated channel transport. */
  providedTranscript?: string;
  /** media_ingest/audio: provider label for the supplied transcript. */
  transcriptionProvider?: string;
  /** media_ingest/audio: best-effort duration probed by the channel transport. */
  audioDurationSeconds?: number | null;
  /** media_ingest/audio: use supplied text or intentionally skip transcription at the duration limit. */
  transcriptionDisposition?: "provided" | "skip_duration_limit" | "skip_unavailable";
  /** media_ingest: original sender/source timestamp. */
  senderTimestamp?: string;
  /** media_ingest: optional filing hints. */
  mediaHints?: string[];
  /** media_ingest (EPIC-21 V1): the app a forwarded voice note was recorded in, e.g. "EpicTeam Chat". */
  sourceApp?: string;
  /** media_ingest (EPIC-21 V1): the OAuth client that forwarded it; its own subscriptions are not told about it. */
  forwardedBy?: string;
  /** enrich_memory: exact already-committed immutable evidence entry. */
  evidenceRef?: string;
  /** desk_job (EPIC-14 S3): the person's request, in their words. */
  deskRequest?: string;
  /** desk_job: a plan the person said yes to (a big job's plan card); applied as is. */
  deskPlan?: import("zenod").DeskPlan;
  /** desk_job: the inbox item this job reports to, when it is not the job's own (a yes on a plan card). */
  deskItemKey?: string;
}

export interface MediaIngestReceipt {
  status: "done" | "error";
  code?: "media_ingest_processor_unavailable" | "unsupported_media_type" | "ai_allowance_exhausted";
  message: string;
  mediaType: string;
  source: {
    filename?: string;
    sourceHint?: string;
    senderTimestamp?: string;
    contentHint?: string;
    hints?: string[];
    /** EPIC-21 V1: the app a forwarded voice note came from. */
    app?: string;
  };
  rawArtifact: {
    handle: string | null;
    archiveUrl: string | null;
    sha256?: string;
  };
  extraction: {
    handle: string | null;
    transcriptHandle?: string | null;
    ocrHandle?: string | null;
    archiveUrl?: string | null;
    provider: string | null;
    transcriptionStatus?: "transcribed" | "skipped_duration_limit" | "skipped_unavailable";
    durationSeconds?: number | null;
  };
  digest: {
    evidenceRef: string | null;
    evidenceUrl?: string;
    pagesTouched: string[];
    pageUrls?: string[];
    revision: VaultRevision | null;
    urls: string[];
    commitSha?: string | null;
    githubUrls?: string[];
    filing?: "filed" | "uncertain" | "inbox" | "pending";
    /** Durable background semantic filing job; capture is already saved. */
    enrichmentJobId?: string;
  };
  nextAdapterIssues?: string[];
}

export type TaskJobResult = Reply | TaskingReply | WorkResult | StoreResult | MediaIngestReceipt | TreeSweepJobResult | import("./memoryDesk.js").DeskJobReceipt;

/**
 * Weekly tree sweep receipt (EPIC-9 E9-2d). Counts and the vault revision only:
 * stale-root names and duplicate titles live in the user's vault proposals page.
 */
export interface TreeSweepJobResult {
  kind: "tree_sweep";
  status: "swept" | "skipped";
  reason?: string;
  counts?: import("zenod").TreeSweepCounts;
  committed: boolean;
  revision: string | null;
}

export interface TaskJob {
  id: string;
  kind: TaskJobKind;
  /** Durable caller identity for capture replay and legacy provenance recovery. */
  idempotencyKey: string | null;
  /** Unique generation of this claim, distinct even when the same process reclaims a job. */
  claimToken: string | null;
  input: TaskJobInput;
  status: TaskJobStatus;
  result: TaskJobResult | null;
  error: string | null;
  /** How many times a boot-time restart resumed this job (C-27). */
  attempts: number;
  createdAt: number;
  updatedAt: number;
}

interface Row {
  id: string;
  kind: string;
  idempotency_key: string | null;
  claim_token?: string | null;
  input_json: string;
  status: string;
  result_json: string | null;
  error: string | null;
  attempts: number | null;
  created_at: number;
  updated_at: number;
}

function rowToJob(row: Row): TaskJob {
  return {
    id: row.id,
    kind: row.kind as TaskJobKind,
    idempotencyKey: row.idempotency_key,
    claimToken: row.claim_token ?? null,
    input: JSON.parse(row.input_json || "{}") as TaskJobInput,
    status: row.status as TaskJobStatus,
    result: row.result_json ? (JSON.parse(row.result_json) as TaskJobResult) : null,
    error: row.error,
    attempts: row.attempts ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * A capture job the vault guard refused with filing_recovery_pending. Vault recovery requeues exactly these
 * (requeueFilingRecoveryBlocked), so a poller must see it as still pending, not failed (ZAL-A8: Phylax took the
 * transient error as final and never sent the "Saved" receipt once the job was replayed).
 */
export function awaitingVaultRecovery(job: Pick<TaskJob, "status" | "kind" | "error">): boolean {
  return job.status === "error" && (job.kind === "store" || job.kind === "media_ingest" || job.kind === "enrich_memory")
    && Boolean(job.error?.includes("filing_recovery_pending"));
}

/**
 * EPIC-24 M31: a person's save (store, media_ingest) and their chats never wait behind background filing. After a
 * vault block 260 requeued enrichments held 33 real saves for hours; background filing and the weekly sweep now
 * go after everything else, each group oldest first.
 */
const BACKGROUND_FIRST_LAST = "(CASE WHEN kind IN ('enrich_memory', 'tree_sweep') THEN 1 ELSE 0 END)";

export interface TaskJobPatch {
  status?: TaskJobStatus;
  result?: TaskJobResult | null;
  error?: string | null;
}

/**
 * The receipts query. With an evidence ref, `instr(result_json, <the ref as JSON wrote it>)` is checked first: it
 * reads only the small result and skips the JSON parse (and the note text in `input_json`) of every other job.
 */
export function captureReceiptsSql(withEvidenceRef: boolean): string {
  return `SELECT * FROM (
        SELECT id, kind, idempotency_key, status, attempts, created_at, updated_at,
          CASE WHEN json_type(result_json, '$.evidenceRef') = 'text' THEN json_extract(result_json, '$.evidenceRef')
               WHEN json_type(result_json, '$.digest.evidenceRef') = 'text' THEN json_extract(result_json, '$.digest.evidenceRef') END AS evidence_ref,
          CASE WHEN json_type(result_json, '$.evidenceUrl') = 'text' THEN json_extract(result_json, '$.evidenceUrl')
               WHEN json_type(result_json, '$.digest.evidenceUrl') = 'text' THEN json_extract(result_json, '$.digest.evidenceUrl') END AS evidence_url,
          CASE WHEN json_type(result_json, '$.revision') = 'object' THEN json_extract(result_json, '$.revision')
               WHEN json_type(result_json, '$.digest.revision') = 'object' THEN json_extract(result_json, '$.digest.revision') END AS revision_json,
          json_extract(input_json, '$.source') AS source, json_extract(input_json, '$.sourceHint') AS source_hint,
          json_extract(input_json, '$.contentType') AS content_type, json_extract(input_json, '$.mediaType') AS media_type,
          json_extract(input_json, '$.capturedAt') AS captured_at, json_extract(input_json, '$.senderTimestamp') AS sender_timestamp,
          json_extract(input_json, '$.sourceId') AS source_id, json_type(input_json, '$.verbatim') AS verbatim
        FROM task_jobs
        WHERE tenant_id=? AND status='done' AND kind IN ('store', 'media_ingest')${withEvidenceRef ? " AND instr(result_json, ?) > 0" : ""}
          AND result_json IS NOT NULL AND json_valid(result_json) AND json_valid(input_json)
      ) WHERE evidence_ref IS NOT NULL${withEvidenceRef ? " AND evidence_ref=?" : ""}`;
}

/** The text a JSON string holds for `value`, without its quotes: how `result_json` spells an evidence ref. */
export function jsonTextOf(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

type ReceiptRow = Record<string, string | number | null>;

function receiptRowToJob(row: ReceiptRow): TaskJob {
  const text = (value: string | number | null | undefined) => (typeof value === "string" ? value : undefined);
  const input: TaskJobInput = {};
  const set = <K extends keyof TaskJobInput>(key: K, value: TaskJobInput[K] | undefined) => { if (value !== undefined) input[key] = value; };
  set("source", text(row.source) as TaskJobInput["source"]);
  set("sourceHint", text(row.source_hint));
  set("contentType", text(row.content_type) as TaskJobInput["contentType"]);
  set("mediaType", text(row.media_type) as TaskJobInput["mediaType"]);
  set("capturedAt", text(row.captured_at));
  set("senderTimestamp", text(row.sender_timestamp) as TaskJobInput["senderTimestamp"]);
  set("sourceId", text(row.source_id));
  if (row.verbatim === "true" || row.verbatim === "false") input.verbatim = row.verbatim === "true";
  const result: Record<string, unknown> = { evidenceRef: row.evidence_ref };
  if (typeof row.evidence_url === "string") result.evidenceUrl = row.evidence_url;
  if (typeof row.revision_json === "string") result.revision = JSON.parse(row.revision_json);
  return {
    id: String(row.id),
    kind: row.kind as TaskJobKind,
    idempotencyKey: text(row.idempotency_key) ?? null,
    claimToken: null,
    input,
    status: "done",
    result: result as unknown as TaskJobResult,
    error: null,
    attempts: Number(row.attempts ?? 0),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function receiptRowsToJobs(rows: ReceiptRow[]): TaskJob[] {
  return rows.map(receiptRowToJob);
}

/** The same, handing the thread back every ~20 ms: a tenant's whole capture history is one array of rows. */
async function receiptRowsToJobsInSlices(rows: ReceiptRow[]): Promise<TaskJob[]> {
  const jobs: TaskJob[] = [];
  let sliceStart = Date.now();
  for (let i = 0; i < rows.length; i += 1) {
    jobs.push(receiptRowToJob(rows[i]!));
    if (i % 64 === 63 && Date.now() - sliceStart >= 20) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      sliceStart = Date.now();
    }
  }
  return jobs;
}

function receiptParams(tenantId: string, evidenceRef: string | undefined): string[] {
  return evidenceRef === undefined ? [tenantId] : [tenantId, jsonTextOf(evidenceRef), evidenceRef];
}

export class TaskJobStore {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private readonly tenantId: string;
  /** The tenant this store belongs to (log lines name it; EPIC-24 M25). */
  get tenant(): string { return this.tenantId; }
  private readonly ownerId = randomUUID();
  /** Receipt reads in flight, by evidence ref: a second caller of the same read shares it. */
  private readonly receiptReads = new Map<string, Promise<TaskJob[]>>();

  constructor(path: string, tenantId = "standalone", now: () => number = Date.now) {
    const normalizedTenantId = tenantId.trim();
    if (!normalizedTenantId) throw new Error("TaskJobStore tenantId must not be empty");
    this.tenantId = normalizedTenantId;
    this.dbPath = path;
    this.db = openZenodSqlite(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS task_jobs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'standalone',
        idempotency_key TEXT,
        kind TEXT NOT NULL,
        input_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL,
        result_json TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    const migrations = [
      `ALTER TABLE task_jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE task_jobs ADD COLUMN tenant_id TEXT`,
      `ALTER TABLE task_jobs ADD COLUMN idempotency_key TEXT`,
      `ALTER TABLE task_jobs ADD COLUMN owner_id TEXT`,
      `ALTER TABLE task_jobs ADD COLUMN claim_token TEXT`,
      `ALTER TABLE task_jobs ADD COLUMN lease_expires_at INTEGER`,
      `ALTER TABLE task_jobs ADD COLUMN swept_at INTEGER`,
    ];
    for (const migration of migrations) {
      try {
        this.db.exec(migration);
      } catch {
        // column already exists
      }
    }
    // A legacy database belongs to the runtime opening it. New writes always set
    // tenant_id explicitly; this backfill is only for rows predating D14.
    this.db.prepare(`UPDATE task_jobs SET tenant_id=? WHERE tenant_id IS NULL OR tenant_id=''`).run(this.tenantId);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS task_jobs_tenant_status
        ON task_jobs(tenant_id, status, created_at);
      CREATE INDEX IF NOT EXISTS task_jobs_tenant_created
        ON task_jobs(tenant_id, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS task_jobs_tenant_idempotency
        ON task_jobs(tenant_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
    `);
    this.recoverExpiredRunning(now());
  }

  /**
   * Recover only claims whose owner lease has expired. A rolling replacement
   * may open this database while the previous process is still serving, so
   * startup alone is not evidence that a running job was interrupted.
   */
  recoverExpiredRunning(now: number = Date.now()): void {
    // C-27 / #580 and D21 — expired durable-capture claims are re-queued so a
    // surviving worker resumes them, bounded by MAX_CAPTURE_RESUME_ATTEMPTS.
    this.db
      .prepare(
        `UPDATE task_jobs
         SET status='queued',
             attempts=attempts+1,
             owner_id=NULL,
             claim_token=NULL,
             lease_expires_at=NULL,
             updated_at=?
         WHERE tenant_id=? AND status=? AND kind IN ('store', 'media_ingest', 'enrich_memory') AND attempts < ?
           AND (lease_expires_at IS NULL OR lease_expires_at<=?)`,
      )
      .run(now, this.tenantId, IN_FLIGHT_STATE, MAX_CAPTURE_RESUME_ATTEMPTS, now);
    // Everything else still in-flight (non-write jobs — their durability lives in the
    // executor; and capture jobs that exhausted their retries) is surfaced as
    // interrupted so the caller's poll resolves instead of hanging.
    this.db
      .prepare(
        `UPDATE task_jobs
           SET status='interrupted',
               error=CASE WHEN kind IN ('store', 'media_ingest', 'enrich_memory')
                          THEN 'interrupted by a server restart (gave up after ' || attempts || ' retries)'
                          ELSE 'interrupted by a server restart' END,
               owner_id=NULL,
               claim_token=NULL,
               lease_expires_at=NULL,
               updated_at=?
         WHERE tenant_id=? AND status=?
           AND (lease_expires_at IS NULL OR lease_expires_at<=?)`,
      )
      .run(now, this.tenantId, IN_FLIGHT_STATE, now);
  }

  enqueue(
    kind: TaskJobKind,
    input: TaskJobInput,
    idempotencyKey?: string,
    now: number = Date.now(),
  ): TaskJob {
    const normalizedKey = idempotencyKey?.trim();
    if (idempotencyKey !== undefined && !normalizedKey) {
      throw new Error("idempotencyKey must not be empty");
    }
    if (normalizedKey && normalizedKey.length > 512) {
      throw new Error("idempotencyKey must be at most 512 characters");
    }
    if (normalizedKey && kind !== "chat" && kind !== "store" && kind !== "media_ingest" && kind !== "enrich_memory" && kind !== "tree_sweep") {
      throw new Error("idempotencyKey is only supported for durable channel/capture jobs and the weekly tree sweep");
    }

    const id = randomUUID();
    if (normalizedKey) {
      this.db
        .prepare(
          `INSERT INTO task_jobs
             (id, tenant_id, idempotency_key, kind, input_json, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)
           ON CONFLICT DO NOTHING`,
        )
        .run(id, this.tenantId, normalizedKey, kind, JSON.stringify(input), now, now);
      // EPIC-21 V7: a store job that ended without writing (error, or interrupted past its retries) runs again when
      // the caller resends it under the same key, as long as it carries a sourceId: capture finds an entry already
      // written under that sourceId and returns it, so the retry never writes the Log entry twice. Without this a
      // transient failure (a .git/config lock on 2026-11-11) kept the dead receipt for that key forever.
      // E0-S12: a voice note (media_ingest) too: its Log entry is keyed by this idempotency key (captureIdentity), so
      // a rerun finds the entry it may have written. Phylax's kept-safe retries got the dead job back for ever.
      this.db
        .prepare(
          `UPDATE task_jobs SET status='queued', attempts=0, error=NULL, owner_id=NULL, claim_token=NULL,
             lease_expires_at=NULL, updated_at=?
           WHERE tenant_id=? AND idempotency_key=? AND status IN ('error','interrupted') AND ${RERUNNABLE_CAPTURE}`,
        )
        .run(now, this.tenantId, normalizedKey);
      const existing = this.db
        .prepare(`SELECT * FROM task_jobs WHERE tenant_id=? AND idempotency_key=?`)
        .get(this.tenantId, normalizedKey) as Row | undefined;
      if (!existing) throw new Error("Failed to resolve idempotent capture job");
      return rowToJob(existing);
    }

    this.db
      .prepare(
        `INSERT INTO task_jobs
           (id, tenant_id, idempotency_key, kind, input_json, status, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, 'queued', ?, ?)`,
      )
      .run(id, this.tenantId, kind, JSON.stringify(input), now, now);
    return this.get(id)!;
  }

  /** EPIC-24 M2: saves (store, media_ingest) still queued or running that arrived before `before`. */
  stuckCaptures(before: number): { count: number; oldestAt: number | null } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM task_jobs
         WHERE tenant_id=? AND kind IN ('store', 'media_ingest') AND status IN ('queued', 'running') AND created_at<?`,
      )
      .get(this.tenantId, before) as { n: number; oldest: number | null } | undefined;
    return { count: Number(row?.n ?? 0), oldestAt: row?.oldest ?? null };
  }

  /** Oldest queued job, or null. The worker drains these one at a time. */
  nextQueued(): TaskJob | null {
    const row = this.db
      .prepare(
        `SELECT * FROM task_jobs
         WHERE tenant_id=? AND status='queued'
         ORDER BY ${BACKGROUND_FIRST_LAST}, created_at ASC LIMIT 1`,
      )
      .get(this.tenantId) as Row | undefined;
    return row ? rowToJob(row) : null;
  }

  /**
   * Atomically take ownership of the oldest queued job. The status predicate is
   * repeated on the UPDATE so separate processes cannot both execute one row.
   */
  claimNextQueued(now: number = Date.now(), kinds?: readonly TaskJobKind[]): TaskJob | null {
    if (kinds?.length === 0) return null;
    const kindFilter = kinds?.length
      ? ` AND kind IN (${kinds.map(() => "?").join(", ")})`
      : "";
    const kindArgs = kinds ? [...kinds] : [];
    const row = this.db
      .prepare(
        `UPDATE task_jobs
         SET status='running', owner_id=?, claim_token=?, lease_expires_at=?, updated_at=?
         WHERE tenant_id=? AND status='queued' AND id=(
           SELECT id FROM task_jobs
           WHERE tenant_id=? AND status='queued'${kindFilter}
           ORDER BY ${BACKGROUND_FIRST_LAST}, created_at ASC
           LIMIT 1
         )
         RETURNING *`,
      )
      .get(this.ownerId, randomUUID(), now + TASK_JOB_LEASE_MS, now, this.tenantId, this.tenantId, ...kindArgs) as Row | undefined;
    return row ? rowToJob(row) : null;
  }

  renewClaim(claim: Pick<TaskJob, "id" | "claimToken">, now: number = Date.now()): boolean {
    const result = this.db
      .prepare(
        `UPDATE task_jobs
         SET lease_expires_at=?, updated_at=?
         WHERE tenant_id=? AND id=? AND status='running' AND owner_id=? AND claim_token=? AND lease_expires_at>?`,
      )
      .run(now + TASK_JOB_LEASE_MS, now, this.tenantId, claim.id, this.ownerId, claim.claimToken, now);
    return result.changes === 1;
  }

  /**
   * EPIC-24 M35: at shutdown, put a filing job this process is still running back in the queue so the replacement
   * runs it (same job, same idempotency key; the claim is cleared, so a late result from this process is ignored
   * and its next fence throws task_job_claim_lost). Not a failure: the retry count is not touched. Chat and
   * desk jobs are left to the restart's own interrupted mark, because running them twice is not safe.
   */
  handBack(claim: Pick<TaskJob, "id" | "claimToken">, now: number = Date.now()): boolean {
    return this.db.prepare(`UPDATE task_jobs SET status='queued', owner_id=NULL, claim_token=NULL, lease_expires_at=NULL, updated_at=?
      WHERE tenant_id=? AND id=? AND status='running' AND owner_id=? AND claim_token=?
      AND kind IN ('store', 'media_ingest', 'enrich_memory')`)
      .run(now, this.tenantId, claim.id, this.ownerId, claim.claimToken).changes === 1;
  }

  /** Execution/publish fence; lease expiry is final even before another worker recovers it. */
  assertClaim(claim: Pick<TaskJob, "id" | "claimToken">, now: number = Date.now()): void {
    const live = this.db.prepare(`SELECT 1 FROM task_jobs WHERE tenant_id=? AND id=?
      AND status='running' AND owner_id=? AND claim_token=? AND lease_expires_at>?`)
      .get(this.tenantId, claim.id, this.ownerId, claim.claimToken, now);
    if (!live) throw new Error("task_job_claim_lost");
  }

  /** Bounded retry of transient unfinished filing; uncertainty requires new context. */
  resumePending(claim: Pick<TaskJob, "id" | "claimToken">, result: StoreResult, now: number = Date.now()): boolean {
    return result.filing === "pending" && this.requeueFiling(claim, JSON.stringify(result), null, now);
  }

  /** Retry a typed provider recovery failure without inventing a publication receipt. */
  resumePublicationFailure(claim: Pick<TaskJob, "id" | "claimToken">, error: string, now: number = Date.now()): boolean {
    return this.requeueFiling(claim, null, error, now);
  }

  private requeueFiling(claim: Pick<TaskJob, "id" | "claimToken">, resultJson: string | null, error: string | null, now: number): boolean {
    return this.db.prepare(`UPDATE task_jobs SET status='queued', result_json=COALESCE(?,result_json), error=?, attempts=attempts+1,
      owner_id=NULL, claim_token=NULL, lease_expires_at=NULL, updated_at=?
      WHERE tenant_id=? AND id=? AND kind='enrich_memory' AND status='running' AND owner_id=?
      AND claim_token=? AND lease_expires_at>? AND attempts<?`)
      .run(resultJson, error, now, this.tenantId, claim.id, this.ownerId, claim.claimToken, now, MAX_FILING_RESUME_ATTEMPTS).changes === 1;
  }

  /** Newest-first enrich_memory jobs for one evidence entry (any status), for interrupted-filing recovery. */
  enrichmentJobsFor(evidenceRef: string): TaskJob[] {
    const rows = this.db
      .prepare(`SELECT * FROM task_jobs WHERE tenant_id=? AND kind='enrich_memory' AND json_extract(input_json, '$.evidenceRef')=? ORDER BY created_at DESC`)
      .all(this.tenantId, evidenceRef) as unknown as Row[];
    return rows.map(rowToJob);
  }

  /**
   * Put a finished-without-success enrichment (error/interrupted, or done with a filing still owed) back in the
   * queue with a fresh retry budget. Never touches a job that is queued or running.
   */
  requeueForRecovery(id: string, now: number = Date.now()): boolean {
    return this.db.prepare(`UPDATE task_jobs SET status='queued', attempts=0, error=NULL, owner_id=NULL, claim_token=NULL,
      lease_expires_at=NULL, updated_at=? WHERE tenant_id=? AND id=? AND status NOT IN ('queued','running')`)
      .run(now, this.tenantId, id).changes === 1;
  }

  /**
   * Capture jobs that failed only because an interrupted filing blocked the vault. Nothing was written before the
   * guard tripped, so re-running them is idempotent (same job id, same idempotency key, no duplicate evidence).
   */
  requeueFilingRecoveryBlocked(now: number = Date.now()): number {
    return Number(this.db.prepare(`UPDATE task_jobs SET status='queued', attempts=0, error=NULL, owner_id=NULL, claim_token=NULL,
      lease_expires_at=NULL, updated_at=? WHERE tenant_id=? AND status='error'
      AND kind IN ('store','media_ingest','enrich_memory') AND error LIKE '%filing_recovery_pending%'`)
      .run(now, this.tenantId).changes);
  }

  /**
   * E0-S12: saves a crash loop killed (each restart retried them until they gave up) run once more after the
   * service is healthy again. Only recent ones, each at most once (swept_at), and only saves whose rerun finds the
   * Log entry it may already have written; on 6 Dec three of Jordi's WhatsApp voice notes were lost this way.
   */
  requeueCrashInterruptedCaptures(sinceMs: number = 48 * 60 * 60_000, now: number = Date.now()): number {
    return Number(this.db.prepare(`UPDATE task_jobs SET status='queued', attempts=0, error=NULL, owner_id=NULL, claim_token=NULL,
      lease_expires_at=NULL, swept_at=?, updated_at=? WHERE tenant_id=? AND status='interrupted' AND swept_at IS NULL
      AND error LIKE 'interrupted by a server restart (gave up%' AND updated_at>=? AND ${RERUNNABLE_CAPTURE}`)
      .run(now, now, this.tenantId, now - sinceMs).changes);
  }

  /** EPIC-24 M3: the unfiled-entry sweep queued this filing job once; it does not queue it again. */
  markSwept(id: string, now: number = Date.now()): void {
    this.db.prepare(`UPDATE task_jobs SET swept_at=? WHERE tenant_id=? AND id=?`).run(now, this.tenantId, id);
  }

  /**
   * EPIC-24 M3: put an ended filing job back once for the unfiled-entry sweep, marked swept, with a fresh retry
   * budget and without the chat "filed" notification (a back-fill must not message the person per note).
   */
  requeueSwept(id: string, now: number = Date.now()): boolean {
    return this.db.prepare(`UPDATE task_jobs SET status='queued', attempts=0, error=NULL, owner_id=NULL, claim_token=NULL,
      lease_expires_at=NULL, swept_at=?, input_json=json_remove(input_json, '$.notifyCaptureCompletion'), updated_at=?
      WHERE tenant_id=? AND id=? AND kind='enrich_memory' AND status NOT IN ('queued','running') AND swept_at IS NULL`)
      .run(now, now, this.tenantId, id).changes === 1;
  }

  wasSwept(id: string): boolean {
    const row = this.db.prepare(`SELECT swept_at FROM task_jobs WHERE tenant_id=? AND id=?`).get(this.tenantId, id) as { swept_at: number | null } | undefined;
    return row?.swept_at != null;
  }

  nextRunningLeaseExpiry(): number | null {
    const row = this.db
      .prepare(
        `SELECT MIN(lease_expires_at) AS lease_expires_at
         FROM task_jobs
         WHERE tenant_id=? AND status='running' AND lease_expires_at IS NOT NULL`,
      )
      .get(this.tenantId) as { lease_expires_at: number | null };
    return row.lease_expires_at;
  }

  get(id: string): TaskJob | null {
    const row = this.db
      .prepare(`SELECT * FROM task_jobs WHERE tenant_id=? AND id=?`)
      .get(this.tenantId, id) as Row | undefined;
    return row ? rowToJob(row) : null;
  }

  getByIdempotencyKey(key: string): TaskJob | null {
    const row = this.db
      .prepare(`SELECT * FROM task_jobs WHERE tenant_id=? AND idempotency_key=?`)
      .get(this.tenantId, key) as Row | undefined;
    return row ? rowToJob(row) : null;
  }

  /** This tenant's newest job of one kind (the tree sweep's last run), or null. */
  latestOfKind(kind: TaskJobKind): TaskJob | null {
    const row = this.db
      .prepare(`SELECT * FROM task_jobs WHERE tenant_id=? AND kind=? ORDER BY created_at DESC LIMIT 1`)
      .get(this.tenantId, kind) as Row | undefined;
    return row ? rowToJob(row) : null;
  }

  /** Evidence refs of capture filings still queued or running (the sweep leaves their receipts alone). */
  activeFilingEvidenceRefs(): string[] {
    const rows = this.db
      .prepare(`SELECT input_json FROM task_jobs WHERE tenant_id=? AND status IN ('queued', 'running') AND kind='enrich_memory'`)
      .all(this.tenantId) as Array<{ input_json: string }>;
    return rows.flatMap((row) => {
      try {
        const ref = (JSON.parse(row.input_json) as TaskJobInput).evidenceRef;
        return typeof ref === "string" ? [ref] : [];
      } catch { return []; }
    });
  }

  /**
   * EPIC-24 M15: this tenant's finished capture receipts (`store`, `media_ingest`, status done), lean.
   * Each job carries only what a memory entry reads from its receipt (evidence ref, URL, revision and the
   * input's metadata), never the note text: that comes from the vault, or from `captureContent` for the one
   * job whose evidence is not in the vault yet. Loading every job in full (`recent(MAX_SAFE_INTEGER)`) put the
   * whole job history on the heap at once and ran production out of memory (13 Nov 2026).
   */
  captureReceipts(evidenceRef?: string): TaskJob[] {
    return receiptRowsToJobs(this.db.prepare(captureReceiptsSql(evidenceRef !== undefined)).all(...receiptParams(this.tenantId, evidenceRef)) as ReceiptRow[]);
  }

  /**
   * The same receipts, read on a worker thread with its own connection: the scan parses every finished capture
   * job's JSON, which on a cold disk held the one thread that serves chat, WhatsApp and the web for 33-41 s
   * (`event_loop.blocked`, EPIC-24 M34 round 4). Only this call waits. An in-memory store cannot be opened by
   * another thread and a worker that cannot start falls back to the synchronous read.
   */
  captureReceiptsAsync(evidenceRef?: string): Promise<TaskJob[]> {
    if (this.dbPath === ":memory:") return Promise.resolve(this.captureReceipts(evidenceRef));
    const key = evidenceRef ?? "\u0000all";
    const running = this.receiptReads.get(key);
    if (running) return running;
    const read = receiptsOffThread(this.dbPath, captureReceiptsSql(evidenceRef !== undefined), receiptParams(this.tenantId, evidenceRef))
      .then(receiptRowsToJobsInSlices, (error: unknown) => {
        if (error instanceof ReceiptWorkerUnavailable) return this.captureReceipts(evidenceRef);
        throw error;
      })
      .finally(() => { this.receiptReads.delete(key); });
    this.receiptReads.set(key, read);
    return read;
  }

  /** EPIC-24 M15: the note text of one capture job, for an entry whose evidence is not in the vault yet. */
  captureContent(id: string): { content?: string; contentHint?: string } | null {
    const row = this.db.prepare(`SELECT json_extract(input_json, '$.content') AS content, json_extract(input_json, '$.contentHint') AS content_hint
      FROM task_jobs WHERE tenant_id=? AND id=? AND json_valid(input_json)`).get(this.tenantId, id) as { content: unknown; content_hint: unknown } | undefined;
    if (!row) return null;
    return {
      ...(typeof row.content === "string" ? { content: row.content } : {}),
      ...(typeof row.content_hint === "string" ? { contentHint: row.content_hint } : {}),
    };
  }

  recent(limit = 25): TaskJob[] {
    const rows = this.db
      .prepare(`SELECT * FROM task_jobs WHERE tenant_id=? ORDER BY created_at DESC LIMIT ?`)
      .all(this.tenantId, limit) as unknown as Row[];
    return rows.map(rowToJob);
  }

  /**
   * This tenant's newest capture jobs (`store`, `media_ingest`), excluding
   * Zenod's own self-tests — the console's "Recent saves" index (EPIC-7 T2.5).
   */
  recentCaptures(limit = 20): TaskJob[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM task_jobs
         WHERE tenant_id=? AND kind IN ('store', 'media_ingest')
           AND COALESCE(json_extract(input_json, '$.source'), '') <> 'selftest'
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(this.tenantId, limit) as unknown as Row[];
    return rows.map(rowToJob);
  }

  /**
   * EPIC-26 S15: when this tenant's first capture came in (ms), for the quick start. `channel:
   * "whatsapp"` counts captures keyed to the WhatsApp channel; `done` only finished ones.
   */
  firstCaptureAt(filter: { channel?: "whatsapp"; done?: boolean } = {}): number | null {
    const clauses = [
      "tenant_id=?",
      "kind IN ('store', 'media_ingest')",
      "COALESCE(json_extract(input_json, '$.source'), '') <> 'selftest'",
    ];
    if (filter.channel === "whatsapp") {
      clauses.push("(idempotency_key LIKE '%:whatsapp:%' OR json_extract(input_json, '$.source') = 'whatsapp')");
    }
    if (filter.done) clauses.push("status='done'");
    const row = this.db
      .prepare(`SELECT MIN(created_at) AS at FROM task_jobs WHERE ${clauses.join(" AND ")}`)
      .get(this.tenantId) as { at: number | null } | undefined;
    return row?.at ?? null;
  }

  update(id: string, patch: TaskJobPatch, now: number = Date.now()): void {
    this.applyPatch(id, patch, now);
  }

  /** Finish a job only while this store instance still owns its live claim. */
  updateClaimed(claim: Pick<TaskJob, "id" | "claimToken">, patch: TaskJobPatch, now: number = Date.now()): boolean {
    return this.applyPatch(claim.id, patch, now, claim.claimToken);
  }

  private applyPatch(id: string, patch: TaskJobPatch, now: number, claimToken?: string | null): boolean {
    const claimedOnly = claimToken !== undefined;
    const sets: string[] = [];
    const vals: unknown[] = [];
    const push = (col: string, val: unknown) => {
      sets.push(`${col}=?`);
      vals.push(val);
    };
    if (patch.status !== undefined) push("status", patch.status);
    if (patch.result !== undefined) push("result_json", patch.result ? JSON.stringify(patch.result) : null);
    if (patch.error !== undefined) push("error", patch.error);
    if (sets.length === 0) return false;
    if (claimedOnly && patch.status !== undefined && patch.status !== "running") {
      push("owner_id", null);
      push("claim_token", null);
      push("lease_expires_at", null);
    }
    push("updated_at", now);
    vals.push(this.tenantId, id);
    if (claimedOnly) vals.push(this.ownerId, claimToken, now);
    const result = this.db
      .prepare(
        `UPDATE task_jobs SET ${sets.join(", ")}
         WHERE tenant_id=? AND id=?${claimedOnly ? " AND status='running' AND owner_id=? AND claim_token=? AND lease_expires_at>?" : ""}`,
      )
      .run(...(vals as never[]));
    return result.changes === 1;
  }

  close(): void {
    this.db.close();
  }
}
