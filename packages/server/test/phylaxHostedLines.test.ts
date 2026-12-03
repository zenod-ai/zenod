import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";

import { createPhylaxUnit } from "../src/phylaxUnit.js";
import type { HostedLinesStripe } from "../src/phylaxHostedLines.js";

/**
 * EPIC-13 S2 (agent_team E10-S20): the hosted WhatsApp line, end to end on TEST phones: a TEST builder signs up,
 * pays in Stripe test mode, scans the QR with the TEST spare phone, gets a key, links their own (TEST) WhatsApp with
 * the code, their agent messages them from the line and reads their reply. No real person, no real number.
 */

const dirs: string[] = [];
const servers: ServerType[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!().catch(() => undefined);
  while (servers.length) servers.pop()!.close();
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

function fakeStripe(overrides: { livemode?: boolean; status?: string } = {}) {
  const sessions = new Map<string, Record<string, unknown>>();
  const stripe: HostedLinesStripe & { created: Array<Record<string, unknown>> } = {
    created: [],
    checkout: {
      sessions: {
        async create(input) {
          const id = `cs_test_a${sessions.size + 1}XYZ`;
          sessions.set(id, input);
          stripe.created.push(input);
          return { id, url: `https://checkout.stripe.com/c/pay/${id}` };
        },
        async retrieve(id) {
          const input = sessions.get(id);
          if (!input) throw new Error("No such checkout.session");
          return {
            id,
            client_reference_id: input.client_reference_id as string,
            status: overrides.status ?? "complete",
            payment_status: "paid",
            livemode: overrides.livemode ?? false,
            subscription: `sub_test_${id.slice(-4)}`,
            customer: "cus_test_1",
          };
        },
      },
    },
  };
  return stripe;
}

async function boot(stripe: ReturnType<typeof fakeStripe> | null = fakeStripe(), extraEnv: Record<string, string> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "phylax-hosted-lines-"));
  dirs.push(dataDir);
  const unit = createPhylaxUnit({
    dataDir,
    ...(stripe ? { hostedLinesStripe: stripe } : {}),
    env: {
      CHASSIS_VAULT_MASTER_KEY: "52".repeat(32),
      ACCOUNT_STATE_SECRET: "s".repeat(40),
      PHYLAX_PREWARM_LOCAL_MODEL: "0",
      PHYLAX_INSTANCE_MODE: "standalone",
      PHYLAX_INSTANCE_ID: "hosted-lines-test",
      PHYLAX_SERVICE_NUMBER_ID: "hosted-lines-test",
      PHYLAX_HOSTED_LINES: "1",
      PHYLAX_HOSTED_LINES_TEST_PHONES: "1",
      HOSTED_LINES_PUBLIC_URL: "http://127.0.0.1",
      ...extraEnv,
    },
  });
  closers.push(() => unit.close());
  const server = await new Promise<ServerType>((resolve) => {
    const active = serve({ fetch: unit.app.fetch, port: 0 }, () => resolve(active));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { unit, base, stripe };
}

function browser(base: string) {
  let cookie = "";
  return async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const set = response.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return { status: response.status, json: (await response.json()) as T };
  };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 3000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() - start > ms) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

type State = {
  account: null | { status: string; linkCode: string | null; ownerLinked: boolean; test: boolean };
  lines: Array<{ sessionId: string; state: string; number: string | null; qr: string | null }>;
  testPhone: Array<{ text: string; line: string | null }> | null;
  linesOnServer: number;
};

async function signUpAndPay(base: string, name = "TEST builder") {
  const call = browser(base);
  const signup = await call<{ checkoutUrl: string }>("POST", "/lines/api/signup", { name, test: true });
  expect(signup.status).toBe(200);
  const checkoutId = signup.json.checkoutUrl.split("/").at(-1)!;
  const confirmed = await call<{ status: string; key: string; mcpUrl: string }>("POST", "/lines/api/confirm", { checkoutSessionId: checkoutId });
  expect(confirmed.status).toBe(200);
  return { call, checkoutId, key: confirmed.json.key, mcpUrl: confirmed.json.mcpUrl };
}

