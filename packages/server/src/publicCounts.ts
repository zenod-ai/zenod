// EPIC-26 S7: the tester and customer funnel as plain counts anyone can read, so zenod-social and the
// agent_team console fill their numbers without asking. GET /api/public/counts on cloud.zenod.dev answers
// today's counts and one line per day (the last 60 UTC days). Counts only: never an email, a name, an id or
// a code, so the answer is safe on a public page.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { onTesterPass, type CustomerAccount } from "./customerAccounts.js";
import { TESTER_APPLICATIONS_FILE } from "./testerApplications.js";
import { cleanApplicantSource } from "./testerApplicants.js";
import { normalizeTesterEmail, type TesterRecord } from "./testerFlow.js";
import type { ProviderFilter } from "./usageStore.js";

/** E7-S24: one monthly spend cap on a tenant and which provider's calls it counts (all calls when absent). */
export interface TenantCap {
  usd: number;
  only?: ProviderFilter;
}

export const PUBLIC_COUNTS_FILE = "public-counts.json";
const KEEP_DAYS = 60;
const ACTIVE_DAYS = 7;
const CACHE_MS = 10 * 60_000;

export interface FunnelCounts {
  /** Distinct people who sent the zenod.dev/testers form. */
  applications: number;
  /** Applicants given a tester place (automatically or by hand). */
  accepted: number;
  /** Testers who finished the free checkout and have an account. */
  signed_up: number;
  /** Testers still on their free month with at least one save in the last 7 days. */
  active_testers: number;
  /** Accounts on a live subscription that pays: not free, not comped. */
  paying_customers: number;
  /** Signed-up testers who got at least one Saved reply over WhatsApp (E7-S8). */
  whatsapp_replied: number;
  /** Signed-up testers with at least one voice feedback note filed through their own link (E7-S9). */
  feedback_recorded: number;
  /** E7-S24: testers whose AI spend went above their monthly cap in the last 7 days, our own tests left out. */
  over_cap?: number;
  /** E7-S25: signed-up testers whose WhatsApp has a verified link right now, our own tests left out. */
  whatsapp_linked?: number;
  /** Our own test applications, left out of every count above (S7 round 2). */
  test_applications?: number;
  /** Our own test accounts on a tester code, left out of signed_up and active_testers (E26-S21 iteration 2). */
  test_signups?: number;
}

/** E7-S11: one post (or referring host) and the applications and sign-ups it brought, our own tests left out. */
export interface SourceCount {
  source: string;
  applications: number;
  signed_up: number;
}

/** The source of an application that came with no ?s= post id and no referring host (or before sources were kept). */
export const NO_SOURCE = "none";

export interface PublicCountsDocument extends FunnelCounts {
  schema: "zenod-counts/v1";
  date: string;
  at: string;
  /** E7-S11: applications and sign-ups per post source, to date. */
  by_source: SourceCount[];
  definitions: Record<keyof FunnelCounts | "by_source", string>;
  history: Array<FunnelCounts & { date: string }>;
}

export const COUNT_DEFINITIONS: Record<keyof FunnelCounts | "by_source", string> = {
  applications: "distinct people who sent the tester form on zenod.dev/testers, our own tests left out",
  accepted: "applicants given a tester place, our own tests left out",
  signed_up: "testers who finished the free checkout and have an account, our own test accounts left out",
  active_testers: `testers on their free month with at least one save in the last ${ACTIVE_DAYS} days`,
  paying_customers: "accounts on a live subscription that pays (not free, not comped, not a tester on an extended free month)",
  whatsapp_replied: "testers who got at least one Saved reply over WhatsApp from the production number (a finished WhatsApp save), our own test accounts left out",
  feedback_recorded: "testers who filed at least one voice feedback note through their own feedback link (one link per person, the team's voice-feedback service), our own test accounts left out",
  over_cap: `signed-up testers whose AI spend this UTC month is above their monthly cap and who spent something in the last ${ACTIVE_DAYS} days, our own test accounts left out (the target is 0; 0 too in a week when no tester spent anything)`,
  whatsapp_linked: "signed-up testers whose WhatsApp number is verified and linked to Zenod right now (read from the production WhatsApp service, one per person, linked or not, whether or not they sent a note yet), our own test accounts left out",
  test_applications: "applications that were our own tests, counted nowhere else",
  test_signups: "accounts on a tester code that are our own tests, counted nowhere else",
  by_source:
    "to date, per source: the ?s=<post id> of the post link (or the referring site's host) the person's first tester application came with, its applications and its signed_up (a sign-up is its application's source); \"none\" when no source came with it; our own tests left out; only the source id, never a person",
};

