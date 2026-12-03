import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WAMessage, WAMessageKey } from "@whiskeysockets/baileys";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import QRCode from "qrcode";
import { z } from "zod";

import type { TenantProvisioningStore } from "@zenod/mcp-chassis";
import { normalizeWhatsAppIdentifier } from "./whatsappConfig.js";
import type { SocketFactory, SocketLike } from "./whatsappGateway.js";
import type { WhatsAppInboundEvent } from "./whatsappStore.js";
import { WhatsAppSessionError, type WhatsAppSessionPool } from "./whatsappSessions.js";
import { WHATSAPP_LINK_CODE, whatsappLinkCodeIn, type PhylaxTenantSettingsStore } from "./phylaxTenantSettings.js";
import { centralSttConfig, centralSttModelFor, transcribeWithCentral } from "./centralTranscription.js";

/**
 * EPIC-13 S2 (agent_team E10-S20, Jordi's "Try it" of 1 Dec 2026): a hosted WhatsApp line for an agent builder.
 *
 * One page at /lines: a builder signs up, pays 15 dollars a month a line (Stripe TEST mode only until Jordi approves
 * live charges), scans a QR with a spare phone and gets a key. Each builder is their own Phylax account (tenant), so a
 * line's sends reach that builder's own WhatsApp, and only theirs. A line is one extra-number session (EPIC-20 A9) on
 * a standalone Phylax instance: never Zenod's main number. The builder links their own WhatsApp by sending a one-time
 * code to the line; from then on their replies on the line go to their agent (MCP `line_replies` / `wait_for_reply`,
 * and an optional webhook), voice notes written out first. Off unless PHYLAX_HOSTED_LINES=1.
 *
 * Closed test (EPIC-13 S5, HOSTED_LINES_PAY_QUESTION=1): no card at all. The payment step becomes one question, "would
 * you pay 15 dollars a month for this line?" (yes, no, a note), stored on the builder's account, and the line opens
 * without a charge. Unset the setting to put the Stripe payment step back.
 *
 * TEST phones (PHYLAX_HOSTED_LINES_TEST_PHONES=1): a TEST builder's lines run on simulated phones with fictional
 * 555-01xx numbers, so the whole path is proven without a real person or a real number.
 */

export const HOSTED_LINE_PRICE_USD_CENTS = 1500;
/** A paid month's allowance: 1 unit a message, 1 a second of voice written out (about 5 hours of voice). */
export const HOSTED_LINE_MONTHLY_UNITS = 20_000;
const MONTH_MS = 31 * 24 * 60 * 60 * 1000;
const STORE_FILE = "hosted-lines.json";
const COOKIE = "hl_account";
const MAX_ACCOUNTS = 500;
const MAX_REPLIES_PER_ACCOUNT = 500;
const LINK_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export interface HostedLinesStripe {
  checkout: {
    sessions: {
      create(input: Record<string, unknown>): Promise<{ id: string; url?: string | null }>;
      retrieve(id: string): Promise<{
        id: string;
        client_reference_id?: string | null;
        status?: string | null;
        payment_status?: string | null;
        livemode?: boolean;
        subscription?: string | { id: string } | null;
        customer?: string | { id: string } | null;
      }>;
    };
  };
}

export interface HostedLineAccount {
  accountId: string;
  tenantId: string;
  name: string;
  email: string | null;
  test: boolean;
  status: "awaiting_payment" | "active";
  checkoutSessionId: string | null;
  subscriptionId: string | null;
  paidAt: string | null;
  keyIssuedAt: string | null;
  linkCode: string | null;
  ownerLinkedAt: string | null;
  /** TEST builders only: the fictional number of their own (simulated) phone. */
  testOwnerNumber: string | null;
  /** Closed test (HOSTED_LINES_PAY_QUESTION=1): "would you pay 15 dollars a month for this line?" and why. */
  wouldPay?: "yes" | "no" | null;
  wouldPayNote?: string | null;
  wouldPayAt?: string | null;
  webhookUrl: string | null;
  browserSecretHash: string;
  createdAt: string;
}

export interface HostedLineReply {
  id: number;
  at: string;
  sessionId: string;
  line: string | null;
  kind: "text" | "voice" | "image" | "other";
  text: string;
  transcribed: boolean;
  webhook: "none" | "sent" | "failed";
}

interface StoreShape {
  accounts: HostedLineAccount[];
  replies: Record<string, HostedLineReply[]>;
  nextReplyId: number;
}

export interface HostedLineInboundHelpers {
  markRead(): Promise<void>;
  markStatus(status: string): void;
  downloadAudio(): Promise<Buffer | null>;
}

/** What the hosted lines need from the Phylax runtime, kept narrow so tests can fake it. */
export interface HostedLinesRuntime {
  sessions: WhatsAppSessionPool | undefined;
  sendFromLine(tenantId: string, sessionId: string, recipient: string, text: string): Promise<string>;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function newLinkCode(): string {
  const bytes = randomBytes(8);
  let code = "ZEN-";
  for (const byte of bytes) code += LINK_CODE_ALPHABET[byte % LINK_CODE_ALPHABET.length];
  return code;
}

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

export function hostedLinesEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.PHYLAX_HOSTED_LINES === "1";
}

export function hostedLinesTestPhonesEnabled(env: NodeJS.ProcessEnv): boolean {
  return hostedLinesEnabled(env) && env.PHYLAX_HOSTED_LINES_TEST_PHONES === "1";
}

/** The Stripe key for the line checkout: TEST mode only, refused otherwise (no live charge before Jordi's yes). */
export function hostedLinesStripeKey(env: NodeJS.ProcessEnv): string | null {
  const key = env.HOSTED_LINES_STRIPE_KEY?.trim();
  if (!key) return null;
  if (!/^(sk|rk)_test_/.test(key)) throw new Error("HOSTED_LINES_STRIPE_KEY must be a Stripe TEST key (sk_test_ or rk_test_)");
  return key;
}

// ---------------------------------------------------------------------------------------------------------------
// TEST phones: simulated WhatsApp phones for TEST builders, never a real number.
// ---------------------------------------------------------------------------------------------------------------

interface TestPhoneFile {
  lineNumber: string | null;
  received: Array<{ at: string; to: string; text: string }>;
}

class TestPhoneSocket implements SocketLike {
  readonly emitter = new EventEmitter();
  user: { id: string } | null = null;
  ended = false;
  private counter = 0;
  constructor(private readonly phones: HostedLineTestPhones, readonly sessionDir: string) {}
  ev = {
    on: (event: string, listener: (...args: any[]) => void) => {
      this.emitter.on(event, listener);
    },
  } as SocketLike["ev"];
  async sendMessage(jid: string, content: Parameters<SocketLike["sendMessage"]>[1]) {
    const text = "text" in content ? content.text : content.caption ?? "[picture]";
    this.phones.recordReceived(this.sessionDir, jid, text);
    this.counter += 1;
    return { key: { id: `TEST${Date.now().toString(16)}${this.counter}` } };
  }
  async readMessages(_keys: WAMessageKey[]) {}
  async sendReceipts(_keys: WAMessageKey[]) {}
  async sendPresenceUpdate() {}
  async logout() {}
  end() {
    this.ended = true;
  }
}

export class HostedLineTestPhones {
  private readonly sockets = new Map<string, TestPhoneSocket>();
  private lineCounter = 0;

