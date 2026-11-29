import { mkdtemp, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { searchVault } from "../src/ops/search.js";
import { fileURLToPath } from "node:url";
import { formatMemoryLineage, loadMemoryTree, memoryTreeBuilds } from "../src/vault/lineage.js";

// EPIC-9 E9-3a fixture: a small vault in the E9-2a schema (Tree.md levels 0/1 + page `parent:`),
// three levels deep, with a legacy page that has no parent and one whose parent does not resolve.
const TREE_FIXTURE = fileURLToPath(new URL("./fixtures/tree-vault", import.meta.url));
const FILES: Record<string, string> = {
  "Tree.md": `---\ntitle: Tree\n---\n# Memory tree\n\n## Working memory\n\n- Boat repair | working | [[Projects/Boat repair]] | Deciding on a boat repair.\n- Cabin decision | working | [[Projects/Cabin decision]] | Where to buy a house.\n\n## Long-term memory\n\n- Ventures and work | long-term | [[Areas/Ventures and work]] | The businesses over time.\n`,
  "Projects/Boat repair.md": `---\ntitle: Boat repair\nparent: "[[Tree]]"\nmemory: working\n---\n# Boat repair\n\nOptions dossier.\n`,
  "Projects/Cabin decision.md": `---\ntitle: Cabin decision\nparent: "[[Tree]]"\nmemory: working\n---\nShortlist.\n`,
  "Areas/Ventures and work.md": `---\ntitle: Ventures and work\nparent: "[[Tree]]"\nmemory: long-term\n---\nCompanies.\n`,
  "Notes/Porto quotes 2023.md": `---\ntitle: Porto quotes 2023\nparent: "[[Boat repair]]"\n---\n# Porto quotes\n\nZetaword quote of 4,000 EUR [[2026-10-31#^e-c64e3b]].\n`,
  "Notes/Vigo yards.md": `---\ntitle: Vigo yards\nparent: "[[Boat repair]]"\n---\nZetaword yards in Vigo [[2026-10-30#^e-aaaaaa]] [[2026-10-31#^e-c64e3b]].\n`,
  "Notes/Oakmere.md": `---\ntitle: Oakmere\nparent: "[[Projects/Cabin decision]]"\n---\nZetaword coastal option.\n`,
  "Notes/Kestrel tax.md": `---\ntitle: Kestrel tax\nparent: "[[Ventures and work]]"\n---\nZetaword AEAT and gestorías.\n`,
  "Notes/AEAT filing.md": `---\ntitle: AEAT filing\nparent: "[[Kestrel tax]]"\n---\nZetaword 2026 Q3 filing.\n`,
  "Notes/Legacy page.md": `---\ntitle: Legacy page\n---\nZetaword from before the tree.\n`,
  "Notes/Broken parent.md": `---\ntitle: Broken parent\nparent: "[[Nowhere]]"\n---\nOrphaned.\n`,
  "Log/2026-10-31.md": `# 2026-10-31\n\n## 10:00 Porto quote ^e-c64e3b\n- source: whatsapp\n\n> Porto quote 4,000 EUR\n`,
};

let vault: string;

beforeAll(async () => {
  vault = await mkdtemp(join(tmpdir(), "zenod-lineage-"));
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(vault, path)), { recursive: true });
    await writeFile(join(vault, path), content);
  }
});
afterAll(async () => { await rm(vault, { recursive: true, force: true }); });

const titles = (nodes: Array<{ title: string }>) => nodes.map((node) => node.title);