export interface CountSources {
  /** The application lines kept by the testers form (testerApplications.ts). */
  applications: () => Array<{ contact?: unknown; use?: unknown; source?: unknown }>;
  /** The tester flow's records (testerFlow.ts); empty when the flow is off. */
  testers: () => TesterRecord[];
  accounts: () => CustomerAccount[];
  comped: ReadonlySet<string>;
  /** Saves (store, media_ingest) finished for this tenant since `sinceMs`. */
  savesSince: (tenantId: string, sinceMs: number) => number;
  /** Finished WhatsApp saves (each answered with a Saved reply on WhatsApp) for this tenant, ever; 0 when unset. */
  whatsappSaves?: (tenantId: string) => number;
  /** E7-S9: this account's feedback link and its filed notes (tester-feedback.json); none when unset. */
  feedbackNotes?: (accountId: string) => { linkId: string; notes: number } | null;
  /**
   * E7-S24: the monthly AI caps that apply to this tenant, each with the spend it covers (a credit cap counts
   * only credit calls, the paid allowance the rest); none when unset or no cap applies.
   */
  caps?: (tenantId: string) => TenantCap[];
  /** E7-S24: this tenant's succeeded-call spend in USD from `fromMs` (included) to `toMs` (excluded). */
  spendBetween?: (tenantId: string, fromMs: number, toMs: number, only?: ProviderFilter) => number;
  /** E7-S25: whether this account's WhatsApp has a verified link now (the last reading); none when unset. */
  whatsappLinked?: (accountId: string) => boolean;
  /** True for our own test applications (testerMarks.ts); none when unset. */
  isTest?: (contact: string, use: string) => boolean;
}

const live = (account: CustomerAccount) =>
  account.subscription_status === "active" || account.subscription_status === "past_due";

/** The counts from the sources. Pure apart from the sources. */
export function funnelCounts(sources: CountSources, nowMs: number): FunnelCounts {
  return countAll(sources, nowMs).counts;
}

/** E7-S11: applications and sign-ups per post source, most applications first. Pure apart from the sources. */
export function sourceCounts(sources: CountSources, nowMs: number): SourceCount[] {
  return countAll(sources, nowMs).bySource;
}