  /** Sessions of TEST builders get a simulated phone; everyone else the real WhatsApp socket. */
  factory(real: SocketFactory, isTestTenant: (tenantId: string) => boolean): SocketFactory {
    return async (sessionDir) => {
      const tenantId = readSessionTenant(sessionDir);
      if (!tenantId || !isTestTenant(tenantId)) return real(sessionDir);
      const socket = new TestPhoneSocket(this, sessionDir);
      this.sockets.set(sessionDir, socket);
      const file = this.read(sessionDir);
      setTimeout(() => {
        if (socket.ended) return;
        if (file.lineNumber) {
          socket.user = { id: `${file.lineNumber.replace(/^\+/, "")}:7@s.whatsapp.net` };
          socket.emitter.emit("connection.update", { connection: "open" });
        } else {
          socket.emitter.emit("connection.update", { qr: `2@TEST-PHONE-ONLY,${randomBytes(12).toString("base64url")}` });
        }
      }, 5);
      return socket;
    };
  }

  /** The spare TEST phone scans the QR: the line gets a fictional 555-01xx number and connects. */
  scan(sessionDir: string): string {
    const socket = this.sockets.get(sessionDir);
    if (!socket || socket.ended) throw new Error("That line is not waiting for a scan");
    this.lineCounter += 1;
    const number = `+1202555${String(100 + ((Date.now() / 1000 + this.lineCounter) % 100 | 0)).padStart(4, "0")}`;
    const file = this.read(sessionDir);
    file.lineNumber = number;
    this.write(sessionDir, file);
    // A paired session keeps credentials, so the pool reconnects it at boot like a real one.
    writeFileSync(join(sessionDir, "creds.json"), JSON.stringify({ registered: true, me: { id: `${number.slice(1)}:7@s.whatsapp.net`, test: true } }), { mode: 0o600 });
    socket.user = { id: `${number.slice(1)}:7@s.whatsapp.net` };
    socket.emitter.emit("connection.update", { connection: "open" });
    return number;
  }

  /** The TEST builder's own phone sends a message to the line. */
  send(sessionDir: string, fromNumber: string, text: string): string {
    const socket = this.sockets.get(sessionDir);
    if (!socket || socket.ended || !socket.user) throw new Error("That line is not connected");
    const id = `TESTIN${randomBytes(6).toString("hex").toUpperCase()}`;
    const message = {
      key: { id, remoteJid: `${fromNumber.replace(/^\+/, "")}@s.whatsapp.net`, fromMe: false },
      pushName: "TEST builder",
      messageTimestamp: Math.floor(Date.now() / 1000),
      message: { conversation: text },
    } as unknown as WAMessage;
    socket.emitter.emit("messages.upsert", { messages: [message], type: "notify" });
    return id;
  }

  /** What the TEST builder's own phone received from this line, newest last. */
  received(sessionDir: string): TestPhoneFile["received"] {
    return this.read(sessionDir).received;
  }

  recordReceived(sessionDir: string, jid: string, text: string): void {
    const file = this.read(sessionDir);
    const digits = normalizeWhatsAppIdentifier(jid);
    file.received.push({ at: new Date().toISOString(), to: digits ? `+${digits}` : jid, text });
    file.received = file.received.slice(-50);
    this.write(sessionDir, file);
  }

  private read(sessionDir: string): TestPhoneFile {
    try {
      const raw = JSON.parse(readFileSync(join(sessionDir, "test-phone.json"), "utf8")) as Partial<TestPhoneFile>;
      return { lineNumber: raw.lineNumber ?? null, received: Array.isArray(raw.received) ? raw.received : [] };
    } catch {
      return { lineNumber: null, received: [] };
    }
  }

  private write(sessionDir: string, file: TestPhoneFile): void {
    writeFileSync(join(sessionDir, "test-phone.json"), JSON.stringify(file), { mode: 0o600 });
  }
}