describe("memory tree lineage (E9-3a)", () => {
  it("returns the root → leaf path and evidence anchor for 5 search hits; ranking unchanged", async () => {
    const hits = await searchVault(vault, "zetaword");
    const tree = await loadMemoryTree(vault);
    const byPath = new Map(await Promise.all(hits.map(async (hit) => [hit.path, await tree.lineageOf(hit.path)] as const)));
    expect(byPath.size).toBe(6);

    const porto = byPath.get("Notes/Porto quotes 2023.md")!;
    expect(porto.placement).toBe("placed");
    expect(porto.lineage).toEqual([
      { path: null, title: "Working memory", memory: "working" },
      { path: "Projects/Boat repair.md", title: "Boat repair", memory: "working" },
      { path: "Notes/Porto quotes 2023.md", title: "Porto quotes 2023", memory: "working" },
    ]);
    expect(porto.evidence).toEqual(["Log/2026-10-31.md#^e-c64e3b"]);
    expect(formatMemoryLineage(porto)).toBe("Working memory › Boat repair › Porto quotes 2023 ← Log/2026-10-31.md#^e-c64e3b");

    expect(titles(byPath.get("Notes/Vigo yards.md")!.lineage)).toEqual(["Working memory", "Boat repair", "Vigo yards"]);
    expect(byPath.get("Notes/Vigo yards.md")!.evidence).toEqual(["Log/2026-10-30.md#^e-aaaaaa", "Log/2026-10-31.md#^e-c64e3b"]);
    expect(titles(byPath.get("Notes/Oakmere.md")!.lineage)).toEqual(["Working memory", "Cabin decision", "Oakmere"]);
    expect(byPath.get("Notes/Oakmere.md")!.lineage[0]!.path).toBeNull();
    expect(titles(byPath.get("Notes/Kestrel tax.md")!.lineage)).toEqual(["Long-term memory", "Ventures and work", "Kestrel tax"]);
    const aeat = byPath.get("Notes/AEAT filing.md")!;
    expect(titles(aeat.lineage)).toEqual(["Long-term memory", "Ventures and work", "Kestrel tax", "AEAT filing"]);
    expect(aeat.lineage.every((node) => node.memory === "long-term")).toBe(true);
  });

  it("returns parent and children for a tree node", async () => {
    const tree = await loadMemoryTree(vault);
    const node = await tree.nodeView("Projects/Boat repair.md");
    expect(node.placement).toBe("placed");
    expect(titles(node.lineage)).toEqual(["Working memory", "Boat repair"]);
    expect(node.parent).toEqual({ path: null, title: "Working memory", memory: "working" });
    expect(node.children).toEqual([
      { path: "Notes/Porto quotes 2023.md", title: "Porto quotes 2023", memory: "working" },
      { path: "Notes/Vigo yards.md", title: "Vigo yards", memory: "working" },
    ]);
    expect(titles((await tree.nodeView("Notes/Kestrel tax.md")).children)).toEqual(["AEAT filing"]);
    expect((await tree.nodeView("Notes/AEAT filing.md")).children).toEqual([]);
  });

  it("an unplaced page returns empty lineage, never an error", async () => {
    const tree = await loadMemoryTree(vault);
    expect(await tree.lineageOf("Notes/Legacy page.md")).toEqual({ placement: "unplaced", lineage: [], evidence: [] });
    expect(await tree.lineageOf("Log/2026-10-31.md")).toMatchObject({ placement: "unplaced", lineage: [] });
    expect(await tree.lineageOf("Notes/Missing.md")).toEqual({ placement: "unplaced", lineage: [], evidence: [] });
    expect(await tree.lineageOf("Notes/Broken parent.md")).toEqual({ placement: "unplaced", lineage: [], evidence: [] });
    expect(await tree.nodeView("Notes/Legacy page.md")).toMatchObject({ placement: "unplaced", lineage: [], parent: null, children: [] });
    expect(formatMemoryLineage(await tree.lineageOf("Notes/Legacy page.md"))).toBe("");
  });

  it("a vault with no Tree.md and no parents (today's vaults) is entirely unplaced", async () => {
    const bare = await mkdtemp(join(tmpdir(), "zenod-lineage-bare-"));
    try {
      await mkdir(join(bare, "Notes"));
      await writeFile(join(bare, "Notes/A.md"), "---\ntitle: A\n---\nBody [[2026-01-01#^e-abcdef]]\n");
      const tree = await loadMemoryTree(bare);
      expect(await tree.lineageOf("Notes/A.md")).toEqual({ placement: "unplaced", lineage: [], evidence: ["Log/2026-01-01.md#^e-abcdef"] });
    } finally { await rm(bare, { recursive: true, force: true }); }
  });

  it("a parent cycle is unplaced, not a hang or an error", async () => {
    const cyc = await mkdtemp(join(tmpdir(), "zenod-lineage-cycle-"));
    try {
      await mkdir(join(cyc, "Notes"));
      await writeFile(join(cyc, "Notes/A.md"), "---\nparent: \"[[B]]\"\n---\nA\n");
      await writeFile(join(cyc, "Notes/B.md"), "---\nparent: \"[[A]]\"\n---\nB\n");
      const tree = await loadMemoryTree(cyc);
      expect(await tree.lineageOf("Notes/A.md")).toEqual({ placement: "unplaced", lineage: [], evidence: [] });
    } finally { await rm(cyc, { recursive: true, force: true }); }
  });

  it("reads E9-2a's tree fixture vault", async () => {
    const tree = await loadMemoryTree(TREE_FIXTURE);
    const porto = await tree.lineageOf("Projects/Boat repair/2023 Porto quotes.md");
    expect(formatMemoryLineage(porto)).toBe("Working memory › Boat repair › 2023 Porto quotes ← Log/2026-10-31.md#^e-c64e3b");
    expect(formatMemoryLineage(await tree.lineageOf("Notes/Travel insurance.md"))).toBe("Long-term memory › Life admin › Travel insurance");
    const root = await tree.nodeView("Projects/Boat repair.md");
    expect(root.parent).toEqual({ path: null, title: "Working memory", memory: "working" });
    expect(root.children.map((child) => child.path)).toEqual(["Projects/Boat repair/2023 Porto quotes.md"]);
  });
});