function countAll(sources: CountSources, nowMs: number): { counts: FunnelCounts; bySource: SourceCount[] } {
  const isTest = sources.isTest ?? (() => false);
  const applicants = new Set<string>();
  const tests = new Set<string>();
  // E7-S11: each applicant's source, from their first application that carried one.
  const sourceOf = new Map<string, string>();
  for (const line of sources.applications()) {
    const contact = typeof line.contact === "string" ? line.contact : "";
    const use = typeof line.use === "string" ? line.use : "";
    const key = (normalizeTesterEmail(contact) ?? contact.trim()).toLowerCase();
    if (!key) continue;
    const source = cleanApplicantSource(line.source);
    // ?s=TEST marks our own test visits and applications on every page (E80-S2).
    if (isTest(contact, use) || /^test$/i.test(source ?? "")) {
      tests.add(key);
      continue;
    }
    applicants.add(key);
    if (source && !sourceOf.has(key)) sourceOf.set(key, source);
  }
  const testAccounts = new Set<string>();
  const testers = sources.testers().filter((tester) => {
    const key = tester.email.toLowerCase();
    if (tests.has(key) || isTest(tester.email, "")) {
      tests.add(key);
      if (tester.redeemedBy) testAccounts.add(tester.redeemedBy);
      return false;
    }
    return true;
  });
  for (const tester of testers) applicants.add(tester.email.toLowerCase());
  const accepted = testers.filter((tester) => tester.status === "accepted");
  const acceptedEmails = new Set(accepted.map((tester) => tester.email.toLowerCase()));
  // E7-S11: a sign-up belongs to the application whose code it redeemed, else to the one with its checkout email.
  const applicantOfAccount = new Map(
    testers.filter((tester) => tester.redeemedBy).map((tester) => [tester.redeemedBy!, tester.email.toLowerCase()] as const),
  );
  const perSource = new Map<string, SourceCount>();
  const bucket = (source: string) => {
    let row = perSource.get(source);
    if (!row) perSource.set(source, (row = { source, applications: 0, signed_up: 0 }));
    return row;
  };
  for (const key of applicants) bucket(sourceOf.get(key) ?? NO_SOURCE).applications += 1;

  let signedUp = 0;
  let whatsappReplied = 0;
  // E7-S9: one link per person (two accounts with one email share it), so count links, not accounts.
  const feedbackLinks = new Set<string>();
  const whatsappSaves = sources.whatsappSaves ?? (() => 0);
  let testSignups = 0;
  let activeTesters = 0;
  let overCap = 0;
  // E7-S24: one tenant is one tester, even when two accounts share it.
  const overCapChecked = new Set<string>();
  // E7-S25: likewise one tenant is one tester for the WhatsApp link.
  const linkedTenants = new Set<string>();
  const whatsappLinked = sources.whatsappLinked ?? (() => false);
  let paying = 0;
  const since = nowMs - ACTIVE_DAYS * 86_400_000;
  for (const account of sources.accounts()) {
    if (sources.comped.has(account.account_id) || !account.checkout_completed_at) continue;
    // A tester's code is a 100%-off coupon for a limited time (a free month); team and friends codes are
    // free forever (free_until null) and count nowhere here.
    const email = account.stripe_email?.toLowerCase() ?? "";
    const tester = onTesterPass(account) || (email !== "" && acceptedEmails.has(email));
    // E26-S21 iteration 2: our own test accounts (the T7 rehearsal on a tester code) count apart, as their
    // applications already do; before this, signed_up showed 2 for 1 real applicant.
    if (tester && isTestAccount(account, testAccounts, isTest)) {
      testSignups += 1;
      continue;
    }
    if (tester) {
      signedUp += 1;
      const key = applicantOfAccount.get(account.account_id) ?? email;
      bucket(sourceOf.get(key) ?? NO_SOURCE).signed_up += 1;
    }
    // E7-S8: the same testers as signed_up (test accounts already left out above), with a Saved reply on WhatsApp.
    if (tester && account.tenant_id && whatsappSaves(account.tenant_id) > 0) whatsappReplied += 1;
    if (tester && whatsappLinked(account.account_id)) linkedTenants.add(account.tenant_id ?? account.account_id);
    const feedback = tester ? sources.feedbackNotes?.(account.account_id) ?? null : null;
    if (feedback && feedback.notes > 0) feedbackLinks.add(feedback.linkId);
    if (tester && account.tenant_id && !overCapChecked.has(account.tenant_id)) {
      overCapChecked.add(account.tenant_id);
      if (testerOverCap(sources, account.tenant_id, nowMs)) overCap += 1;
    }
    if (!live(account)) continue;
    // E40-S151: an extended free month has no discount left but bills nothing; it is a tester, never paying.
    if (!account.fully_discounted && !onTesterPass(account)) {
      paying += 1;
    } else if (tester && account.tenant_id && sources.savesSince(account.tenant_id, since) > 0) {
      activeTesters += 1;
    }
  }
  const bySource = [...perSource.values()].sort(
    (a, b) =>
      Number(a.source === NO_SOURCE) - Number(b.source === NO_SOURCE) ||
      b.applications - a.applications ||
      b.signed_up - a.signed_up ||
      a.source.localeCompare(b.source),
  );
  const counts: FunnelCounts = {
    applications: applicants.size,
    accepted: accepted.length,
    signed_up: signedUp,
    active_testers: activeTesters,
    paying_customers: paying,
    whatsapp_replied: whatsappReplied,
    feedback_recorded: feedbackLinks.size,
    over_cap: overCap,
    whatsapp_linked: linkedTenants.size,
    test_applications: tests.size,
    test_signups: testSignups,
  };
  return { counts, bySource };
}

function utcMonthStart(ms: number, offset = 0): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1);
}

/**
 * E7-S24: whether this tenant's AI spend went above a monthly cap in the last 7 days: in a UTC month that
 * touches the window, the month's spend is above the cap (a cap of 0 or less is no cap) and some of it was
 * spent inside the window. A week with no spend never counts. 0 when the sources cannot say.
 */