function readSessionTenant(sessionDir: string): string | null {
  try {
    const meta = JSON.parse(readFileSync(join(sessionDir, "meta.json"), "utf8")) as { tenantId?: unknown };
    return typeof meta.tenantId === "string" ? meta.tenantId : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The hosted lines service.
// ---------------------------------------------------------------------------------------------------------------

export interface HostedLinesOptions {
  dataDir: string;
  env: NodeJS.ProcessEnv;
  tenantStore: TenantProvisioningStore;
  settings: PhylaxTenantSettingsStore;
  runtime: () => HostedLinesRuntime;
  stripe: HostedLinesStripe | null;
  testPhones: HostedLineTestPhones | null;
  fetchImpl?: typeof fetch;
  transcribe?: (audio: Buffer, fileName: string) => Promise<string | null>;
  /** Opens the paid month's allowance in the usage ledger, so the line's sends and voice notes are metered and capped. */
  grantAllowance?: (input: { tenantId: string; periodId: string; startsAt: number; endsAt: number; amountUnits: number; idempotencyKey: string }) => void;
  now?: () => number;
}

export class HostedLines {
  private readonly path: string;
  private readonly waiters = new Map<string, Set<() => void>>();

  constructor(private readonly options: HostedLinesOptions) {
    mkdirSync(options.dataDir, { recursive: true });
    this.path = join(options.dataDir, STORE_FILE);
  }

  get publicUrl(): string {
    return (this.options.env.HOSTED_LINES_PUBLIC_URL || this.options.env.CUSTOMER_APP_URL || "http://127.0.0.1:8080").replace(/\/$/, "");
  }

  get hasStripe(): boolean {
    return this.options.stripe !== null;
  }

  get testPhonesOn(): boolean {
    return this.options.testPhones !== null;
  }

  isHostedTenant(tenantId: string): boolean {
    return this.load().accounts.some((account) => account.tenantId === tenantId);
  }

  isTestTenant(tenantId: string): boolean {
    return this.load().accounts.some((account) => account.tenantId === tenantId && account.test);
  }

  account(accountId: string): HostedLineAccount | null {
    return this.load().accounts.find((account) => account.accountId === accountId) ?? null;
  }

  byTenant(tenantId: string): HostedLineAccount | null {
    return this.load().accounts.find((account) => account.tenantId === tenantId) ?? null;
  }

  /** The line a notify goes out from when the agent names none: the account's first connected line. */
  defaultFrom(tenantId: string): string | null {
    if (!this.isHostedTenant(tenantId)) return null;
    const line = this.lines(tenantId).find((view) => view.state === "connected");
    return line?.sessionId ?? null;
  }

  lines(tenantId: string) {
    return this.options.runtime().sessions?.list(tenantId) ?? [];
  }

  /** Every line on this instance, any account. */
  lineCount(): number {
    return this.options.runtime().sessions?.list().length ?? 0;
  }

  // -- sign up and pay -------------------------------------------------------------------------------------------

  /** Closed test: sign-up asks "would you pay 15 dollars a month?" instead of taking a card; nothing is charged. */
  get payQuestion(): boolean {
    return this.options.env.HOSTED_LINES_PAY_QUESTION === "1";
  }

  get paymentMode(): "question" | "stripe-test" | "test-builders-skip" | "off" {
    if (this.payQuestion) return "question";
    return this.hasStripe ? "stripe-test" : this.testWithoutStripe ? "test-builders-skip" : "off";
  }

  /** Every builder's answer to the pay question, for the closed test's count. */
  payAnswers(): Array<{ accountId: string; name: string; email: string | null; test: boolean; wouldPay: "yes" | "no" | null; note: string | null; at: string | null }> {
    return this.load().accounts.map((account) => ({
      accountId: account.accountId,
      name: account.name,
      email: account.email,
      test: account.test,
      wouldPay: account.wouldPay ?? null,
      note: account.wouldPayNote ?? null,
      at: account.wouldPayAt ?? null,
    }));
  }

  /** With no Stripe key on the server, a TEST builder may go on without paying (never anyone else). */
  get testWithoutStripe(): boolean {
    return !this.options.stripe && this.testPhonesOn && this.options.env.HOSTED_LINES_TEST_WITHOUT_STRIPE === "1";
  }

  async signUp(input: { name: string; email?: string | null; test?: boolean; wouldPay?: string | null; note?: string | null }): Promise<{ account: HostedLineAccount; browserSecret: string; checkoutUrl: string | null; key: string | null }> {
    const name = input.name.trim().replace(/\s+/g, " ").slice(0, 80);
    if (!name) throw new HostedLineError(400, "Please give a name.");
    const email = input.email?.trim().slice(0, 200) || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HostedLineError(400, "That email does not look right.");
    const test = input.test === true;
    if (test && !this.testPhonesOn) throw new HostedLineError(400, "TEST builders are not open on this server.");
    const question = this.payQuestion;
    const wouldPay = input.wouldPay === "yes" || input.wouldPay === "no" ? input.wouldPay : null;
    if (question && !wouldPay) throw new HostedLineError(400, "Please answer: would you pay 15 dollars a month for this line?");
    const note = question ? input.note?.trim().replace(/\s+/g, " ").slice(0, 1000) || null : null;
    if (!question && !this.options.stripe && !(test && this.testWithoutStripe)) throw new HostedLineError(503, "Payments are not set up on this server yet.");
    const store = this.load();
    if (store.accounts.length >= MAX_ACCOUNTS) throw new HostedLineError(503, "Sign-up is full for now.");
    const accountId = `hl_${randomBytes(8).toString("hex")}`;
    const browserSecret = randomBytes(24).toString("base64url");
    const account: HostedLineAccount = {
      accountId,
      tenantId: `line-${accountId.slice(3)}`,
      name,
      email,
      test,
      status: "awaiting_payment",
      checkoutSessionId: null,
      subscriptionId: null,
      paidAt: null,
      keyIssuedAt: null,
      linkCode: null,
      ownerLinkedAt: null,
      testOwnerNumber: test ? `+1312555${String(100 + (store.accounts.length % 100)).padStart(4, "0")}` : null,
      ...(question ? { wouldPay, wouldPayNote: note, wouldPayAt: new Date(this.now()).toISOString() } : {}),
      webhookUrl: null,
      browserSecretHash: sha256(browserSecret),
      createdAt: new Date(this.now()).toISOString(),
    };
    if (question || !this.options.stripe) {
      store.accounts.push(account);
      this.save(store);
      if (question) console.log(JSON.stringify({ event: "hosted_line.would_pay", account: accountId, test, wouldPay, note: Boolean(note) }));
      const key = await this.activate(account.accountId, { checkoutSessionId: null, subscriptionId: null, periodSeed: `${question ? "trial" : "test"}-${accountId.slice(3)}` });
      return { account: this.account(accountId)!, browserSecret, checkoutUrl: null, key };
    }
    const session = await this.options.stripe.checkout.sessions.create({
      mode: "subscription",
      client_reference_id: accountId,
      ...(email ? { customer_email: email } : {}),
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: HOSTED_LINE_PRICE_USD_CENTS,
          recurring: { interval: "month" },
          product_data: { name: "WhatsApp line for your agent (Zenod)" },
        },
      }],
      metadata: { product: "zenod-hosted-line", account_id: accountId, test_builder: test ? "yes" : "no" },
      subscription_data: { metadata: { product: "zenod-hosted-line", account_id: accountId } },
      success_url: `${this.publicUrl}/lines?paid={CHECKOUT_SESSION_ID}`,
      cancel_url: `${this.publicUrl}/lines?cancelled=1`,
    });
    if (!session.url) throw new HostedLineError(502, "Stripe gave no checkout page.");
    account.checkoutSessionId = session.id;
    store.accounts.push(account);
    this.save(store);
    return { account, browserSecret, checkoutUrl: session.url, key: null };
  }

  /** Back from Stripe: the checkout must be this account's, complete, paid and TEST mode. Issues the key once. */
  async confirmPayment(accountId: string, checkoutSessionId: string): Promise<{ account: HostedLineAccount; key: string | null }> {
    const current = this.account(accountId);
    if (!current) throw new HostedLineError(404, "No such sign-up.");
    if (current.status === "active") return { account: current, key: null };
    if (!this.options.stripe) throw new HostedLineError(503, "Payments are not set up on this server yet.");
    if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(checkoutSessionId)) throw new HostedLineError(400, "That is not a checkout id.");
    const session = await this.options.stripe.checkout.sessions.retrieve(checkoutSessionId);
    if (session.client_reference_id !== accountId) throw new HostedLineError(403, "That payment belongs to another sign-up.");
    if (session.livemode) throw new HostedLineError(403, "Only Stripe TEST payments are taken for now.");
    if (session.status !== "complete" || (session.payment_status !== "paid" && session.payment_status !== "no_payment_required")) {
      throw new HostedLineError(402, "The payment is not finished yet.");
    }
    const key = await this.activate(accountId, {
      checkoutSessionId: session.id,
      subscriptionId: idOf(session.subscription),
      periodSeed: session.id.slice(-12),
    });
    return { account: this.account(accountId)!, key };
  }

  /** Paid (or a TEST builder on a server with no Stripe key): the account's tenant, key and month's allowance. */
  private async activate(accountId: string, paid: { checkoutSessionId: string | null; subscriptionId: string | null; periodSeed: string }): Promise<string> {
    const store = this.load();
    const account = store.accounts.find((candidate) => candidate.accountId === accountId)!;
    account.status = "active";
    account.checkoutSessionId = paid.checkoutSessionId;
    account.subscriptionId = paid.subscriptionId;
    account.paidAt = paid.checkoutSessionId ? new Date(this.now()).toISOString() : null;
    const provisioned = await this.options.tenantStore.provisionTenant({
      tenantId: account.tenantId,
      name: `Hosted line: ${account.name}`,
      plan: account.test ? "hosted-line-test" : "hosted-line",
    });
    account.keyIssuedAt = new Date(this.now()).toISOString();
    const startsAt = this.now();
    this.options.grantAllowance?.({
      tenantId: account.tenantId,
      periodId: `hosted-line-${paid.periodSeed}`,
      startsAt,
      endsAt: startsAt + MONTH_MS,
      amountUnits: HOSTED_LINE_MONTHLY_UNITS,
      idempotencyKey: `hosted-line:${paid.checkoutSessionId ?? paid.periodSeed}`,
    });
    this.save(store);
    console.log(JSON.stringify({ event: "hosted_line.active", account: account.accountId, test: account.test, paid: Boolean(paid.checkoutSessionId) }));
    return provisioned.token;
  }

  /** A new key; the old one stops working at once. */
  async rotateKey(accountId: string): Promise<string> {
    const account = this.activeAccount(accountId);
    const rotated = await this.options.tenantStore.rotateTenantToken(account.tenantId);
    if (!rotated) throw new HostedLineError(500, "Could not make a new key.");
    this.update(accountId, (entry) => {
      entry.keyIssuedAt = new Date(this.now()).toISOString();
    });
    return rotated.token;
  }

  setWebhook(accountId: string, url: string | null): HostedLineAccount {
    this.activeAccount(accountId);
    let normalized: string | null = null;
    if (url?.trim()) {
      const parsed = new URL(url.trim());
      if (parsed.protocol !== "https:") throw new HostedLineError(400, "The webhook must be an https address.");
      normalized = parsed.toString();
    }
    return this.update(accountId, (entry) => {
      entry.webhookUrl = normalized;
    });
  }

  // -- lines -----------------------------------------------------------------------------------------------------

  async addLine(accountId: string, label?: string | null) {
    const account = this.activeAccount(accountId);
    const sessions = this.options.runtime().sessions;
    if (!sessions) throw new HostedLineError(503, "Lines are switched off on this server.");
    const view = await sessions.pair(account.tenantId, { label: label?.trim() || `Line ${this.lines(account.tenantId).length + 1}` }, 8_000);
    this.ensureLinkCode(accountId);
    return view;
  }

  async refreshQr(accountId: string, sessionId: string) {
    const account = this.activeAccount(accountId);
    const sessions = this.options.runtime().sessions;
    if (!sessions) throw new HostedLineError(503, "Lines are switched off on this server.");
    return sessions.pair(account.tenantId, { sessionId }, 8_000);
  }

  async removeLine(accountId: string, sessionId: string): Promise<void> {
    const account = this.activeAccount(accountId);
    const sessions = this.options.runtime().sessions;
    if (!sessions) throw new HostedLineError(503, "Lines are switched off on this server.");
    await sessions.remove(account.tenantId, sessionId);
  }

  /** The one-time code the builder sends from their own WhatsApp to a line, binding their number to this account. */
  ensureLinkCode(accountId: string): string | null {
    const account = this.activeAccount(accountId);
    if (account.ownerLinkedAt) return null;
    const settings = this.options.settings.get(account.tenantId);
    if (settings.verified && settings.phoneNumber) {
      this.update(accountId, (entry) => {
        entry.ownerLinkedAt = entry.ownerLinkedAt ?? new Date(this.now()).toISOString();
        entry.linkCode = null;
      });
      return null;
    }
    const pendingFresh = account.linkCode && settings.verificationExpiresAt && settings.verificationExpiresAt > this.now() + 60_000;
    if (pendingFresh) return account.linkCode;
    const code = newLinkCode();
    if (!WHATSAPP_LINK_CODE.test(code)) throw new HostedLineError(500, "Could not make a link code.");
    this.options.settings.registerLinkCode(account.tenantId, this.now(), code);
    this.update(accountId, (entry) => {
      entry.linkCode = code;
    });
    return code;
  }

  // -- inbound on a line -----------------------------------------------------------------------------------------

  /**
   * A message that came in on a line. Returns false when the line is not a hosted line (the gateway then goes on as
   * before). The builder's own WhatsApp: its link code binds it; its messages are kept for their agent, voice notes
   * written out. Anyone else: kept unread and unanswered, as on any extra number.
   */
  async handleInbound(event: WhatsAppInboundEvent, helpers: HostedLineInboundHelpers): Promise<boolean> {
    if (!event.sessionId) return false;
    const sessions = this.options.runtime().sessions;
    const tenantId = sessions?.tenantOf(event.sessionId) ?? null;
    const account = tenantId ? this.byTenant(tenantId) : null;
    if (!account || !tenantId || account.status !== "active") return false;
    const code = whatsappLinkCodeIn(event.body ?? "");
    if (code && account.linkCode === code && !account.ownerLinkedAt) {
      const verified = this.options.settings.verifyInboundReceipt(event.senderId, code, this.now());
      if (verified && verified.settings.tenantId === tenantId) {
        this.update(account.accountId, (entry) => {
          entry.ownerLinkedAt = new Date(this.now()).toISOString();
          entry.linkCode = null;
        });
        helpers.markStatus("hosted_line_linked");
        await helpers.markRead().catch(() => undefined);
        await this.options.runtime().sendFromLine(
          tenantId,
          event.sessionId,
          verified.settings.phoneNumber ?? event.senderId,
          "Linked. Your agent can message you on this number now, and what you send here goes back to it.",
        ).catch((error: unknown) => console.warn(`[hosted-lines] link reply failed: ${error instanceof Error ? error.message : String(error)}`));
        console.log(JSON.stringify({ event: "hosted_line.owner_linked", account: account.accountId, test: account.test }));
        return true;
      }
    }
    if (!this.options.settings.ownsRecipient(tenantId, "whatsapp", event.senderId)) {
      helpers.markStatus("denied_extra_number");
      return true;
    }
    await helpers.markRead().catch(() => undefined);
    const isVoice = event.mediaType === "audio" || event.mediaType === "ptt";
    let text = (event.body ?? "").trim();
    let transcribed = false;
    if (isVoice) {
      const audio = await helpers.downloadAudio().catch(() => null);
      const written = audio ? await this.transcribe(audio, `${event.messageId}.ogg`) : null;
      if (written) {
        text = written;
        transcribed = true;
      } else {
        text = text || "[voice note: it could not be written out]";
      }
    } else if (!text && event.hasMedia) {
      text = `[${event.mediaType ?? "media"}]`;
    }
    const kind: HostedLineReply["kind"] = isVoice ? "voice" : event.mediaType === "image" ? "image" : event.hasMedia ? "other" : "text";
    const reply = this.recordReply(account, {
      sessionId: event.sessionId,
      line: event.toNumber ?? null,
      kind,
      text,
      transcribed,
    });
    helpers.markStatus("hosted_line_reply");
    if (account.webhookUrl) void this.postWebhook(account, reply);
    return true;
  }

  replies(tenantId: string, afterId = 0, limit = 20): HostedLineReply[] {
    const account = this.byTenant(tenantId);
    if (!account) return [];
    return (this.load().replies[account.accountId] ?? []).filter((reply) => reply.id > afterId).slice(0, Math.max(1, Math.min(limit, 50)));
  }

  /** Wait up to timeoutMs for a reply newer than afterId. */
  async waitForReply(tenantId: string, afterId: number, timeoutMs: number): Promise<HostedLineReply[]> {
    const ready = this.replies(tenantId, afterId);
    if (ready.length) return ready;
    await new Promise<void>((resolve) => {
      const set = this.waiters.get(tenantId) ?? new Set<() => void>();
      this.waiters.set(tenantId, set);
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, Math.min(timeoutMs, 55_000)));
      timer.unref?.();
      set.add(done);
    });
    return this.replies(tenantId, afterId);
  }

  private recordReply(account: HostedLineAccount, input: Omit<HostedLineReply, "id" | "at" | "webhook">): HostedLineReply {
    const store = this.load();
    const reply: HostedLineReply = {
      id: store.nextReplyId,
      at: new Date(this.now()).toISOString(),
      webhook: account.webhookUrl ? "failed" : "none",
      ...input,
    };
    store.nextReplyId += 1;
    const list = store.replies[account.accountId] ?? [];
    list.push(reply);
    store.replies[account.accountId] = list.slice(-MAX_REPLIES_PER_ACCOUNT);
    this.save(store);
    console.log(JSON.stringify({ event: "hosted_line.reply", account: account.accountId, kind: reply.kind, transcribed: reply.transcribed, test: account.test }));
    for (const wake of [...(this.waiters.get(account.tenantId) ?? [])]) wake();
    return reply;
  }

  private async postWebhook(account: HostedLineAccount, reply: HostedLineReply): Promise<void> {
    let outcome: HostedLineReply["webhook"] = "failed";
    try {
      const response = await (this.options.fetchImpl ?? fetch)(account.webhookUrl!, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "zenod-hosted-line/1" },
        body: JSON.stringify({ type: "line.reply", reply }),
        signal: AbortSignal.timeout(10_000),
      });
      outcome = response.ok ? "sent" : "failed";
    } catch {
      outcome = "failed";
    }
    const store = this.load();
    const found = (store.replies[account.accountId] ?? []).find((entry) => entry.id === reply.id);
    if (found) {
      found.webhook = outcome;
      this.save(store);
    }
  }

  private async transcribe(audio: Buffer, fileName: string): Promise<string | null> {
    if (this.options.transcribe) return this.options.transcribe(audio, fileName);
    const cfg = centralSttConfig(this.options.env);
    if (!cfg) return null;
    const result = await transcribeWithCentral(cfg, { data: audio, filename: fileName, model: centralSttModelFor(null, cfg), language: this.options.env.ZENOD_WHISPER_LANGUAGE || "auto" }).catch(() => null);
    return result?.success && result.transcript?.trim() ? result.transcript.trim() : null;
  }

  // -- TEST phones -----------------------------------------------------------------------------------------------

  testScan(accountId: string, sessionId: string): string {
    const account = this.testAccount(accountId);
    const sessions = this.options.runtime().sessions!;
    sessions.get(account.tenantId, sessionId);
    return this.options.testPhones!.scan(sessions.sessionDir(sessionId));
  }

  testSend(accountId: string, sessionId: string, text: string): string {
    const account = this.testAccount(accountId);
    const sessions = this.options.runtime().sessions!;
    sessions.get(account.tenantId, sessionId);
    const body = text.trim().slice(0, 2000);
    if (!body) throw new HostedLineError(400, "Write something to send.");
    return this.options.testPhones!.send(sessions.sessionDir(sessionId), account.testOwnerNumber!, body);
  }

  testReceived(accountId: string) {
    const account = this.testAccount(accountId);
    const sessions = this.options.runtime().sessions!;
    return sessions.list(account.tenantId).flatMap((line) =>
      this.options.testPhones!.received(sessions.sessionDir(line.sessionId)).map((message) => ({ ...message, line: line.number })))
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(-30);
  }

  private testAccount(accountId: string): HostedLineAccount {
    const account = this.activeAccount(accountId);
    if (!account.test || !this.options.testPhones || !account.testOwnerNumber) throw new HostedLineError(404, "Not a TEST builder.");
    return account;
  }

  // -- browser session -------------------------------------------------------------------------------------------

  accountForBrowser(cookie: string | undefined): HostedLineAccount | null {
    if (!cookie) return null;
    const [accountId, secret] = cookie.split(".");
    if (!accountId || !secret) return null;
    const account = this.account(accountId);
    if (!account || !sameHash(account.browserSecretHash, sha256(secret))) return null;
    return account;
  }

  // -- store -----------------------------------------------------------------------------------------------------

  private activeAccount(accountId: string): HostedLineAccount {
    const account = this.account(accountId);
    if (!account) throw new HostedLineError(404, "No such account.");
    if (account.status !== "active") throw new HostedLineError(402, "Finish the payment first.");
    return account;
  }

  private update(accountId: string, change: (account: HostedLineAccount) => void): HostedLineAccount {
    const store = this.load();
    const account = store.accounts.find((candidate) => candidate.accountId === accountId);
    if (!account) throw new HostedLineError(404, "No such account.");
    change(account);
    this.save(store);
    return account;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private load(): StoreShape {
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as Partial<StoreShape>;
      return {
        accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
        replies: raw.replies && typeof raw.replies === "object" ? raw.replies : {},
        nextReplyId: typeof raw.nextReplyId === "number" ? raw.nextReplyId : 1,
      };
    } catch {
      return { accounts: [], replies: {}, nextReplyId: 1 };
    }
  }

  private save(store: StoreShape): void {
    const temp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(store), { mode: 0o600 });
    renameSync(temp, this.path);
  }
}

