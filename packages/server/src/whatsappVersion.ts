/**
 * EPIC-20 A11 (1 Dec 2026): which WhatsApp Web version Phylax announces.
 *
 * WhatsApp closes the socket with 405 ("client too old") when the announced
 * web version falls too far behind. Until A11 we asked only the Baileys repo
 * (fetchLatestBaileysVersion), whose published version had stood still at
 * 2.3000.1043857760 while WhatsApp Web moved to 2.3000.1056616254: from
 * 1 Dec 00:17Z every connect was refused with 405 and the line stayed down.
 *
 * Order now: an operator pin (WHATSAPP_WA_VERSION, "2.3000.N"), then the live
 * client revision WhatsApp Web itself serves (fetchLatestWaWebVersion reads
 * web.whatsapp.com/sw.js), then the Baileys repo, then Baileys' bundled value.
 */
import { fetchLatestBaileysVersion, fetchLatestWaWebVersion } from "@whiskeysockets/baileys";

export type WAVersion = [number, number, number];
export type WAVersionSource = "env" | "wa-web" | "baileys-repo" | "bundled";

interface FetchResult {
  version: number[];
  isLatest: boolean;
  error?: unknown;
}

export interface WAVersionDeps {
  env?: NodeJS.ProcessEnv;
  fetchWaWeb?: () => Promise<FetchResult>;
  fetchBaileys?: () => Promise<FetchResult>;
}

export function parseWAVersion(raw: string | undefined): WAVersion | null {
  const match = raw?.trim().match(/^(\d+)[.,](\d+)[.,](\d+)$/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export async function resolveWhatsAppWebVersion(
  deps: WAVersionDeps = {},
): Promise<{ version: WAVersion; source: WAVersionSource }> {
  const env = deps.env ?? process.env;
  const pinned = parseWAVersion(env.WHATSAPP_WA_VERSION);
  if (pinned) return { version: pinned, source: "env" };

  const fetchWaWeb = deps.fetchWaWeb ?? (() => fetchLatestWaWebVersion({}));
  const fetchBaileys = deps.fetchBaileys ?? (() => fetchLatestBaileysVersion());

  let fallback: WAVersion | null = null;
  for (const [source, fetcher] of [
    ["wa-web", fetchWaWeb],
    ["baileys-repo", fetchBaileys],
  ] as const) {
    try {
      const result = await fetcher();
      const version = result.version as WAVersion;
      if (result.isLatest && version?.length === 3) return { version, source };
      fallback ??= version?.length === 3 ? version : null;
    } catch {
      // try the next source
    }
  }
  if (fallback) return { version: fallback, source: "bundled" };
  // Both fetchers failed outright: hand Baileys the last value we saw work.
  return { version: [2, 3000, 1056616254], source: "bundled" };
}
