// E7-S56: the memories saved in the last 24 hours on every real account, split by who saved them.
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { HttpBindings } from "@hono/node-server";
import type { CustomerAccount } from "../src/customerAccounts.js";
import { groupOf, mountMemoriesDayRoute, readMemoriesDay } from "../src/memoriesDay.js";
import { addressKind, teamEmailsFromEnv } from "../src/testerMarks.js";

const account = (id: string, extra: Partial<CustomerAccount> = {}) =>
  ({ account_id: id, user_id: `u-${id}`, stripe_email: `${id}@gmail.com`, github_email: null, tenant_id: `t-${id}`,
     subscription_status: "active", stripe_subscription_id: null, fully_discounted: false, claimed_at: "2026-11-13T20:35:31.021Z", ...extra }) as CustomerAccount;

describe("addressKind", () => {
  const team = teamEmailsFromEnv({ ZENOD_TEAM_EMAILS: "friend@gmail.com" });
  it("separates test, team and real addresses", () => {
    expect(addressKind("someone@gmail.com", team)).toBe("real");
    expect(addressKind("friend@gmail.com", team)).toBe("team");
    expect(addressKind("me@alpha9.io", team)).toBe("team");
    expect(addressKind("jordi+test@alpha9.io", team)).toBe("test");
    expect(addressKind("a@example.com", team)).toBe("test");
    expect(addressKind("x@thing.test", team)).toBe("test");
    expect(addressKind("testa@gmail.com", team)).toBe("real");
  });
});

describe("readMemoriesDay", () => {
  const rows: Record<string, { memoriesSaved: number; memoriesSaved24h: number }> = {
    "t-tester": { memoriesSaved: 4, memoriesSaved24h: 0 },
    "t-payer": { memoriesSaved: 30, memoriesSaved24h: 5 },
    "t-team": { memoriesSaved: 9, memoriesSaved24h: 2 },
    "t-other": { memoriesSaved: 1, memoriesSaved24h: 1 },
    "t-test": { memoriesSaved: 99, memoriesSaved24h: 99 },
  };
  const accounts = [
    account("tester", { fully_discounted: true }),
    account("payer", { stripe_subscription_id: "sub_1" }),
    account("team"),
    account("other", { subscription_status: "checkout_pending" }),
    account("test"),
    account("shared", { tenant_id: "t-payer" }),
    account("none", { tenant_id: null }),
  ];
  const kinds: Record<string, "test" | "team" | "real"> = { team: "team", test: "test" };
  const options = {
    accounts: () => accounts,
    kind: (a: CustomerAccount) => kinds[a.account_id] ?? "real",
    isTester: (a: CustomerAccount) => a.account_id === "tester",
    counts: (tenantId: string, sinceMs: number) => {
      expect(sinceMs).toBe(1_000_000 - 86_400_000);
      return rows[tenantId] ?? { memoriesSaved: 0, memoriesSaved24h: 0 };
    },
    isOps: () => true,
    now: () => 1_000_000,
  };

  it("adds every real account, splits it by who saved, leaves test accounts and shared tenants out", async () => {
    const read = await readMemoriesDay(options);
    expect(read.memoriesSaved24h).toBe(8);
    expect(read.memoriesSaved).toBe(44);
    expect(read.accountsCounted).toBe(4);
    expect(read.testAccountsLeftOut).toBe(1);
    expect(read.split.tester).toEqual({ accounts: 1, accountsSaving24h: 0, memoriesSaved24h: 0, memoriesSaved: 4 });
    expect(read.split.paying).toEqual({ accounts: 1, accountsSaving24h: 1, memoriesSaved24h: 5, memoriesSaved: 30 });
    expect(read.split.team).toEqual({ accounts: 1, accountsSaving24h: 1, memoriesSaved24h: 2, memoriesSaved: 9 });
    expect(read.split.other).toEqual({ accounts: 1, accountsSaving24h: 1, memoriesSaved24h: 1, memoriesSaved: 1 });
    expect(Object.values(read.split).reduce((n, g) => n + g.memoriesSaved24h, 0)).toBe(read.memoriesSaved24h);
  });

  it("reads 0, never invents, when nobody saved", async () => {
    const read = await readMemoriesDay({ ...options, accounts: () => [account("tester", { fully_discounted: true })], counts: () => ({ memoriesSaved: 0, memoriesSaved24h: 0 }) });
    expect(read.memoriesSaved24h).toBe(0);
    expect(read.accountsCounted).toBe(1);
  });

  it("a team account that also holds a free pass is team, a paid one is paying, a free one with no pass is other", () => {
    expect(groupOf(account("a", { fully_discounted: true }), "team", true)).toBe("team");
    expect(groupOf(account("a", { stripe_subscription_id: "s" }), "real", false)).toBe("paying");
    expect(groupOf(account("a", { stripe_subscription_id: "s", subscription_status: "canceled" }), "real", false)).toBe("other");
    // E40-S151: a tester on an extended free month has no discount left and is still never paying
    expect(groupOf(account("a", { stripe_subscription_id: "s", tester_pass: true }), "real", true)).toBe("tester");
    expect(groupOf(account("a", { stripe_subscription_id: "s", tester_pass: true }), "real", false)).toBe("other");
  });

  it("serves other work between accounts instead of holding the server for the whole pass", async () => {
    const order: string[] = [];
    const read = readMemoriesDay({ ...options, counts: (tenantId) => {
      if (!order.length) setImmediate(() => order.push("a user's request"));
      order.push(tenantId);
      return { memoriesSaved: 0, memoriesSaved24h: 0 };
    } });
    await read;
    expect(order.indexOf("a user's request")).toBe(1);
    expect(order.length).toBeGreaterThan(2);
  });

  it("answers only the ops token, with counts and no address or id", async () => {
    const app = new Hono<{ Bindings: HttpBindings }>();
    let ops = false;
    mountMemoriesDayRoute(app, { ...options, isOps: () => ops });
    expect((await app.request("/api/ops/memories/day")).status).toBe(404);
    ops = true;
    const res = await app.request("/api/ops/memories/day");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text).memoriesSaved24h).toBe(8);
    expect(text).not.toMatch(/@|gmail|t-payer|u-payer/);
  });
});