describe("hosted WhatsApp line for an agent builder (EPIC-13 S2)", () => {
  it("signs up, pays in test mode, pairs a TEST phone, links the owner, and carries messages both ways", async () => {
    const { base, stripe } = await boot();
    const page = await fetch(`${base}/lines`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("A WhatsApp line for your agent");

    const { call, key, mcpUrl } = await signUpAndPay(base);
    expect(stripe.created[0]).toMatchObject({
      mode: "subscription",
      line_items: [{ price_data: { currency: "usd", unit_amount: 1500, recurring: { interval: "month" } } }],
    });
    expect(key).toMatch(/\S{20,}/);
    expect(mcpUrl).toBe(`http://127.0.0.1/mcp/${key}`);

    // The key is shown once: a second confirm gives none.
    const again = await call<{ key: string | null }>("POST", "/lines/api/confirm", { checkoutSessionId: "cs_test_a1XYZ" });
    expect(again.json.key).toBeNull();

    // Add a line: the page gets a QR code to scan with the spare phone.
    const added = await call<{ sessionId: string; state: string }>("POST", "/lines/api/lines", {});
    expect(added.json.state).toBe("pairing");
    const pairing = await call<State>("GET", "/lines/api/state");
    expect(pairing.json.lines[0]!.qr).toMatch(/^data:image\/svg\+xml;base64,/);

    // The TEST spare phone scans it.
    const scanned = await call<{ number: string }>("POST", "/lines/api/test/scan", { sessionId: added.json.sessionId });
    expect(scanned.json.number).toMatch(/^\+1202555\d{4}$/);
    const connected = await until(() => call<State>("GET", "/lines/api/state"), (r) => r.json.lines[0]?.state === "connected");
    expect(connected.json.lines[0]!.number).toBe(scanned.json.number);
    const linkCode = connected.json.account!.linkCode!;
    expect(linkCode).toMatch(/^ZEN-[2-9A-Z]{8}$/);

    // The agent cannot send before the owner is linked.
    const agent = new Client({ name: "test-builder-agent", version: "1" });
    await agent.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${key}`)));
    closers.push(() => agent.close());
    const early = await agent.callTool({ name: "notify", arguments: { text: "hello?" } });
    expect(early.isError).toBe(true);

    // Before linking, a message without the code is kept out: it never reaches the agent.
    await call("POST", "/lines/api/test/send", { sessionId: added.json.sessionId, text: "who is this" });

    // The TEST builder sends the code from their own phone: linked, and the line says so.
    await call("POST", "/lines/api/test/send", { sessionId: added.json.sessionId, text: linkCode });
    const linked = await until(() => call<State>("GET", "/lines/api/state"), (r) => r.json.account?.ownerLinked === true);
    expect(linked.json.account!.ownerLinked).toBe(true);
    const confirmText = await until(() => call<State>("GET", "/lines/api/state"), (r) => (r.json.testPhone ?? []).length > 0);
    expect(confirmText.json.testPhone![0]!.text).toMatch(/^Linked\./);

    // The agent's tools: its numbers are only its own lines (no shared default number).
    const numbers = await agent.callTool({ name: "whatsapp_numbers", arguments: {} });
    const listed = (numbers.structuredContent as { numbers: Array<{ isDefault: boolean; number: string }> }).numbers;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ isDefault: false, number: scanned.json.number });

    // The agent messages its owner: it goes out from the line to the TEST builder's phone.
    const sent = await agent.callTool({ name: "notify", arguments: { text: "Tests are green on the payments branch. Merge to main?" } });
    expect(sent.isError).toBeFalsy();
    const receipts = (sent.structuredContent as { receipts: Array<{ from: string; status: string }> }).receipts;
    expect(receipts[0]).toMatchObject({ status: "sent", from: scanned.json.number });
    const onPhone = await until(() => call<State>("GET", "/lines/api/state"), (r) => (r.json.testPhone ?? []).length > 1);
    expect(onPhone.json.testPhone!.at(-1)!.text).toBe("Tests are green on the payments branch. Merge to main?");

    // The owner replies on the line; the agent reads it.
    const waiting = agent.callTool({ name: "wait_for_reply", arguments: { afterId: 0, timeoutSeconds: 5 } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await call("POST", "/lines/api/test/send", { sessionId: added.json.sessionId, text: "Yes, merge it, and tell me when the deploy is live." });
    const answered = await waiting;
    const replies = (answered.structuredContent as { replies: Array<{ text: string; kind: string }>; lastId: number }).replies;
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ kind: "text", text: "Yes, merge it, and tell me when the deploy is live." });
    const read = await agent.callTool({ name: "line_replies", arguments: {} });
    const all = (read.structuredContent as { replies: Array<{ text: string }> }).replies;
    // The stranger's message and the link code never reach the agent.
    expect(all.map((reply) => reply.text)).toEqual(["Yes, merge it, and tell me when the deploy is live."]);
  }, 20_000);

  it("one account per builder: two builders, each line reaches only its own owner, and more than 4 lines run", async () => {
    const { base } = await boot();
    const first = await signUpAndPay(base, "TEST builder one");
    const second = await signUpAndPay(base, "TEST builder two");
    // The first builder adds 4 lines, the second 1: five lines on one server, more than one account's old cap.
    for (let i = 0; i < 4; i += 1) expect((await first.call("POST", "/lines/api/lines", {})).status).toBe(200);
    const fifth = await first.call("POST", "/lines/api/lines", {});
    expect(fifth.status).toBe(400); // the default cap of 4 a builder still holds without the server setting
    const other = await second.call<{ sessionId: string }>("POST", "/lines/api/lines", {});
    expect(other.status).toBe(200);
    const state = await second.call<State>("GET", "/lines/api/state");
    expect(state.json.linesOnServer).toBe(5);
    // The second builder cannot touch the first builder's line.
    const firstLines = await first.call<State>("GET", "/lines/api/state");
    const theft = await second.call("POST", "/lines/api/test/scan", { sessionId: firstLines.json.lines[0]!.sessionId });
    expect(theft.status).toBe(404);
  }, 20_000);

  it("takes no live payment and no payment that is not finished or not this sign-up's", async () => {
    const live = await boot(fakeStripe({ livemode: true }));
    const call = browser(live.base);
    const signup = await call<{ checkoutUrl: string }>("POST", "/lines/api/signup", { name: "TEST builder", test: true });
    const refused = await call<{ error: string }>("POST", "/lines/api/confirm", { checkoutSessionId: signup.json.checkoutUrl.split("/").at(-1) });
    expect(refused.status).toBe(403);
    expect(refused.json.error).toMatch(/TEST/);

    const open = await boot(fakeStripe({ status: "open" }));
    const callOpen = browser(open.base);
    const pending = await callOpen<{ checkoutUrl: string }>("POST", "/lines/api/signup", { name: "TEST builder", test: true });
    const notYet = await callOpen("POST", "/lines/api/confirm", { checkoutSessionId: pending.json.checkoutUrl.split("/").at(-1) });
    expect(notYet.status).toBe(402);
    const noLine = await callOpen("POST", "/lines/api/lines", {});
    expect(noLine.status).toBe(402);

    const mixed = await boot();
    const a = browser(mixed.base);
    const b = browser(mixed.base);
    await a("POST", "/lines/api/signup", { name: "TEST builder a", test: true });
    const bSignup = await b<{ checkoutUrl: string }>("POST", "/lines/api/signup", { name: "TEST builder b", test: true });
    const stolen = await a("POST", "/lines/api/confirm", { checkoutSessionId: bSignup.json.checkoutUrl.split("/").at(-1) });
    expect(stolen.status).toBe(403);
  }, 20_000);

  it("with no Stripe key, only a TEST builder goes on, without paying, and gets a working key", async () => {
    const { base } = await boot(null, { HOSTED_LINES_TEST_WITHOUT_STRIPE: "1" });
    const stranger = browser(base);
    const refused = await stranger("POST", "/lines/api/signup", { name: "Someone real" });
    expect(refused.status).toBe(503);
    const call = browser(base);
    const signup = await call<{ checkoutUrl: string | null; key: string; mcpUrl: string }>("POST", "/lines/api/signup", { name: "TEST builder", test: true });
    expect(signup.json.checkoutUrl).toBeNull();
    expect(signup.json.key).toMatch(/\S{20,}/);
    const state = await call<State & { payment: string }>("GET", "/lines/api/state");
    expect(state.json.payment).toBe("test-builders-skip");
    expect(state.json.account!.status).toBe("active");
    expect((await call("POST", "/lines/api/lines", {})).status).toBe(200);
  });

  it("closed test (EPIC-13 S5): no card, the pay question is stored per builder, and one setting turns payment back", async () => {
    const { base, stripe } = await boot(fakeStripe(), { HOSTED_LINES_PAY_QUESTION: "1" });
    const page = await (await fetch(`${base}/lines/app.js`)).text();
    expect(page).toContain("Would you pay 15 dollars a month for this line?");
    const unanswered = await browser(base)("POST", "/lines/api/signup", { name: "Real builder" });
    expect(unanswered.status).toBe(400);
    const real = browser(base);
    const signup = await real<{ checkoutUrl: string | null; key: string; mcpUrl: string }>("POST", "/lines/api/signup", {
      name: "Real builder", wouldPay: "yes", note: "if it stays up",
    });
    expect(signup.status).toBe(200);
    expect(signup.json.checkoutUrl).toBeNull();
    expect(signup.json.key).toMatch(/\S{20,}/);
    expect(stripe!.created).toHaveLength(0);
    const state = await real<State & { payment: string; account: { status: string; test: boolean; wouldPay: string } }>("GET", "/lines/api/state");
    expect(state.json.payment).toBe("question");
    expect(state.json.account.status).toBe("active");
    expect(state.json.account.test).toBe(false);
    expect(state.json.account.wouldPay).toBe("yes");
    const other = browser(base);
    await other("POST", "/lines/api/signup", { name: "TEST builder", test: true, wouldPay: "no" });
    expect((await other<{ account: { wouldPay: string } }>("GET", "/lines/api/state")).json.account.wouldPay).toBe("no");
    // Turned back: the same kind of sign-up goes to Stripe again.
    const { base: paid, stripe: paidStripe } = await boot(fakeStripe());
    const back = await browser(paid)<{ checkoutUrl: string | null; key: string | null }>("POST", "/lines/api/signup", { name: "Real builder", wouldPay: "yes" });
    expect(back.json.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect(back.json.key).toBeNull();
    expect(paidStripe!.created).toHaveLength(1);
  });

  it("is never on Zenod's own line and is off unless switched on", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "phylax-hosted-lines-zenod-"));
    dirs.push(dataDir);
    expect(() => createPhylaxUnit({
      dataDir,
      env: {
        CHASSIS_VAULT_MASTER_KEY: "52".repeat(32),
        PHYLAX_PREWARM_LOCAL_MODEL: "0",
        PHYLAX_INSTANCE_MODE: "zenod",
        PHYLAX_HOSTED_LINES: "1",
      },
    })).toThrow(/standalone/);
    const { base } = await boot(fakeStripe(), { PHYLAX_HOSTED_LINES: "0" });
    expect((await fetch(`${base}/lines/api/state`)).status).not.toBe(200);
  });
});

describe("a voice reply on a hosted line (EPIC-13 S2)", () => {
  it("is written out before the agent reads it, and goes to the builder's webhook", async () => {
    const { HostedLines } = await import("../src/phylaxHostedLines.js");
    const dataDir = await mkdtemp(join(tmpdir(), "phylax-hosted-voice-"));
    dirs.push(dataDir);
    const posted: unknown[] = [];
    const lines = new HostedLines({
      dataDir,
      env: {},
      tenantStore: { provisionTenant: () => ({ token: "k", record: {} }) } as never,
      settings: { ownsRecipient: (_t: string, _c: string, sender: string) => sender.startsWith("1312555") } as never,
      runtime: () => ({ sessions: { tenantOf: () => "line-1" } as never, sendFromLine: async () => "id" }),
      stripe: null,
      testPhones: null,
      transcribe: async (audio) => `written: ${audio.toString()}`,
      fetchImpl: (async (_url: string, init: { body: string }) => {
        posted.push(JSON.parse(init.body));
        return new Response("{}", { status: 200 });
      }) as never,
    });
    // Seed an active account the way confirmPayment leaves it.
    const store = { accounts: [{ accountId: "hl_1", tenantId: "line-1", name: "TEST builder", email: null, test: true, status: "active", checkoutSessionId: "cs_test_x", subscriptionId: null, paidAt: "x", keyIssuedAt: "x", linkCode: null, ownerLinkedAt: "x", testOwnerNumber: "+13125550100", webhookUrl: "https://agent.example.test/hook", browserSecretHash: "00", createdAt: "x" }], replies: {}, nextReplyId: 1 };
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(dataDir, "hosted-lines.json"), JSON.stringify(store));
    const statuses: string[] = [];
    const handled = await lines.handleInbound({
      messageId: "m1", chatId: "13125550100@s.whatsapp.net", senderId: "13125550100@s.whatsapp.net", senderName: "", chatName: "",
      isGroup: false, timestamp: 0, body: "", hasMedia: true, mediaType: "ptt", mimeType: "audio/ogg", fileName: null,
      sessionId: "wa_000000000001", toNumber: "+12025550100",
    }, { markRead: async () => {}, markStatus: (s) => statuses.push(s), downloadAudio: async () => Buffer.from("ship it") });
    expect(handled).toBe(true);
    expect(statuses).toEqual(["hosted_line_reply"]);
    expect(lines.replies("line-1")).toMatchObject([{ kind: "voice", text: "written: ship it", transcribed: true, line: "+12025550100" }]);
    await until(async () => posted.length, (n) => n > 0);
    expect(posted[0]).toMatchObject({ type: "line.reply", reply: { text: "written: ship it" } });

    // Someone else's voice note on the line is refused and never kept.
    statuses.length = 0;
    await lines.handleInbound({
      messageId: "m2", chatId: "x", senderId: "34600000000@s.whatsapp.net", senderName: "", chatName: "",
      isGroup: false, timestamp: 0, body: "hi", hasMedia: false, mediaType: null, mimeType: null, fileName: null,
      sessionId: "wa_000000000001", toNumber: "+12025550100",
    }, { markRead: async () => {}, markStatus: (s) => statuses.push(s), downloadAudio: async () => null });
    expect(statuses).toEqual(["denied_extra_number"]);
    expect(lines.replies("line-1")).toHaveLength(1);
  });
});