export function testerOverCap(sources: CountSources, tenantId: string, nowMs: number): boolean {
  const spendBetween = sources.spendBetween;
  const caps = sources.caps?.(tenantId) ?? [];
  if (!spendBetween || caps.length === 0) return false;
  const since = nowMs - ACTIVE_DAYS * 86_400_000;
  const end = nowMs + 1;
  for (let month = utcMonthStart(since); month <= nowMs; month = utcMonthStart(month, 1)) {
    const next = utcMonthStart(month, 1);
    const windowFrom = Math.max(since, month);
    const to = Math.min(next, end);
    for (const cap of caps) {
      if (!(cap.usd > 0)) continue;
      if (spendBetween(tenantId, windowFrom, to, cap.only) <= 0) continue;
      if (spendBetween(tenantId, month, to, cap.only) > cap.usd) return true;
    }
  }
  return false;
}

/** E7-S24: succeeded-call spend for one tenant between two times from its usage.sqlite, read only; 0 when unreadable. */
export function tenantSpendBetween(usagePath: string, fromMs: number, toMs: number, only?: ProviderFilter): number {
  if (!existsSync(usagePath)) return 0;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(usagePath, { readOnly: true });
    const columns = db.prepare("PRAGMA table_info(llm_usage)").all() as unknown as Array<{ name: string }>;
    if (columns.length === 0) return 0;
    const has = (name: string) => columns.some((column) => column.name === name);
    const spend = has("provider_cost_usd") ? "COALESCE(provider_cost_usd, cost_usd)" : "cost_usd";
    const status = has("status") ? " AND status = 'succeeded'" : "";
    const provider = !only ? "" : "only" in only ? " AND provider = ?" : " AND provider != ?";
    const args: Array<string | number> = [fromMs, toMs];
    if (only) args.push("only" in only ? only.only : only.except);
    const row = db
      .prepare(`SELECT COALESCE(SUM(${spend}), 0) AS spend FROM llm_usage WHERE ts >= ? AND ts < ?${status}${provider}`)
      .get(...args) as { spend: number } | undefined;
    return Number(row?.spend ?? 0);
  } catch {
    return 0;
  } finally {
    db?.close();
  }
}

/** True for one of our own test accounts: its email looks like a test, or it redeemed a test application's place. */
export function isTestAccount(
  account: CustomerAccount,
  testAccounts: ReadonlySet<string>,
  isTest: (contact: string, use: string) => boolean,
): boolean {
  if (testAccounts.has(account.account_id)) return true;
  const email = account.stripe_email?.trim() ?? "";
  return email !== "" && isTest(email, "");
}

/** Finished saves for one tenant from its tasks.sqlite, read only; 0 when the file is missing or unreadable. */
export function tenantSavesSince(tasksPath: string, tenantId: string, sinceMs: number): number {
  if (!existsSync(tasksPath)) return 0;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(tasksPath, { readOnly: true });
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM task_jobs
         WHERE tenant_id=? AND kind IN ('store', 'media_ingest') AND status='done' AND updated_at>=?`,
      )
      .get(tenantId, sinceMs) as { n: number } | undefined;
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  } finally {
    db?.close();
  }
}

/**
 * E7-S8: finished WhatsApp saves for one tenant from its tasks.sqlite, read only (the same WhatsApp test as
 * TaskJobStore.firstCaptureAt; self-tests left out). Each one is answered with the Saved receipt on WhatsApp.
 * 0 when the file is missing or unreadable.
 */
export function tenantWhatsAppSaves(tasksPath: string, tenantId: string): number {
  if (!existsSync(tasksPath)) return 0;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(tasksPath, { readOnly: true });
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM task_jobs
         WHERE tenant_id=? AND kind IN ('store', 'media_ingest') AND status='done'
           AND COALESCE(json_extract(input_json, '$.source'), '') <> 'selftest'
           AND (idempotency_key LIKE '%:whatsapp:%' OR json_extract(input_json, '$.source') = 'whatsapp')`,
      )
      .get(tenantId) as { n: number } | undefined;
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  } finally {
    db?.close();
  }
}

/**
 * E7-S25: each account's WhatsApp link as of the last reading. The WhatsApp state comes from Phylax over the network
 * while the counts are computed in one pass, so a timer reads it ahead of time and the counts only look it up.
 * A reading that could not be made (null) keeps the earlier answer; an account with no earlier answer is unlinked.
 */
