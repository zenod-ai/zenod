// EPIC-20 A12 (agent_team E6-S304): a voice note that reached the gateway and is still not filed 45 minutes later
// gets one WhatsApp line in its own chat, once.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PhylaxChannelsOrgan } from "../src/phylaxChannels.js";
import { PhylaxPortedRuntime } from "../src/phylaxPortedRuntime.js";
import { voiceNotFiledReply } from "../src/voiceReplyWords.js";
import { WhatsAppStore, type WhatsAppInboundEvent } from "../src/whatsappStore.js";

vi.mock("@whiskeysockets/baileys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@whiskeysockets/baileys")>();
  return {
    ...actual,
    downloadContentFromMessage: vi.fn(async function* (input?: { testBytes?: string }) {
      yield Buffer.from(input?.testBytes ?? "voice-bytes");
    }),
  };
});

const MIN = 60_000;
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const voice = (messageId: string, mediaType: "ptt" | "audio" = "ptt"): WhatsAppInboundEvent => ({
  messageId,
  chatId: "34611111111@s.whatsapp.net",
  senderId: "34611111111@s.whatsapp.net",
  senderName: "Alpha",
  chatName: "Alpha",
  isGroup: false,
  timestamp: 1,
  body: "",
  hasMedia: true,
  mediaType,
  mimeType: "audio/ogg",
  fileName: null,
  mediaRaw: { testBytes: messageId },
});

function job(store: WhatsAppStore, id: string, createdAt: number, durationSeconds: number | null = 1773) {
  store.createVoiceJob({
    providerMessageId: id,
    tenantId: "alpha",
    conversationKey: "whatsapp:34611111111",
    senderId: "34611111111@s.whatsapp.net",
    chatId: "34611111111@s.whatsapp.net",
    artifactRef: `artifact-${id}`,
    artifactPath: `/tmp/${id}.ogg`,
    artifactSha256: "0".repeat(64),
    mimeType: "audio/ogg",
    fileName: null,
    captionText: "",
    durationSeconds,
    state: "queued",
  }, createdAt);
}

describe("EPIC-20 A12: unfiled voice notes", () => {
  it("lists a voice job not filed 45 minutes after it arrived, inside 24 hours, until it is filed", () => {
    const store = new WhatsAppStore(":memory:");
    const t0 = Date.parse("2026-11-29T14:02:00Z");
    job(store, "stuck", t0);
    job(store, "old", t0 - 25 * 60 * MIN);
    expect(store.unfiledVoiceNotes(t0 + 44 * MIN)).toEqual([]);
    const due = store.unfiledVoiceNotes(t0 + 46 * MIN);
    expect(due).toEqual([
      expect.objectContaining({ providerMessageId: "stuck", state: "queued", receivedAt: t0, durationSeconds: 1773, alerted: false }),
    ]);
    store.markUnfiledVoiceAlerted("stuck", t0 + 46 * MIN, "sent-1");
    expect(store.unfiledVoiceNotes(t0 + 47 * MIN)[0]?.alerted).toBe(true);
  });

  it("lists an inbound voice message that never became a voice job as not staged", () => {
    const store = new WhatsAppStore(":memory:");
    store.recordInbound(voice("lost-audio", "audio"));
    store.recordInbound({ ...voice("text"), hasMedia: false, mediaType: null, body: "Hi" });
    const now = Date.now() + 46 * MIN;
    expect(store.unfiledVoiceNotes(now)).toEqual([
      expect.objectContaining({ providerMessageId: "lost-audio", state: "not_staged", tenantId: null, alerted: false }),
    ]);
  });

  it("says when it arrived, how long it is, and whether the audio is kept, in plain words", () => {
    const at = Date.parse("2026-11-29T14:02:30Z");
    expect(voiceNotFiledReply(at, 1773, true)).toBe(
      "⚠️ Your voice note from 14:02 UTC, 30 min is not in your Log yet, 45 minutes after it arrived. The audio is kept and the team is on it. You get the usual reply when it lands.",
    );
    expect(voiceNotFiledReply(at, 20, true)).not.toContain("min is");
    expect(voiceNotFiledReply(at, null, false)).toContain("Please send it again.");
  });

  it("tells the sender once on WhatsApp, and never for a filed note", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "phylax-unfiled-"));
    dirs.push(dataDir);
    const sent: Array<{ jid: string; text: string }> = [];
    const organ = new PhylaxChannelsOrgan({
      dataDir,
      routes: { resolve: () => ({ tenantId: "alpha", downstreamUrl: "https://ring.test/mcp/alpha", downstreamToken: "alpha-token" }) },
      artifactUrl: (tenantId, artifactId) => `https://phylax.test/artifacts/${tenantId}/${artifactId}`,
      // A transcription that never finishes: the note stays unfiled.
      transcriber: { transcribe: () => new Promise(() => undefined) },
      async callDownstream() {
        return { content: [{ type: "text", text: "Voice handled." }] };
      },
    });
    const runtime = new PhylaxPortedRuntime(dataDir, organ, {}, {
      probeVoiceDuration: async () => 1773,
      whatsappSocketFactory: async () => ({
        ev: {
          on(eventName: string, listener: (update: Record<string, unknown>) => void) {
            if (eventName === "connection.update") queueMicrotask(() => listener({ connection: "open" }));
          },
        },
        async sendMessage(jid: string, content: { text: string }) {
          sent.push({ jid, text: content.text });
          return { key: { id: `sent-${sent.length}` } };
        },
      }),
    });
    runtime.settings.setWhatsAppSettings({ enabled: true, providerMode: "self_host_dev", acceptAll: true });
    await runtime.whatsapp.start();
    try {
      await runtime.whatsapp.handleEvent(voice("long-note"));
      await vi.waitFor(() => expect(runtime.whatsappStore.voiceJob("long-note")?.state).toBe("transcribing"));
      const before = sent.length;
      expect(await runtime.alertUnfiledVoiceNotes(Date.now() + 10 * MIN)).toBe(0);
      const later = Date.now() + 46 * MIN;
      expect(await runtime.alertUnfiledVoiceNotes(later)).toBe(1);
      const told = sent.slice(before);
      expect(told).toHaveLength(1);
      expect(told[0]!.jid).toContain("34611111111");
      expect(told[0]!.text).toMatch(/^⚠️ Your voice note from \d\d:\d\d UTC, 30 min is not in your Log yet, 45 minutes after it arrived\./);
      // Once per note.
      expect(await runtime.alertUnfiledVoiceNotes(later + 5 * MIN)).toBe(0);
      expect(sent.length).toBe(before + 1);
      expect(runtime.whatsappStore.unfiledVoiceNotes(later)[0]).toMatchObject({ providerMessageId: "long-note", alerted: true });
    } finally {
      runtime.close();
    }
  });
});