export class HostedLineError extends Error {
  constructor(readonly status: 400 | 402 | 403 | 404 | 500 | 502 | 503, message: string) {
    super(message);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// MCP tools for a hosted line's key.
// ---------------------------------------------------------------------------------------------------------------

export function registerHostedLineTools(server: McpServer, lines: HostedLines, tenantId: string): void {
  if (!lines.isHostedTenant(tenantId)) return;
  const shape = (reply: HostedLineReply) => ({ id: reply.id, at: reply.at, line: reply.line, kind: reply.kind, text: reply.text, transcribed: reply.transcribed });
  const text = (list: HostedLineReply[]) => list.length
    ? list.map((reply) => `#${reply.id} ${reply.at} ${reply.kind === "voice" ? "(voice, written out) " : ""}${reply.text}`).join("\n")
    : "No replies yet.";
  server.registerTool(
    "line_replies",
    {
      title: "Read replies from your WhatsApp",
      description: "Read what you (the line's owner) sent to this WhatsApp line from your own phone, oldest first, after the id you give. Voice notes come written out. Use the last id you saw as afterId to read only new ones.",
      inputSchema: {
        afterId: z.number().int().min(0).optional().describe("Only replies with a larger id."),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ afterId, limit }) => {
      const list = lines.replies(tenantId, afterId ?? 0, limit ?? 20);
      return { content: [{ type: "text" as const, text: text(list) }], structuredContent: { replies: list.map(shape), lastId: list.at(-1)?.id ?? afterId ?? 0 } };
    },
  );
  server.registerTool(
    "wait_for_reply",
    {
      title: "Wait for a reply on WhatsApp",
      description: "Wait up to timeoutSeconds (at most 55) for the line's owner to answer on WhatsApp, then return the new replies after afterId (empty when none came). Send with notify first, then wait here.",
      inputSchema: {
        afterId: z.number().int().min(0).optional().describe("Only replies with a larger id; use lastId from line_replies."),
        timeoutSeconds: z.number().int().min(1).max(55).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ afterId, timeoutSeconds }) => {
      const list = await lines.waitForReply(tenantId, afterId ?? 0, (timeoutSeconds ?? 30) * 1000);
      return { content: [{ type: "text" as const, text: text(list) }], structuredContent: { replies: list.map(shape), lastId: list.at(-1)?.id ?? afterId ?? 0 } };
    },
  );
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP: the sign-up page and its API.
// ---------------------------------------------------------------------------------------------------------------

async function qrSvgDataUrl(payload: string | null): Promise<string | null> {
  if (!payload) return null;
  const svg = await QRCode.toString(payload, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

function errorResponse(c: Context, error: unknown) {
  if (error instanceof HostedLineError) return c.json({ error: error.message }, error.status);
  if (error instanceof WhatsAppSessionError) {
    return c.json({ error: error.message }, error.code === "not_found" ? 404 : 400);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/limit|already has/i.test(message)) return c.json({ error: message }, 400);
  console.warn(`[hosted-lines] request failed: ${message}`);
  return c.json({ error: "Something went wrong; please try again." }, 500);
}

export function mountHostedLineRoutes(app: Hono<any>, lines: HostedLines, env: NodeJS.ProcessEnv): void {
  const secure = lines.publicUrl.startsWith("https://");
  const current = (c: Context) => lines.accountForBrowser(getCookie(c, COOKIE));
  const needAccount = (c: Context) => {
    const account = current(c);
    if (!account) throw new HostedLineError(404, "Sign up first.");
    return account;
  };
  const noStore = (c: Context) => c.header("cache-control", "no-store");

  app.get("/lines", (c) => {
    noStore(c);
    return c.html(HOSTED_LINES_PAGE);
  });
  app.get("/lines/app.js", (c) => {
    c.header("content-type", "text/javascript; charset=utf-8");
    c.header("cache-control", "no-cache");
    return c.body(HOSTED_LINES_SCRIPT);
  });

  app.get("/lines/api/state", async (c) => {
    noStore(c);
    try {
      const account = current(c);
      const base = {
        priceUsd: HOSTED_LINE_PRICE_USD_CENTS / 100,
        testPhones: lines.testPhonesOn,
        payment: lines.paymentMode,
        linesOnServer: lines.lineCount(),
      };
      if (!account) return c.json({ ...base, account: null });
      const linkCode = account.status === "active" ? lines.ensureLinkCode(account.accountId) : null;
      const fresh = lines.account(account.accountId)!;
      const lineViews = await Promise.all(lines.lines(fresh.tenantId).map(async (line) => ({
        sessionId: line.sessionId,
        label: line.label,
        state: line.state,
        number: line.number,
        lastError: line.lastError,
        qr: await qrSvgDataUrl(line.qr),
      })));
      return c.json({
        ...base,
        account: {
          name: fresh.name,
          status: fresh.status,
          test: fresh.test,
          ownerLinked: Boolean(fresh.ownerLinkedAt),
          linkCode,
          keyIssued: Boolean(fresh.keyIssuedAt),
          mcpUrlShape: `${lines.publicUrl}/mcp/<your key>`,
          webhookUrl: fresh.webhookUrl,
          testOwnerNumber: fresh.testOwnerNumber,
          wouldPay: fresh.wouldPay ?? null,
          replies: lines.replies(fresh.tenantId, 0, 50).slice(-5),
        },
        lines: lineViews,
        testPhone: fresh.test && fresh.status === "active" && lines.testPhonesOn ? lines.testReceived(fresh.accountId) : null,
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/lines/api/signup", async (c) => {
    noStore(c);
    try {
      type SignUpBody = { name?: string; email?: string; test?: boolean; wouldPay?: string; note?: string };
      const body = await c.req.json<SignUpBody>().catch(() => ({} as SignUpBody));
      const result = await lines.signUp({ name: body.name ?? "", email: body.email ?? null, test: body.test === true, wouldPay: body.wouldPay ?? null, note: body.note ?? null });
      setCookie(c, COOKIE, `${result.account.accountId}.${result.browserSecret}`, {
        httpOnly: true,
        sameSite: "Lax",
        secure,
        path: "/lines",
        maxAge: 60 * 60 * 24 * 365,
      });
      return c.json({
        checkoutUrl: result.checkoutUrl,
        key: result.key,
        mcpUrl: result.key ? `${lines.publicUrl}/mcp/${result.key}` : null,
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/lines/api/confirm", async (c) => {
    noStore(c);
    try {
      const account = needAccount(c);
      const body = await c.req.json<{ checkoutSessionId?: string }>().catch(() => ({} as { checkoutSessionId?: string }));
      const result = await lines.confirmPayment(account.accountId, body.checkoutSessionId ?? "");
      return c.json({
        status: result.account.status,
        key: result.key,
        mcpUrl: result.key ? `${lines.publicUrl}/mcp/${result.key}` : null,
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/lines/api/key", async (c) => {
    noStore(c);
    try {
      const account = needAccount(c);
      const key = await lines.rotateKey(account.accountId);
      return c.json({ key, mcpUrl: `${lines.publicUrl}/mcp/${key}` });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/lines/api/lines", async (c) => {
    noStore(c);
    try {
      const account = needAccount(c);
      const body = await c.req.json<{ label?: string; sessionId?: string }>().catch(() => ({} as { label?: string; sessionId?: string }));
      const view = body.sessionId
        ? await lines.refreshQr(account.accountId, body.sessionId)
        : await lines.addLine(account.accountId, body.label ?? null);
      return c.json({ sessionId: view.sessionId, state: view.state });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.delete("/lines/api/lines/:sessionId", async (c) => {
    noStore(c);
    try {
      const account = needAccount(c);
      await lines.removeLine(account.accountId, c.req.param("sessionId"));
      return c.json({ status: "removed" });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/lines/api/webhook", async (c) => {
    noStore(c);
    try {
      const account = needAccount(c);
      const body = await c.req.json<{ url?: string | null }>().catch(() => ({} as { url?: string | null }));
      const updated = lines.setWebhook(account.accountId, body.url ?? null);
      return c.json({ webhookUrl: updated.webhookUrl });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  if (hostedLinesTestPhonesEnabled(env)) {
    app.post("/lines/api/test/scan", async (c) => {
      noStore(c);
      try {
        const account = needAccount(c);
        const body = await c.req.json<{ sessionId?: string }>().catch(() => ({} as { sessionId?: string }));
        const number = lines.testScan(account.accountId, body.sessionId ?? "");
        return c.json({ number });
      } catch (error) {
        return errorResponse(c, error);
      }
    });
    app.post("/lines/api/test/send", async (c) => {
      noStore(c);
      try {
        const account = needAccount(c);
        const body = await c.req.json<{ sessionId?: string; text?: string }>().catch(() => ({} as { sessionId?: string; text?: string }));
        const id = lines.testSend(account.accountId, body.sessionId ?? "", body.text ?? "");
        return c.json({ messageId: id });
      } catch (error) {
        return errorResponse(c, error);
      }
    });
  }
}

const HOSTED_LINES_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>A WhatsApp line for your agent</title>
<meta name="description" content="Your agent messages you on WhatsApp from its own number, and your replies, voice notes too, go back to it. 15 dollars a month a line.">
<style>
:root{--paper:#f6f3ec;--ink:#1d1c1a;--muted:#6b675f;--rule:#d9d3c7;--green:#1f5f45;--card:#fbf9f4;--serif:"Newsreader",Georgia,"Times New Roman",serif;--sans:"Instrument Sans",system-ui,-apple-system,"Segoe UI",sans-serif}
@media (prefers-color-scheme:dark){:root{--paper:#171614;--ink:#ece8df;--muted:#a29d93;--rule:#36332e;--green:#6fbf97;--card:#1e1d1a}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:400 16px/1.5 var(--sans)}
main{max-width:640px;margin:0 auto;padding:40px 16px 64px}
h1{font:500 2.1rem/1.15 var(--serif);margin:0 0 .5rem;letter-spacing:-.01em}
h2{font:500 1.3rem/1.25 var(--serif);margin:0 0 .4rem}
p{margin:.4rem 0}
.lede{color:var(--muted);font-size:1.05rem;margin-bottom:1.6rem}
.flow{display:flex;gap:0;margin:0 0 2rem;padding:0;list-style:none;border:1px solid var(--rule);border-radius:10px;overflow:hidden}
.flow li{flex:1;padding:.75rem .6rem;text-align:center;font-size:.9rem;border-right:1px solid var(--rule);color:var(--muted)}
.flow li:last-child{border-right:0}
.flow li b{display:block;font:500 1rem/1.2 var(--serif);color:var(--ink)}
.flow li.on{color:var(--ink)}
.flow li.on b{color:var(--green)}
section{border-top:1px solid var(--rule);padding:1.4rem 0}
label{display:block;font-size:.9rem;color:var(--muted);margin:.8rem 0 .25rem}
input[type=text],input[type=email],input[type=url]{width:100%;padding:.65rem .75rem;border:1px solid var(--rule);border-radius:8px;background:var(--card);color:var(--ink);font:inherit}
.check{display:flex;gap:.5rem;align-items:center;margin-top:.8rem;color:var(--muted);font-size:.9rem}
button{font:500 1rem var(--sans);padding:.65rem 1.1rem;border-radius:8px;border:1px solid var(--ink);background:transparent;color:var(--ink);cursor:pointer;margin-top:1rem}
button.go{background:var(--green);border-color:var(--green);color:#fff}
button:disabled{opacity:.5;cursor:default}
.price{font:500 1.6rem/1.2 var(--serif)}
.muted{color:var(--muted);font-size:.92rem}
.qr{display:block;width:240px;max-width:100%;height:auto;background:#fff;padding:8px;border-radius:8px;margin:.8rem 0}
.line{border:1px solid var(--rule);border-radius:10px;padding:1rem;margin:.8rem 0;background:var(--card)}
.state{font-size:.85rem;color:var(--muted)}
.state.ok{color:var(--green)}
code,.key{font:500 .9rem ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}
.key{display:block;padding:.7rem;border:1px solid var(--green);border-radius:8px;margin:.6rem 0;background:var(--card)}
.code{font:600 1.4rem ui-monospace,Menlo,monospace;letter-spacing:.05em;color:var(--green)}
.error{color:#b3261e;margin-top:.6rem}
fieldset.ask{border:1px solid var(--rule);border-radius:10px;padding:.8rem 1rem;margin:1rem 0}
fieldset.ask legend{font-weight:600;padding:0 .3rem}
.picks{display:flex;gap:.6rem;margin:.4rem 0 .6rem}
button.pick{min-width:5.5rem;margin-top:0}
button.pick.on{border-width:2px}
button.pick.on{border-color:var(--green);color:var(--green);font-weight:600}
textarea{width:100%;box-sizing:border-box;font:inherit;padding:.5rem .75rem;border:1px solid var(--rule);border-radius:8px;background:var(--card);color:var(--ink)}
.test{border:1px dashed var(--muted);border-radius:10px;padding:1rem;margin-top:1rem}
.test h3{margin:0 0 .3rem;font:600 .8rem var(--sans);letter-spacing:.08em;color:var(--muted)}
.bubble{border:1px solid var(--rule);border-radius:10px;padding:.5rem .7rem;margin:.4rem 0;max-width:90%}
.bubble small{display:block;color:var(--muted);font-size:.75rem}
.bubble.me{margin-left:auto}
[hidden]{display:none!important}
</style>
</head>
<body>
<main>
<h1>A WhatsApp line for your agent</h1>
<p class="lede">Your agent messages you on WhatsApp from its own number. Your replies, voice notes too, go back to it as text. Claude Code, Codex or any MCP agent.</p>
<ol class="flow" id="flow">
<li data-step="pay"><b>1. Sign up</b><span id="paystep">15 dollars a month</span></li>
<li data-step="scan"><b>2. Scan</b>with a spare phone</li>
<li data-step="key"><b>3. Key</b>for your agent</li>
</ol>
<div id="app"><p class="muted">Loading…</p></div>
<p class="muted" style="margin-top:2.5rem">The line is the spare phone's own number, linked as a device, the way WhatsApp Web works. Use a number you can lose: WhatsApp may block unofficial clients. <span id="payfoot">Nothing is charged during the closed test.</span></p>
</main>
<script src="/lines/app.js"></script>
</body>
</html>`;

const HOSTED_LINES_SCRIPT = String.raw`(function(){
var app=document.getElementById('app');
var shownKey=null, polling=null, busy=false;
function el(tag,attrs,children){var n=document.createElement(tag);attrs=attrs||{};for(var k in attrs){if(k==='text')n.textContent=attrs[k];else if(k==='class')n.className=attrs[k];else if(k.slice(0,2)==='on')n.addEventListener(k.slice(2),attrs[k]);else n.setAttribute(k,attrs[k]);}(children||[]).forEach(function(c){if(c)n.appendChild(c);});return n;}
function api(method,path,body){return fetch(path,{method:method,headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined,credentials:'same-origin'}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j;});});}
function step(name){document.querySelectorAll('#flow li').forEach(function(li){li.classList.toggle('on',li.getAttribute('data-step')===name);});}
function showError(box,e){var p=box.querySelector('.error');if(!p){p=el('p',{class:'error'});box.appendChild(p);}p.textContent=e.message||String(e);}
function signup(s){step('pay');
 var q=s.payment==='question';
 var name=el('input',{type:'text',id:'name',autocomplete:'name',placeholder:'Ada Builder'});
 var email=el('input',{type:'email',id:'email',autocomplete:'email',placeholder:'you@example.com'});
 var test=el('input',{type:'checkbox',id:'test'});
 var box=el('section',{},[el('h2',{text:'Sign up'}),el('p',{class:'price',text:q?'Free during the closed test':'15 dollars a month a line'}),el('p',{class:'muted',text:q?'One account each. No card: nothing is charged during the test.':s.payment==='stripe-test'?'One account each. Cancel any time. Card payments run in Stripe test mode for now.':s.payment==='test-builders-skip'?'One account each. No Stripe key on this server yet: only TEST builders can sign up, without paying.':'One account each. Payments are not open on this server yet.'}),
  el('label',{for:'name',text:'Your name'}),name,el('label',{for:'email',text:q?'Email (optional)':'Email for the receipt (optional)'}),email]);
 var pick=null, note=null;
 if(q){var yes=el('button',{type:'button',class:'pick',text:'Yes'}),no=el('button',{type:'button',class:'pick',text:'No'});
  function choose(v){pick=v;yes.classList.toggle('on',v==='yes');no.classList.toggle('on',v==='no');yes.setAttribute('aria-pressed',String(v==='yes'));no.setAttribute('aria-pressed',String(v==='no'));}
  yes.addEventListener('click',function(){choose('yes');});no.addEventListener('click',function(){choose('no');});
  note=el('textarea',{id:'note',rows:'3',placeholder:'What would make it worth it, or why not'});
  box.appendChild(el('fieldset',{class:'ask'},[el('legend',{text:'Would you pay 15 dollars a month for this line?'}),el('div',{class:'picks'},[yes,no]),el('label',{for:'note',text:'A note (optional)'}),note]));}
 if(s.testPhones)box.appendChild(el('label',{class:'check'},[test,document.createTextNode('TEST builder: simulated phones with fictional 555 numbers'+(q?'':', Stripe test card'))]));
 var go=el('button',{class:'go',text:q?'Get my line':'Continue to payment',onclick:function(){if(q&&!pick){showError(box,new Error('Please answer yes or no first.'));return;}go.disabled=true;api('POST','/lines/api/signup',{name:name.value,email:email.value,test:test.checked,wouldPay:pick,note:note?note.value:''}).then(function(r){if(r.checkoutUrl){location.href=r.checkoutUrl;return;}shownKey=r;render();}).catch(function(e){go.disabled=false;showError(box,e);});}});
 box.appendChild(go);app.replaceChildren(box);}
function lineCard(s,line){
 var card=el('div',{class:'line'},[el('h2',{text:line.label||'Line'}),el('p',{class:'state'+(line.state==='connected'?' ok':''),text:line.state==='connected'?('Connected: '+line.number):line.state==='pairing'?'Waiting for the scan':line.state})]);
 if(line.qr){card.appendChild(el('p',{text:'On the spare phone open WhatsApp, then Settings, Linked devices, Link a device, and scan this.'}));card.appendChild(el('img',{class:'qr',src:line.qr,alt:'QR code to link the spare phone'}));card.appendChild(el('p',{class:'muted',text:'A code lasts about a minute.'}));}
 if(line.state!=='connected'&&line.state!=='pairing'){card.appendChild(el('button',{text:'New QR code',onclick:function(){api('POST','/lines/api/lines',{sessionId:line.sessionId}).then(render).catch(function(e){showError(card,e);});}}));}
 if(s.account.test&&line.state==='pairing'){card.appendChild(el('button',{text:'Scan with the TEST phone',onclick:function(){api('POST','/lines/api/test/scan',{sessionId:line.sessionId}).then(render).catch(function(e){showError(card,e);});}}));}
 return card;}
function active(s){
 var a=s.account, lines=s.lines||[], connected=lines.filter(function(l){return l.state==='connected';});
 step(!connected.length?'scan':'key');
 var out=[];
 if(shownKey){out.push(el('section',{},[el('h2',{text:'Your key'}),el('p',{text:'Copy it now. It is shown once; you can make a new one any time.'}),el('code',{class:'key',text:shownKey.mcpUrl}),
  el('p',{class:'muted',text:'Add it to your agent as an MCP server (Claude Code: claude mcp add --transport http whatsapp-line followed by this address). Then: notify to message you, wait_for_reply or line_replies to read your answers.'})]));}
 var linesBox=el('section',{},[el('h2',{text:'Your line'+(lines.length>1?'s':'')})]);
 lines.forEach(function(l){linesBox.appendChild(lineCard(s,l));});
 linesBox.appendChild(el('button',{class:lines.length?'':'go',text:lines.length?'Add another line':'Add a line',onclick:function(ev){ev.target.disabled=true;api('POST','/lines/api/lines',{}).then(render).catch(function(e){ev.target.disabled=false;showError(linesBox,e);});}}));
 out.push(linesBox);
 if(connected.length){
  var link=el('section',{},[el('h2',{text:'Link your own WhatsApp'})]);
  if(a.ownerLinked){link.appendChild(el('p',{class:'state ok',text:'Linked. Messages from your agent reach you, and your replies reach it.'}));}
  else if(a.linkCode){link.appendChild(el('p',{text:'From your own phone, send this code on WhatsApp to '+connected[0].number+':'}));link.appendChild(el('p',{class:'code',text:a.linkCode}));
   if(a.test){link.appendChild(el('button',{text:'Send it from the TEST builder phone',onclick:function(){api('POST','/lines/api/test/send',{sessionId:connected[0].sessionId,text:a.linkCode}).then(render).catch(function(e){showError(link,e);});}}));}}
  out.push(link);}
 if(!shownKey&&a.keyIssued){out.push(el('section',{},[el('h2',{text:'Your key'}),el('p',{class:'muted',text:'Your agent connects to '+a.mcpUrlShape+'. Lost it? Make a new one; the old one stops at once.'}),
  el('button',{text:'Make a new key',onclick:function(){if(!confirm('Make a new key? The old one stops working.'))return;api('POST','/lines/api/key',{}).then(function(k){shownKey=k;render();});}})]));}
 if(a.replies&&a.replies.length){var rb=el('section',{},[el('h2',{text:'Latest replies your agent can read'})]);a.replies.forEach(function(r){rb.appendChild(el('div',{class:'bubble'},[el('small',{text:new Date(r.at).toLocaleString()+(r.kind==='voice'?' · voice, written out':'')}),document.createTextNode(r.text)]));});out.push(rb);}
 if(a.test&&s.testPhone&&connected.length&&a.ownerLinked){
  var t=el('div',{class:'test'},[el('h3',{text:'TEST BUILDER PHONE '+(a.testOwnerNumber||'')})]);
  (s.testPhone||[]).forEach(function(m){t.appendChild(el('div',{class:'bubble'},[el('small',{text:'from '+(m.line||'line')+' · '+new Date(m.at).toLocaleTimeString()}),document.createTextNode(m.text)]));});
  var msg=el('input',{type:'text',id:'testmsg',placeholder:'Reply as the TEST builder'});
  t.appendChild(el('label',{for:'testmsg',text:'Reply on the line'}));t.appendChild(msg);
  t.appendChild(el('button',{text:'Send reply',onclick:function(){api('POST','/lines/api/test/send',{sessionId:connected[0].sessionId,text:msg.value}).then(function(){msg.value='';render();}).catch(function(e){showError(t,e);});}}));
  out.push(el('section',{},[t]));}
 app.replaceChildren.apply(app,out);}
function render(){if(busy)return;busy=true;return api('GET','/lines/api/state').then(function(s){busy=false;
 var ps=document.getElementById('paystep'),pf=document.getElementById('payfoot');if(s.payment==='question'){ps.textContent='no card during the test';pf.textContent='Nothing is charged during the closed test.';}else if(s.payment==='stripe-test'){ps.textContent='15 dollars a month';pf.textContent='Payments run in Stripe test mode during the closed test.';}
 if(!s.account){signup(s);return;}
 if(s.account.status!=='active'){step('pay');var box=el('section',{},[el('h2',{text:'Payment not finished'}),el('p',{text:'Your sign-up is kept. Pay to get your line.'})]);
  box.appendChild(el('button',{class:'go',text:'Start again',onclick:function(){document.cookie='hl_account=; Max-Age=0; path=/lines';location.href='/lines';}}));app.replaceChildren(box);return;}
 active(s);}).catch(function(e){busy=false;app.replaceChildren(el('p',{class:'error',text:e.message}));});}
var params=new URLSearchParams(location.search);var paid=params.get('paid');
if(paid){api('POST','/lines/api/confirm',{checkoutSessionId:paid}).then(function(r){if(r.key)shownKey=r;history.replaceState(null,'','/lines');render();}).catch(function(e){history.replaceState(null,'','/lines');render().then(function(){showError(app,e);});});}
else render();
polling=setInterval(function(){var f=document.activeElement;if(document.hidden||(f&&f.tagName==='INPUT'))return;render();},3000);
})();`;