export class WhatsAppLinkCache {
  private readonly linked = new Map<string, boolean>();
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(
    /** The accounts worth reading (finished sign-ups), asked fresh at each reading. */
    private readonly accountIds: () => string[],
    /** The account's WhatsApp state ("verified" ...), or null when unknown; may throw. */
    private readonly read: (accountId: string) => Promise<string | null>,
    /** Whether a state counts as linked. */
    private readonly isLinked: (state: string) => boolean,
  ) {}

  has(accountId: string): boolean {
    return this.linked.get(accountId) === true;
  }

  /** Read every account once, one after the other (a few testers: never a burst on the WhatsApp service). */
  refresh(): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      for (const accountId of this.accountIds()) {
        const state = await this.read(accountId).catch(() => null);
        if (state !== null) this.linked.set(accountId, this.isLinked(state));
      }
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  start(intervalMs = 5 * 60_000): void {
    if (this.timer) return;
    const tick = () => void this.refresh().catch((error) => console.error("[counts] could not read WhatsApp links:", error instanceof Error ? error.message : String(error)));
    tick();
    this.timer = setInterval(tick, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** The kept applications, one JSON object per line; unreadable lines are skipped. */
export function readApplications(dataDir: string): Array<{ at?: unknown; contact?: unknown; use?: unknown; source?: unknown }> {
  const path = join(dataDir, TESTER_APPLICATIONS_FILE);
  if (!existsSync(path)) return [];
  const out: Array<{ at?: unknown; contact?: unknown; use?: unknown; source?: unknown }> = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as { at?: unknown; contact?: unknown; use?: unknown; source?: unknown });
    } catch {
      // a torn line from a crash mid-write: skip it
    }
  }
  return out;
}

/**
 * Today's counts, kept one line per UTC day in public-counts.json (the newest reading of each day), so the
 * history fills even on days nobody asks: the server reads once an hour.
 */
export class PublicCounts {
  private readonly path: string;
  private cached: { at: number; doc: PublicCountsDocument } | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly sources: CountSources,
    private readonly now: () => number = Date.now,
  ) {
    this.path = join(dataDir, PUBLIC_COUNTS_FILE);
  }

  private readDays(): Record<string, FunnelCounts> {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as { days?: Record<string, FunnelCounts> };
      return parsed.days && typeof parsed.days === "object" ? parsed.days : {};
    } catch {
      return {};
    }
  }

  /** Count now, keep today's line and answer the document. */
  refresh(): PublicCountsDocument {
    const nowMs = this.now();
    const at = new Date(nowMs).toISOString();
    const date = at.slice(0, 10);
    const { counts, bySource } = countAll(this.sources, nowMs);
    const days = this.readDays();
    days[date] = counts;
    const kept = Object.keys(days).sort().slice(-KEEP_DAYS);
    const keptDays = Object.fromEntries(kept.map((day) => [day, days[day]!]));
    try {
      mkdirSync(this.dataDir, { recursive: true });
      const tmp = `${this.path}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ days: keptDays }, null, 1)}\n`, { encoding: "utf8", mode: 0o600 });
      renameSync(tmp, this.path);
    } catch (error) {
      console.error("[counts] could not keep today's counts:", error instanceof Error ? error.message : String(error));
    }
    const doc: PublicCountsDocument = {
      schema: "zenod-counts/v1",
      date,
      at,
      ...counts,
      by_source: bySource,
      definitions: COUNT_DEFINITIONS,
      history: kept.map((day) => ({ date: day, ...keptDays[day]! })),
    };
    this.cached = { at: nowMs, doc };
    return doc;
  }

  current(): PublicCountsDocument {
    if (this.cached && this.now() - this.cached.at < CACHE_MS) return this.cached.doc;
    return this.refresh();
  }

  start(intervalMs = 60 * 60_000): void {
    if (this.timer) return;
    const tick = () => {
      try {
        this.refresh();
      } catch (error) {
        console.error("[counts] could not count:", error instanceof Error ? error.message : String(error));
      }
    };
    tick();
    this.timer = setInterval(tick, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export function mountPublicCounts(app: Hono<{ Bindings: HttpBindings }>, counts: PublicCounts): void {
  app.get("/api/public/counts", (c) => {
    try {
      return c.json(counts.current(), 200, {
        "Cache-Control": "public, max-age=300",
        "Access-Control-Allow-Origin": "*",
      });
    } catch (error) {
      console.error("[counts] could not answer:", error instanceof Error ? error.message : String(error));
      return c.json({ error: "counts unavailable" }, 503);
    }
  });
}
