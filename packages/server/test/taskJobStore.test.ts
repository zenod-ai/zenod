import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrainEngine } from "zenod";

import { TASK_JOB_LEASE_MS, TaskJobStore } from "../src/taskJobStore.js";
import { TaskJobQueue } from "../src/taskJobQueue.js";

// C-27 / #580 — "Acknowledged writes are never lost." A `store` job (vault filing +
// add_memory) that a restart interrupts mid-flight must be RESUMED on boot and completed
// with its receipt — not dropped as failed. A fresh TaskJobStore on the same on-disk DB
// simulates the process restart.
// Every temp dir a test creates is removed afterwards (no /tmp leak).
const tmpDirs: string[] = [];
const makeTmpDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tmpDb = () => join(makeTmpDir("zenod-taskjob-"), "task.sqlite");

describe("TaskJobStore restart durability (C-27 / #580)", () => {
  it("upgrades an existing database additively and remains readable by the prior schema consumer", () => {
    const path = tmpDb();
    const legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE task_jobs (id TEXT PRIMARY KEY, tenant_id TEXT, idempotency_key TEXT, kind TEXT NOT NULL,
      input_json TEXT NOT NULL, status TEXT NOT NULL, result_json TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      owner_id TEXT, lease_expires_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO task_jobs (id,tenant_id,kind,input_json,status,created_at,updated_at) VALUES ('legacy','tenant-alpha','enrich_memory','{}','queued',1,1);`);
    legacy.close();
    const upgraded = new TaskJobStore(path, "tenant-alpha");
    const claimed = upgraded.claimNextQueued()!;
    expect(claimed.id).toBe("legacy"); expect(claimed.claimToken).toEqual(expect.any(String));
    upgraded.updateClaimed(claimed, { status: "done" }); upgraded.close();
    const priorReader = new DatabaseSync(path);
    expect(priorReader.prepare("SELECT id,status,attempts FROM task_jobs WHERE id='legacy'").get()).toMatchObject({ id: "legacy", status: "done", attempts: 0 });
    // Old inserts omit the additive nullable generation column and remain valid.
    priorReader.prepare("INSERT INTO task_jobs(id,tenant_id,kind,input_json,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)").run("old-writer", "tenant-alpha", "store", "{}", "queued", 2, 2);
    expect(priorReader.prepare("SELECT claim_token FROM task_jobs WHERE id='old-writer'").get()).toMatchObject({ claim_token: null });
    priorReader.close();
  });

  it("re-queues interrupted semantic enrichment without duplicating its idempotent job", () => {
    const path = tmpDb();
    let store = new TaskJobStore(path, "tenant-alpha");
    const accepted = store.enqueue(
      "enrich_memory",
      {
        evidenceRef: "Log/2026-08-28.md#^e-a1b2c3",
        content: "captured transcript",
        source: "whatsapp",
      },
      "enrich:tenant-alpha:whatsapp:provider-1",
    );
    store.update(accepted.id, { status: "running" });
    store.close();

    store = new TaskJobStore(path, "tenant-alpha");
    const replay = store.enqueue(
      "enrich_memory",
      { evidenceRef: "ignored", content: "ignored" },
      "enrich:tenant-alpha:whatsapp:provider-1",
    );
    expect(replay).toMatchObject({
      id: accepted.id,
      status: "queued",
      attempts: 1,
      input: { evidenceRef: "Log/2026-08-28.md#^e-a1b2c3" },
    });
    expect(store.recent()).toHaveLength(1);
    store.close();
  });

  it("re-queues an interrupted store (write) job on boot instead of dropping it", () => {
    const path = tmpDb();
    let store = new TaskJobStore(path);
    const job = store.enqueue("store", { content: "I like the temperature in the Pyrenees in summer" });
    store.update(job.id, { status: "running" }); // worker started it, then the server died

    store = new TaskJobStore(path); // <-- restart
    const after = store.get(job.id)!;
    expect(after.status).toBe("queued"); // resumed, not "interrupted"
    expect(after.attempts).toBe(1);
    expect(store.nextQueued()?.id).toBe(job.id); // the worker will pick it back up
    expect(after.input.content).toContain("Pyrenees"); // the content survived
  });

  it("gives up honestly after MAX resume attempts (never an infinite restart loop)", () => {
    const path = tmpDb();
    let store = new TaskJobStore(path);
    const job = store.enqueue("store", { content: "x" });
    for (let i = 0; i < 4; i += 1) {
      store.update(job.id, { status: "running" });
      store = new TaskJobStore(path); // restart mid-run, repeatedly
    }
    const after = store.get(job.id)!;
    expect(after.status).toBe("interrupted");
    expect(after.error).toMatch(/gave up/);
  });

  it("does not auto-reexecute an ambiguous running chat after restart", () => {
    const path = tmpDb();
    let store = new TaskJobStore(path, "tenant-alpha");
    const job = store.enqueue(
      "chat",
      { text: "create something", source: "whatsapp", conversationKey: "k" },
      "tenant-alpha:whatsapp:message-1",
    );
    store.update(job.id, { status: "running" });
    store = new TaskJobStore(path, "tenant-alpha"); // restart
    expect(store.get(job.id)!.status).toBe("interrupted");
    const replay = store.enqueue(
      "chat",
      { text: "duplicate must not run", source: "whatsapp", conversationKey: "k" },
      "tenant-alpha:whatsapp:message-1",
    );
    expect(replay).toMatchObject({ id: job.id, status: "interrupted", input: { text: "create something" } });
    expect(store.nextQueued()).toBeNull();
  });

  it("leaves a never-started queued job queued across a restart", () => {
    const path = tmpDb();
    let store = new TaskJobStore(path);
    const job = store.enqueue("store", { content: "still queued" });
    store = new TaskJobStore(path); // restart before the worker touched it
    expect(store.get(job.id)!.status).toBe("queued");
    expect(store.get(job.id)!.attempts).toBe(0);
  });

  it("re-runs a failed store job with a sourceId when it is resent under the same key (EPIC-21 V7)", () => {
    const path = tmpDb();
    const store = new TaskJobStore(path, "tenant-alpha");
    const failed = store.enqueue("store", { content: "call words", sourceId: "call_7415c108" }, "call_7415c108");
    store.update(failed.id, { status: "error", error: "error: could not lock config file .git/config: File exists" });
    const noSource = store.enqueue("store", { content: "no source id" }, "plain-key");
    store.update(noSource.id, { status: "error", error: "boom" });

    const resent = store.enqueue("store", { content: "ignored retry payload", sourceId: "call_7415c108" }, "call_7415c108");
    expect(resent.id).toBe(failed.id);
    expect(resent.status).toBe("queued");
    expect(resent.error).toBeNull();
    expect(resent.input.content).toBe("call words");
    // without a sourceId nothing guards against a second Log entry, so the failed receipt stays
    expect(store.enqueue("store", { content: "no source id" }, "plain-key").status).toBe("error");
    // a finished job is never re-run
    store.update(failed.id, { status: "done", result: { evidenceRef: "Log/x.md#^e-1", pagesTouched: [] } as never });
    expect(store.enqueue("store", { content: "x", sourceId: "call_7415c108" }, "call_7415c108").status).toBe("done");
    expect(store.recent()).toHaveLength(2);
    store.close();
  });

  it("E0-S12: a voice note a crash loop killed runs again once, and a resent one re-runs under its key", () => {
    const path = tmpDb();
    let store = new TaskJobStore(path, "tenant-alpha");
    const key = "tenant-alpha:whatsapp:voice-1";
    const voice = store.enqueue("media_ingest", { mediaType: "audio", bytesRef: "staged-1", providedTranscript: "words" }, key);
    const chat = store.enqueue("chat", { text: "hi", source: "whatsapp", conversationKey: "k" }, "tenant-alpha:whatsapp:chat-1");
    for (let i = 0; i < 4; i += 1) {
      store.update(voice.id, { status: "running" });
      store.update(chat.id, { status: "running" });
      store = new TaskJobStore(path, "tenant-alpha"); // the crash loop
    }
    expect(store.get(voice.id)).toMatchObject({ status: "interrupted", error: expect.stringMatching(/gave up/) });
    // a resend under the same key runs the same job again (it used to return the dead job for ever)
    expect(store.enqueue("media_ingest", { mediaType: "audio", bytesRef: "ignored" }, key)).toMatchObject({ id: voice.id, status: "queued", input: { bytesRef: "staged-1" } });
    for (let i = 0; i < 4; i += 1) { store.update(voice.id, { status: "running" }); store = new TaskJobStore(path, "tenant-alpha"); }
    expect(store.get(voice.id)!.status).toBe("interrupted");
    // once healthy, recovery queues it once more; the ambiguous chat is never re-run
    expect(store.requeueCrashInterruptedCaptures()).toBe(1);
    expect(store.get(voice.id)).toMatchObject({ status: "queued", attempts: 0, error: null });
    expect(store.get(chat.id)!.status).toBe("interrupted");
    for (let i = 0; i < 4; i += 1) { store.update(voice.id, { status: "running" }); store = new TaskJobStore(path, "tenant-alpha"); }
    expect(store.requeueCrashInterruptedCaptures()).toBe(0); // at most once: no endless loop
    // nothing older than the window
    const old = store.enqueue("media_ingest", { mediaType: "audio", bytesRef: "old" }, "tenant-alpha:whatsapp:voice-old");
    store.update(old.id, { status: "interrupted", error: "interrupted by a server restart (gave up after 3 retries)" }, Date.now() - 3 * 24 * 60 * 60_000);
    expect(store.requeueCrashInterruptedCaptures()).toBe(0);
    store.close();
  });

  it("returns the original durable store job for a repeated tenant idempotency key", () => {
    const path = tmpDb();
    let store = new TaskJobStore(path, "tenant-alpha");
    const original = store.enqueue(
      "store",
      { content: "original content wins" },
      "whatsapp:voice:message-42",
    );
    store.update(original.id, {
      status: "done",
      result: {
        evidenceRef: "Log/2026-07-29.md#^e-original",
        pagesTouched: ["Areas/Mechanical Capture.md"],
        commitSha: "a".repeat(40),
        githubUrls: ["https://github.com/zenod-ai/vault/commit/" + "a".repeat(40)],
      },
    });
    store.close();

    store = new TaskJobStore(path, "tenant-alpha");
    const replay = store.enqueue(
      "store",
      { content: "different retry payload must not replace the original" },
      "whatsapp:voice:message-42",
    );

    expect(replay.id).toBe(original.id);
    expect(replay.status).toBe("done");
    expect(replay.input.content).toBe("original content wins");
    expect(replay.result).toMatchObject({
      evidenceRef: "Log/2026-07-29.md#^e-original",
      commitSha: "a".repeat(40),
    });
    expect(store.recent()).toHaveLength(1);
    store.close();
  });

  it("returns the original queued job after a crash between acceptance and processing", () => {
    const path = tmpDb();
    let store = new TaskJobStore(path, "tenant-alpha");
    const accepted = store.enqueue(
      "store",
      { content: "accepted before the process stopped" },
      "whatsapp:voice:message-accepted",
    );
    store.close();

    store = new TaskJobStore(path, "tenant-alpha");
    const replay = store.enqueue(
      "store",
      { content: "retry after restart" },
      "whatsapp:voice:message-accepted",
    );

    expect(replay.id).toBe(accepted.id);
    expect(replay.status).toBe("queued");
    expect(replay.input.content).toBe("accepted before the process stopped");
    expect(store.nextQueued()?.id).toBe(accepted.id);
    expect(store.recent()).toHaveLength(1);
    store.close();
  });

  it("returns and resumes the original media ingest for a repeated artifact key", () => {
    const path = tmpDb();
    let store = new TaskJobStore(path, "tenant-alpha");
    const accepted = store.enqueue(
      "media_ingest",
      {
        mediaType: "image",
        artifactUrl: "https://phylax.invalid/artifacts/tenant-alpha/photo.jpg?capability=secret",
        filename: "photo.jpg",
        contentHint: "Whiteboard after the planning meeting",
      },
      "whatsapp:image:message-42",
    );
    store.update(accepted.id, { status: "running" });

    store = new TaskJobStore(path, "tenant-alpha");
    const replay = store.enqueue(
      "media_ingest",
      {
        mediaType: "image",
        artifactUrl: "https://phylax.invalid/artifacts/tenant-alpha/retry.jpg?capability=different",
        filename: "retry.jpg",
      },
      "whatsapp:image:message-42",
    );

    expect(replay.id).toBe(accepted.id);
    expect(replay.status).toBe("queued");
    expect(replay.attempts).toBe(1);
    expect(replay.input).toMatchObject({
      filename: "photo.jpg",
      contentHint: "Whiteboard after the planning meeting",
    });
    expect(store.recent()).toHaveLength(1);
    store.close();
  });

  it("atomically coalesces competing enqueue calls for the same tenant key", () => {
    const path = tmpDb();
    const firstConnection = new TaskJobStore(path, "tenant-alpha");
    const secondConnection = new TaskJobStore(path, "tenant-alpha");

    const first = firstConnection.enqueue(
      "store",
      { content: "accepted first" },
      "whatsapp:voice:message-race",
    );
    const second = secondConnection.enqueue(
      "store",
      { content: "competing retry" },
      "whatsapp:voice:message-race",
    );

    expect(second.id).toBe(first.id);
    expect(second.input.content).toBe("accepted first");
    expect(firstConnection.recent()).toHaveLength(1);
    firstConnection.close();
    secondConnection.close();
  });

  it("allows only one queue consumer to execute a coalesced store job", async () => {
    const path = tmpDb();
    const firstStore = new TaskJobStore(path, "tenant-alpha");
    let releaseStore!: () => void;
    const storeGate = new Promise<void>((resolve) => {
      releaseStore = resolve;
    });
    const storeMemory = vi.fn(async () => {
        await storeGate;
        return {
          evidenceRef: "Log/2026-07-29.md#^e-once",
          pagesTouched: ["Areas/Mechanical Capture.md"],
          commitSha: "b".repeat(40),
          githubUrls: [],
        };
      });
    const engine = { store: storeMemory } as unknown as BrainEngine;
    const firstQueue = new TaskJobQueue(firstStore, async () => engine);

    const first = firstQueue.enqueue(
      "store",
      { content: "execute exactly once" },
      "whatsapp:voice:message-two-consumers",
    );
    for (let attempt = 0; attempt < 50 && storeMemory.mock.calls.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(storeMemory).toHaveBeenCalledTimes(1);
    expect(firstStore.get(first.id)?.status).toBe("running");

    // Simulate a rolling deployment: the replacement opens the same durable
    // queue only after the old process has already begun the memory write.
    const secondStore = new TaskJobStore(path, "tenant-alpha");
    const secondQueue = new TaskJobQueue(secondStore, async () => engine);
    const replay = secondQueue.enqueue(
      "store",
      { content: "competing consumer retry" },
      "whatsapp:voice:message-two-consumers",
    );
    expect(replay.id).toBe(first.id);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(storeMemory).toHaveBeenCalledTimes(1);
    expect(secondStore.get(first.id)?.status).toBe("running");

    releaseStore();
    for (let attempt = 0; attempt < 50 && firstStore.get(first.id)?.status !== "done"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(firstStore.get(first.id)?.status).toBe("done");
    expect(storeMemory).toHaveBeenCalledTimes(1);
    await firstQueue.close();
    await secondQueue.close();
    firstStore.close();
    secondStore.close();
  });

  it("recovers an expired claim and fences the stale owner", () => {
    const path = tmpDb();
    const originalOwner = new TaskJobStore(path, "tenant-alpha");
    const accepted = originalOwner.enqueue(
      "store",
      { content: "lease recovery" },
      "whatsapp:voice:message-expired-lease",
      1_000,
    );
    expect(originalOwner.claimNextQueued(1_000)?.id).toBe(accepted.id);

    const replacement = new TaskJobStore(path, "tenant-alpha", () => 2_000);
    expect(replacement.get(accepted.id)?.status).toBe("running");
    replacement.recoverExpiredRunning(1_000 + TASK_JOB_LEASE_MS + 1);
    expect(replacement.get(accepted.id)).toMatchObject({ status: "queued", attempts: 1 });
    expect(
      originalOwner.updateClaimed(
        originalOwner.get(accepted.id)!,
        {
          status: "done",
          result: {
            evidenceRef: "Log/stale.md#^e-stale",
            pagesTouched: [],
            commitSha: "c".repeat(40),
            githubUrls: [],
          },
        },
        1_000 + TASK_JOB_LEASE_MS + 2,
      ),
    ).toBe(false);

    expect(replacement.claimNextQueued(1_000 + TASK_JOB_LEASE_MS + 3)?.id).toBe(accepted.id);
    expect(
      replacement.updateClaimed(
        replacement.get(accepted.id)!,
        {
          status: "done",
          result: {
            evidenceRef: "Log/recovered.md#^e-recovered",
            pagesTouched: [],
            commitSha: "d".repeat(40),
            githubUrls: [],
          },
        },
        1_000 + TASK_JOB_LEASE_MS + 4,
      ),
    ).toBe(true);
    expect(replacement.get(accepted.id)?.result).toMatchObject({
      evidenceRef: "Log/recovered.md#^e-recovered",
    });
    originalOwner.close();
    replacement.close();
  });

  it("rejects expired renewal and late results even before recovery, including same-instance reclaims", () => {
    const store = new TaskJobStore(tmpDb(), "tenant-alpha", () => 1_000);
    const job = store.enqueue("enrich_memory", { content: "source" }, "same-source", 1_000);
    const first = store.claimNextQueued(1_000)!;
    const expired = 1_000 + TASK_JOB_LEASE_MS;
    expect(store.renewClaim(first, expired)).toBe(false);
    expect(store.updateClaimed(first, { status: "done" }, expired)).toBe(false);
    expect(store.resumePublicationFailure(first, "stale provider recovery", expired)).toBe(false);
    expect(() => store.assertClaim(first, expired)).toThrow("task_job_claim_lost");
    store.recoverExpiredRunning(expired);
    const second = store.claimNextQueued(expired + 1)!;
    expect(second.id).toBe(job.id);
    expect(second.claimToken).not.toBe(first.claimToken);
    expect(store.renewClaim(first, expired + 2)).toBe(false);
    expect(store.updateClaimed(first, { status: "done" }, expired + 2)).toBe(false);
    expect(store.resumePublicationFailure(first, "stale provider recovery", expired + 2)).toBe(false);
    expect(() => store.assertClaim(second, expired + 2)).not.toThrow();
    expect(store.updateClaimed(second, { status: "done" }, expired + 2)).toBe(true);
    store.close();
  });

  it.each([{ notify: false, pending: false }, { notify: true, pending: false }, { notify: true, pending: true }])("notifies only conversational completion once, including retry and duplicate enqueue (%j)", async ({ notify: notifyCaptureCompletion, pending }) => {
    const store = new TaskJobStore(tmpDb(), "tenant-alpha");
    const result = { evidenceRef: "Log/2026-09-16.md#^e-abc123", pagesTouched: [], commitSha: "e".repeat(40), githubUrls: [], filing: "filed" as const };
    const enrichEvidence = vi.fn(async () => result);
    if (pending) enrichEvidence.mockResolvedValueOnce({ ...result, filing: "pending" as any });
    const notified = vi.fn(async () => { expect(store.recent()[0]?.status).toBe("done"); });
    const queue = new TaskJobQueue(store, async () => ({ enrichEvidence }) as unknown as BrainEngine, undefined, notified);
    const input = { evidenceRef: result.evidenceRef, content: "original", ...(notifyCaptureCompletion ? { notifyCaptureCompletion } : {}) };
    const first = queue.enqueue("enrich_memory", input, "capture-key");
    await vi.waitFor(() => expect(store.get(first.id)?.status).toBe("done"));
    expect(queue.enqueue("enrich_memory", input, "capture-key").id).toBe(first.id);
    await queue.close();
    expect(enrichEvidence).toHaveBeenCalledTimes(pending ? 2 : 1);
    expect(notified).toHaveBeenCalledTimes(notifyCaptureCompletion ? 1 : 0);
    store.close();
  });

  it.each(["filed", "uncertain", "pending"] as const)("resumes pending enrichment once through the supported queue boundary: %s", async (filing) => {
    const store = new TaskJobStore(tmpDb(), "tenant-alpha");
    const enrichEvidence = vi.fn(async () => ({ evidenceRef: "Log/2026-09-13.md#^e-resume", pagesTouched: [],
      commitSha: "e".repeat(40), githubUrls: [], filing }));
    const queue = new TaskJobQueue(store, async () => ({ enrichEvidence }) as unknown as BrainEngine);
    const job = queue.enqueue("enrich_memory", { evidenceRef: "Log/2026-09-13.md#^e-resume", content: "source" }, "source-resume");
    for (let n = 0; n < 100 && store.get(job.id)?.status !== "done"; n++) await new Promise(r => setTimeout(r, 5));
    await queue.close();
    expect(enrichEvidence).toHaveBeenCalledTimes(filing === "pending" ? 2 : 1);
    expect(store.get(job.id)).toMatchObject({ status: "done", attempts: filing === "pending" ? 1 : 0, result: { filing } });
    expect(store.enqueue("enrich_memory", { content: "ignored replay" }, "source-resume").id).toBe(job.id);
    expect(store.recent()).toHaveLength(1);
    store.close();
  });

  it("waits for an active claim before shutdown closes its store", async () => {
    const store = new TaskJobStore(tmpDb(), "tenant-alpha");
    let releaseStore!: () => void;
    const storeGate = new Promise<void>((resolve) => {
      releaseStore = resolve;
    });
    const storeMemory = vi.fn(async () => {
      await storeGate;
      return {
        evidenceRef: "Log/2026-07-29.md#^e-shutdown",
        pagesTouched: [],
        commitSha: "e".repeat(40),
        githubUrls: [],
      };
    });
    const queue = new TaskJobQueue(
      store,
      async () => ({ store: storeMemory }) as unknown as BrainEngine,
    );
    const job = queue.enqueue("store", { content: "finish before close" });
    for (let attempt = 0; attempt < 50 && storeMemory.mock.calls.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    let closed = false;
    const closing = queue.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(closed).toBe(false);

    releaseStore();
    await closing;
    expect(store.get(job.id)?.status).toBe("done");
    expect(storeMemory).toHaveBeenCalledTimes(1);
    store.close();
  });

  it("scopes the same idempotency key by tenant and hides foreign jobs", () => {
    const path = tmpDb();
    const alpha = new TaskJobStore(path, "tenant-alpha");
    const beta = new TaskJobStore(path, "tenant-beta");

    const alphaJob = alpha.enqueue("store", { content: "alpha" }, "provider-message-7");
    const betaJob = beta.enqueue("store", { content: "beta" }, "provider-message-7");

    expect(betaJob.id).not.toBe(alphaJob.id);
    expect(alpha.get(betaJob.id)).toBeNull();
    expect(beta.get(alphaJob.id)).toBeNull();
    expect(alpha.recent().map((job) => job.id)).toEqual([alphaJob.id]);
    expect(beta.recent().map((job) => job.id)).toEqual([betaJob.id]);
    alpha.close();
    beta.close();
  });

  it("isolates media ingest jobs and receipts for the same provider key across tenants", () => {
    const path = tmpDb();
    const alpha = new TaskJobStore(path, "tenant-alpha");
    const beta = new TaskJobStore(path, "tenant-beta");
    const key = "whatsapp:image:shared-provider-id";
    const alphaJob = alpha.enqueue("media_ingest", { mediaType: "image", bytesRef: "alpha" }, key);
    const betaJob = beta.enqueue("media_ingest", { mediaType: "image", bytesRef: "beta" }, key);

    expect(betaJob.id).not.toBe(alphaJob.id);
    expect(alpha.get(betaJob.id)).toBeNull();
    expect(beta.get(alphaJob.id)).toBeNull();
    expect(alpha.get(alphaJob.id)?.input.bytesRef).toBe("alpha");
    expect(beta.get(betaJob.id)?.input.bytesRef).toBe("beta");
    alpha.close();
    beta.close();
  });

  it("keeps calls without an idempotency key backward-compatible", () => {
    const store = new TaskJobStore(tmpDb(), "tenant-alpha");
    const first = store.enqueue("store", { content: "same content" });
    const second = store.enqueue("store", { content: "same content" });

    expect(second.id).not.toBe(first.id);
    expect(store.recent()).toHaveLength(2);
    store.close();
  });

  it.each([
    {
      name: "missing durable provenance",
      result: { evidenceRef: "Log/x.md#^e-missing", pagesTouched: [], filing: "filed" },
      expectedStatus: "error",
    },
    {
      name: "contradictory GitHub provenance",
      result: {
        evidenceRef: "Log/x.md#^e-git",
        pagesTouched: [], filing: "filed",
        revision: {
          provider: "github", id: "a".repeat(40), committedAt: "2026-08-29T10:00:00.000Z",
          urls: [`https://github.com/zenod-ai/vault/blob/${"a".repeat(40)}/Log/x.md`],
          commitSha: "b".repeat(40), githubUrls: ["https://github.com/zenod-ai/vault/blob/main/Log/x.md"],
        },
        urls: [`https://github.com/zenod-ai/vault/blob/${"a".repeat(40)}/Log/x.md`],
        commitSha: "a".repeat(40),
        githubUrls: ["https://github.com/zenod-ai/vault/blob/main/Log/x.md"],
      },
      expectedStatus: "error",
    },
    {
      name: "valid Drive provenance",
      result: {
        evidenceRef: "Log/x.md#^e-drive", pagesTouched: [], filing: "filed",
        revision: {
          provider: "google_drive", id: "drive-txn-1", committedAt: "2026-08-29T10:00:00.000Z",
          urls: ["https://drive.google.com/file/d/log-x/view"],
        },
        urls: ["https://drive.google.com/file/d/log-x/view"],
      },
      expectedStatus: "done",
    },
  ])("fails closed at the TaskJobStore terminal transition for $name", async ({ result, expectedStatus }) => {
    const store = new TaskJobStore(tmpDb(), "tenant-receipts");
    const queue = new TaskJobQueue(store, async () => ({
      store: vi.fn(async () => result),
    }) as unknown as BrainEngine);
    const job = queue.enqueue("store", { content: "receipt integrity" });
    await vi.waitFor(() => expect(store.get(job.id)?.status).toBe(expectedStatus));
    if (expectedStatus === "error") {
      expect(store.get(job.id)?.error).toMatch(/invalid durable store receipt/);
      expect(store.get(job.id)?.result).toBeNull();
    } else {
      expect(store.get(job.id)?.result).toMatchObject(result);
    }
    await queue.close();
    store.close();
  });

  it("validates committed work provenance before the async job can become done", async () => {
    const driveCommit = "7".repeat(40);
    const cases = [
      {
        name: "missing committed provenance",
        result: { mode: "executed", text: "changed", committed: true },
        status: "error",
      },
      {
        name: "contradictory Drive bundle commit",
        result: {
          mode: "executed", text: "changed", committed: true,
          revision: {
            provider: "google_drive", id: "drive-work-1", committedAt: "2026-08-29T10:00:00.000Z",
            urls: ["https://drive.google.com/file/d/work/view"], commitSha: driveCommit,
          },
          urls: ["https://drive.google.com/file/d/work/view"],
          commitSha: "8".repeat(40),
        },
        status: "error",
      },
      {
        name: "valid Drive revision plus independent bundle commit",
        result: {
          mode: "executed", text: "changed", committed: true,
          revision: {
            provider: "google_drive", id: "drive-work-independent", committedAt: "2026-08-29T10:00:00.000Z",
            urls: ["https://drive.google.com/file/d/work/view"], commitSha: driveCommit,
          },
          urls: ["https://drive.google.com/file/d/work/view"],
          commitSha: driveCommit,
        },
        status: "done",
      },
      {
        name: "supported legacy Git commit",
        result: { mode: "executed", text: "changed", committed: true, commitSha: "9".repeat(40) },
        status: "done",
      },
      {
        name: "proposal without publication",
        result: { mode: "proposal", text: "plan", committed: false },
        status: "done",
      },
      {
        name: "no-change execution without publication",
        result: { mode: "executed", text: "nothing changed", committed: false },
        status: "done",
      },
    ] as const;

    for (const testCase of cases) {
      const store = new TaskJobStore(tmpDb(), `tenant-work-${testCase.name}`);
      const queue = new TaskJobQueue(store, async () => ({
        work: vi.fn(async () => testCase.result),
      }) as unknown as BrainEngine);
      const job = queue.enqueue("work", { objective: testCase.name, plan: "approved" });
      await vi.waitFor(() => expect(store.get(job.id)?.status).toBe(testCase.status));
      if (testCase.status === "error") {
        expect(store.get(job.id)?.error).toMatch(/invalid durable work receipt/);
        expect(store.get(job.id)?.result).toBeNull();
      } else {
        expect(store.get(job.id)?.result).toMatchObject(testCase.result);
      }
      await queue.close();
      store.close();
    }
  });
});

describe("job order (EPIC-24 M31)", () => {
  it("claims a person's save before older background filing and the weekly sweep, each group oldest first", () => {
    const store = new TaskJobStore(tmpDb(), "tenant-a");
    const early = store.enqueue("enrich_memory", { content: "a", source: "whatsapp", evidenceRef: "Log/2026-11-09.md#^e-aaaaaa" }, "enrich:early", 1_000);
    const sweep = store.enqueue("tree_sweep", {}, "tree-sweep:week:2026-11-22", 1_500);
    const note = store.enqueue("store", { content: "a new note", source: "whatsapp" }, undefined, 2_000);
    const voice = store.enqueue("media_ingest", { mediaType: "audio" } as never, undefined, 3_000);
    const late = store.enqueue("enrich_memory", { content: "b", source: "whatsapp", evidenceRef: "Log/2026-11-10.md#^e-bbbbbb" }, "enrich:late", 500);
    expect(store.nextQueued()?.id).toBe(note.id);
    const order: string[] = [];
    for (let job = store.claimNextQueued(); job; job = store.claimNextQueued()) { order.push(job.id); store.update(job.id, { status: "done" }); }
    expect(order).toEqual([note.id, voice.id, late.id, early.id, sweep.id]);
    store.close();
  });
});
