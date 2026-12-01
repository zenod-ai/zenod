import { describe, expect, it } from "vitest";
import { parseWAVersion, resolveWhatsAppWebVersion } from "../src/whatsappVersion.js";

const stale = async () => ({ version: [2, 3000, 1043857760], isLatest: true });
const live = async () => ({ version: [2, 3000, 1056616254], isLatest: true });
const failed = async () => ({ version: [2, 3000, 1027934701], isLatest: false, error: new Error("offline") });

describe("EPIC-20 A11 WhatsApp Web version", () => {
  it("prefers the live WhatsApp Web revision over the stale Baileys repo value", async () => {
    await expect(resolveWhatsAppWebVersion({ env: {}, fetchWaWeb: live, fetchBaileys: stale })).resolves.toEqual({
      version: [2, 3000, 1056616254],
      source: "wa-web",
    });
  });

  it("falls back to the Baileys repo when WhatsApp Web cannot be read", async () => {
    await expect(resolveWhatsAppWebVersion({ env: {}, fetchWaWeb: failed, fetchBaileys: stale })).resolves.toEqual({
      version: [2, 3000, 1043857760],
      source: "baileys-repo",
    });
    const thrown = async () => {
      throw new Error("boom");
    };
    await expect(resolveWhatsAppWebVersion({ env: {}, fetchWaWeb: thrown, fetchBaileys: stale })).resolves.toMatchObject({
      source: "baileys-repo",
    });
  });

  it("uses the bundled value when both sources fail", async () => {
    await expect(resolveWhatsAppWebVersion({ env: {}, fetchWaWeb: failed, fetchBaileys: failed })).resolves.toEqual({
      version: [2, 3000, 1027934701],
      source: "bundled",
    });
  });

  it("honours an operator pin in WHATSAPP_WA_VERSION", async () => {
    await expect(
      resolveWhatsAppWebVersion({ env: { WHATSAPP_WA_VERSION: "2.3000.1060000000" }, fetchWaWeb: live, fetchBaileys: stale }),
    ).resolves.toEqual({ version: [2, 3000, 1060000000], source: "env" });
    expect(parseWAVersion("2,3000,5")).toEqual([2, 3000, 5]);
    expect(parseWAVersion("latest")).toBeNull();
  });
});