describe("the tree is kept while the vault is unchanged (E24-M7)", () => {
  it("reuses one tree for unchanged files and builds a new one after any page changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zenod-lineage-cache-"));
    try {
      const past = new Date(Date.now() - 60_000);
      for (const [path, content] of Object.entries(FILES)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), content);
        await utimes(join(dir, path), past, past);
      }
      const first = await loadMemoryTree(dir);
      expect(await loadMemoryTree(dir)).toBe(first);

      // Same size, new parent: the mtime tells it apart.
      const moved = FILES["Notes/Oakmere.md"]!.replace("[[Projects/Cabin decision]]", "[[Projects/Boat repair]]    ");
      await writeFile(join(dir, "Notes/Oakmere.md"), moved);
      const later = new Date(Date.now() - 30_000);
      await utimes(join(dir, "Notes/Oakmere.md"), later, later);
      const second = await loadMemoryTree(dir);
      expect(second).not.toBe(first);
      expect(titles((await second.lineageOf("Notes/Oakmere.md")).lineage)).toEqual(["Working memory", "Boat repair", "Oakmere"]);
      expect(await loadMemoryTree(dir)).toBe(second);

      // A file changed this instant could change again within the same timestamp tick: never reused.
      await writeFile(join(dir, "Notes/Legacy page.md"), FILES["Notes/Legacy page.md"]!);
      const racy = await loadMemoryTree(dir);
      expect(await loadMemoryTree(dir)).not.toBe(racy);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("one tree build at a time while the vault keeps changing (EPIC-24 M44)", () => {
  it("overlapping calls during writes run one build plus one queued, and the last caller sees the last write", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zenod-lineage-flight-"));
    try {
      const past = new Date(Date.now() - 60_000);
      for (const [path, content] of Object.entries(FILES)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), content);
        await utimes(join(dir, path), past, past);
      }
      const before = memoryTreeBuilds();
      const calls: Array<Promise<Awaited<ReturnType<typeof loadMemoryTree>>>> = [];
      // Ten callers, the vault changed before each (a filing writing while searches come in).
      for (let i = 0; i < 10; i++) {
        await writeFile(join(dir, "Notes/Kestrel tax.md"), `${FILES["Notes/Kestrel tax.md"]!}\nline ${i}\n`);
        const at = new Date(Date.now() - 50_000 + i * 1000);
        await utimes(join(dir, "Notes/Kestrel tax.md"), at, at);
        calls.push(loadMemoryTree(dir));
      }
      // The parent moves in the last write: the last caller's tree must show it.
      await writeFile(join(dir, "Notes/Oakmere.md"), FILES["Notes/Oakmere.md"]!.replace("[[Projects/Cabin decision]]", "[[Projects/Boat repair]]    "));
      const last = new Date(Date.now() - 30_000);
      await utimes(join(dir, "Notes/Oakmere.md"), last, last);
      const lastCall = loadMemoryTree(dir);
      const trees = await Promise.all([...calls, lastCall]);
      // Before M44 this was 11 builds, each holding a whole parsed vault at once.
      expect(memoryTreeBuilds() - before).toBeLessThanOrEqual(3);
      expect(titles((await (await lastCall).lineageOf("Notes/Oakmere.md")).lineage)).toEqual(["Working memory", "Boat repair", "Oakmere"]);
      expect(new Set(trees).size).toBeLessThanOrEqual(3);
      // Settled: the next call reuses the newest tree.
      expect(await loadMemoryTree(dir)).toBe(await lastCall);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
