import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { candidatePages } from "../src/engine/meaningNotes.js";
import { resumeSlicedWork, SLICED_WORK_STOPPED, stopSlicedWork } from "../src/engine/sliceClock.js";
import { discoverTree } from "../src/engine/treeDiscover.js";
import { findNamedSubjects } from "../src/engine/treeSubjects.js";
import { scanVault } from "../src/vault/pages.js";
import { seedTreeFiles, type SeedNode } from "../src/vault/treeSeed.js";

/**
 * E24-M47: production zenod-mt was killed by its own health check on Sunday 13 and Sunday 20 Dec at about 03:00Z
 * (exit 137): the weekly tree sweep held the event loop 6-7 s in findNamedSubjects, in topic naming
 * (captureTerms/phraseScore/titlePhrases) and in scorePages/candidatePages (infra-vps E15-R57). On a large made-up
 * tree (no real captures) none of them may hold the loop over 1 s, and a sweep told to stop (SIGTERM) stops at once.
 */
const PAGES = 900;
const DAYS = 30;
const CAPTURES_PER_DAY = 80;
const COINED_NAMES = 300;
const TODAY = "2026-12-20";
const MAX_HOLD_MS = 1_000;

/** Deterministic pseudo-random numbers (mulberry32), so the fixture is the same on every run. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = ["mo", "ra", "ten", "vel", "dor", "kai", "lun", "bri", "sol", "fen", "tar", "quo", "zel", "pim", "hal", "nor", "wex", "gil", "oru", "sam"];

function fixture(): Array<{ path: string; content: string }> {
  const random = rng(4747);
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)]!;
  const word = () => `${pick(SYLLABLES)}${pick(SYLLABLES)}${pick(SYLLABLES)}`;
  // 40 topics of 12 words each, plus coined product names the person keeps saying ("Moravel Lantern" style).
  const topics = Array.from({ length: 40 }, () => Array.from({ length: 12 }, word));
  const coined = Array.from({ length: COINED_NAMES }, () => {
    const [a, b] = [word(), word()];
    return { snake: `${a}_${b}`, spoken: `${a} ${b}`, camel: `${a.charAt(0).toUpperCase()}${a.slice(1)}${b.charAt(0).toUpperCase()}${b.slice(1)}` };
  });
  const seeded: SeedNode[] = Array.from({ length: 6 }, (_, i) => ({
    name: `Seed ${i + 1}`, kind: i < 3 ? "working" : "long-term", path: `${i < 3 ? "Projects" : "Areas"}/Seed ${i + 1}.md`, summary: `Seeded root ${i + 1}.`,
  }));
  const files: Array<{ path: string; content: string }> = [
    { path: ".brain/config.yml", content: "schema_version: 1\ntags:\n  - work\nconfidence_threshold: 0.7\n" },
    { path: "Index.md", content: "---\ntitle: Index\n---\n\n# Index\n\nTop of the vault.\n" },
    ...seedTreeFiles(seeded, "2026-07-01"),
  ];
  const anchors: string[] = [];
  for (let d = 0; d < DAYS; d++) {
    const date = new Date(Date.parse(`${TODAY}T00:00:00Z`) - d * 86_400_000).toISOString().slice(0, 10);
    const entries: string[] = [`# ${date}`, ""];
    for (let c = 0; c < CAPTURES_PER_DAY; c++) {
      const anchor = `e-${(d * 1000 + c).toString(16).padStart(6, "0")}`;
      anchors.push(`${date}#^${anchor}`);
      const topic = pick(topics);
      const name = pick(coined);
      const text = [...Array.from({ length: 40 }, () => pick(topic)), name.spoken, pick([name.snake, name.camel, name.spoken]), ...Array.from({ length: 20 }, () => pick(topic))].join(" ");
      const hh = String(Math.floor(c / 4) % 24).padStart(2, "0");
      const mm = String((c % 4) * 15).padStart(2, "0");
      entries.push(`## ${hh}:${mm} ${text.slice(0, 30)}  ^${anchor}`, "- source: whatsapp", "- verbatim: no", "", `> ${text}`, "");
    }
    files.push({ path: `Log/${date}.md`, content: entries.join("\n") });
  }
  for (let p = 0; p < PAGES; p++) {
    const topic = topics[p % topics.length]!;
    const title = `${pick(topic)} ${pick(topic)} ${pick(topic)} ${p}`;
    const parent = seeded[p % seeded.length]!.path.replace(/\.md$/, "");
    const name = pick(coined);
    const cites = Array.from({ length: 3 }, () => `([[${pick(anchors)}]])`).join(" ");
    const body = `${Array.from({ length: 120 }, () => pick(topic)).join(" ")} ${name.snake} ${name.camel} ${cites}`;
    files.push({
      path: `Notes/${title}.md`,
      content: ["---", `title: ${title}`, "type: note", "tags: []", "created: 2026-08-01", "updated: 2026-08-01", `summary: ${title}.`, `parent: "[[${parent}]]"`, "---", "", `# ${title}`, "", body, "", "See [[Index]].", ""].join("\n"),
    });
  }
  return files;
}

/** Longest gap between ticks of a 5 ms timer while `work` runs: how long the event loop was held. */
async function longestHold<T>(work: () => Promise<T>): Promise<{ held: number; result: T }> {
  let last = Date.now();
  let held = 0;
  const timer = setInterval(() => { const now = Date.now(); held = Math.max(held, now - last); last = now; }, 5);
  try {
    const result = await work();
    held = Math.max(held, Date.now() - last);
    return { held, result };
  } finally {
    clearInterval(timer);
  }
}

describe("the weekly sweep never holds the event loop over 1 s on a large tree (E24-M47)", () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "zenod-m47-"));
    for (const file of fixture()) {
      await mkdir(dirname(join(root, file.path)), { recursive: true });
      await writeFile(join(root, file.path), file.content);
    }
  }, 60_000);
  afterAll(async () => { await rm(root, { recursive: true, force: true }); });

  it("findNamedSubjects hands the loop back", async () => {
    const { held, result } = await longestHold(() => findNamedSubjects(root, TODAY));
    expect(result.length).toBeGreaterThan(0);
    expect(held).toBeLessThan(MAX_HOLD_MS);
  }, 120_000);

  it("discoverTree (topic naming: captureTerms, phraseScore, titlePhrases) hands the loop back", async () => {
    const { held, result } = await longestHold(() => discoverTree(root, { today: TODAY }));
    expect(result?.roots.length).toBeGreaterThan(0);
    expect(held).toBeLessThan(MAX_HOLD_MS);
  }, 240_000);

  it("candidatePages (scorePages) hands the loop back on a long capture", async () => {
    const snapshot = await scanVault(root);
    // A long capture of many distinct words: every word is tested against every page (terms x pages).
    const random = rng(2712);
    const content = Array.from({ length: 6000 }, () => `${SYLLABLES[Math.floor(random() * 20)]}${SYLLABLES[Math.floor(random() * 20)]}${SYLLABLES[Math.floor(random() * 20)]}${Math.floor(random() * 10)}`).join(" ");
    const { held, result } = await longestHold(() => candidatePages(root, snapshot, content, []));
    expect(result.length).toBeGreaterThan(0);
    expect(held).toBeLessThan(MAX_HOLD_MS);
  }, 120_000);

  it("a sweep told to stop (SIGTERM) stops at its next slice", async () => {
    const started = Date.now();
    const run = discoverTree(root, { today: TODAY });
    setTimeout(stopSlicedWork, 50);
    try {
      await expect(run).rejects.toThrow(SLICED_WORK_STOPPED);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      resumeSlicedWork();
    }
  }, 60_000);
});
