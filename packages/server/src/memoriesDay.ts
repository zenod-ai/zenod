import { setImmediate as nextTurn } from "node:timers/promises";
import type { HttpBindings } from "@hono/node-server";
import type { Context, Hono } from "hono";
import { onTesterPass, type CustomerAccount } from "./customerAccounts.js";
import type { AccountKind } from "./testerMarks.js";
import type { TenantJobCounts } from "./testerProgress.js";

/**
 * EPIC-7 E7-S56 (Jordi's call_edd801b7, 29 Nov: "a healthy live memory count ... if they're zero, that's a super bad
 * result"): the memories Zenod finished saving in the last 24 hours on EVERY real account, not testers only, for the
 * team's key-result check `zenod-memories-day`, read over ssh on VPS1 so the ops token never leaves it. Test accounts
 * are left out (and Zenod's own self-tests, which tenantJobCounts already drops). Counts only: no email, id or note.
 */
export const DAY_MS = 86_400_000;

export type MemoriesGroup = "tester" | "paying" | "team" | "other";
const GROUPS: readonly MemoriesGroup[] = ["tester", "paying", "team", "other"];

export interface MemoriesDayOptions {
  accounts: () => CustomerAccount[];
  /** test, team or real (the operator's own mark first) */
  kind: (account: CustomerAccount) => AccountKind;
  isTester: (account: CustomerAccount) => boolean;
  counts: (tenantId: string, sinceMs: number) => Pick<TenantJobCounts, "memoriesSaved" | "memoriesSaved24h">;
  isOps: (c: Context) => boolean;
  now?: () => number;
}

export interface MemoriesGroupRead {
  accounts: number;
  /** accounts that saved at least one memory in the last 24 hours */
  accountsSaving24h: number;
  memoriesSaved24h: number;
  memoriesSaved: number;
}

export interface MemoriesDayRead {
  generatedAt: string;
  windowHours: 24;
  /** the number: memories finished in the last 24 hours, every real account */
  memoriesSaved24h: number;
  /** every real account, all time, so growth shows */
  memoriesSaved: number;
  accountsCounted: number;
  /** the split of the number by who saved it; the four add up to the total */
  split: Record<MemoriesGroup, MemoriesGroupRead>;
  /** accounts left out as test accounts (a count only; their memories are never added) */
  testAccountsLeftOut: number;
}

/** A paid subscription of someone who is not on a free pass (a full discount, or a tester's extended month). */
function isPaying(account: CustomerAccount): boolean {
  return Boolean(account.stripe_subscription_id) && !account.fully_discounted && !onTesterPass(account)
    && (account.subscription_status === "active" || account.subscription_status === "past_due" || account.subscription_status === "paused");
}

export function groupOf(account: CustomerAccount, kind: AccountKind, isTester: boolean): MemoriesGroup {
  if (kind === "team") return "team";
  if (isTester) return "tester";
  return isPaying(account) ? "paying" : "other";
}

export async function readMemoriesDay(options: MemoriesDayOptions): Promise<MemoriesDayRead> {
  const nowMs = options.now?.() ?? Date.now();
  const since = nowMs - DAY_MS;
  const split = Object.fromEntries(GROUPS.map((g) => [g, { accounts: 0, accountsSaving24h: 0, memoriesSaved24h: 0, memoriesSaved: 0 }])) as Record<MemoriesGroup, MemoriesGroupRead>;
  const seen = new Set<string>();
  let testAccountsLeftOut = 0;
  for (const account of options.accounts()) {
    // a tenant is read once, whoever holds it; an account that never got a memory place has nothing to count
    if (!account.tenant_id || seen.has(account.tenant_id)) continue;
    seen.add(account.tenant_id);
    // E7-S62: each account is read synchronously; without this the whole pass held every user and the health check.
    await nextTurn();
    const kind = options.kind(account);
    if (kind === "test") {
      testAccountsLeftOut += 1;
      continue;
    }
    const counts = options.counts(account.tenant_id, since);
    const group = split[groupOf(account, kind, options.isTester(account))];
    group.accounts += 1;
    group.memoriesSaved24h += counts.memoriesSaved24h;
    group.memoriesSaved += counts.memoriesSaved;
    if (counts.memoriesSaved24h > 0) group.accountsSaving24h += 1;
  }
  const all = Object.values(split);
  return {
    generatedAt: new Date(nowMs).toISOString(),
    windowHours: 24,
    memoriesSaved24h: all.reduce((n, g) => n + g.memoriesSaved24h, 0),
    memoriesSaved: all.reduce((n, g) => n + g.memoriesSaved, 0),
    accountsCounted: all.reduce((n, g) => n + g.accounts, 0),
    split,
    testAccountsLeftOut,
  };
}

export function mountMemoriesDayRoute(app: Hono<{ Bindings: HttpBindings }>, options: MemoriesDayOptions): void {
  app.get("/api/ops/memories/day", async (c) => {
    if (!options.isOps(c)) return c.json({ error: "not found" }, 404);
    return c.json(await readMemoriesDay(options));
  });
}
