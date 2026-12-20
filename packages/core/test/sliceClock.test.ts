import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { sliceClock } from "../src/engine/sliceClock.js";
import { findNamedSubjects } from "../src/engine/treeSubjects.js";

/**
 * E7-S57: the weekly tree sweep held the event loop 100 s on the big vault, the healthcheck failed and Swarm killed
 * the task (502 on /testers for about 8 s). Its loops now hand the loop back every ~20 ms and count each capture's
 * words once instead of once per name.
 */
describe("sliceClock", () => {
  it("lets a timer run once the budget is spent, and not before", async () => {
    let fired = 0;
    const timer = setInterval(() => { fired++; }, 1);
    const spend = (ms: number) => { const end = Date.now() + ms; while (Date.now() < end); };

    const roomy = sliceClock(10_000);
    for (let i = 0; i < 3; i++) { spend(5); await roomy(); }
    expect(fired).toBe(0);

    const tight = sliceClock(2);
    for (let i = 0; i < 3; i++) { spend(5); await tight(); await new Promise<void>((resolve) => setTimeout(resolve, 3)); }
    clearInterval(timer);
    expect(fired).toBeGreaterThan(0);
  });
});

describe("named subjects keep their counts after the per-capture text is worked out once", () => {
  it("counts every spelling of a coined name, and nothing a capture merely contains", async () => {
    const root = await mkdtemp(join(tmpdir(), "zenod-slice-"));
    try {
      const put = async (path: string, content: string) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), content); };
      const entry = (n: number, text: string) => `## 09:0${n} note ${n}  ^e-00000${n}\n- source: whatsapp\n- verbatim: no\n\n> ${text}\n`;
      await put(".brain/config.yml", "schema_version: 1\ntags:\n  - work\nconfidence_threshold: 0.7\n");
      await put("Index.md", "---\ntitle: Index\n---\n\n# Index\n");
      await put("Notes/Reports.md", "---\ntitle: Reports\ntype: note\ntags: []\ncreated: 2026-12-01\nupdated: 2026-12-01\nsummary: s.\n---\n\n# Reports\n\nthe moss_lantern console, MossLantern, Moss-Lantern\n");
      await put("Log/2026-12-18.md", `# 2026-12-18\n\n${entry(1, "Moss Lantern and moss-lantern and MOSSLANTERN and moss_lantern, again moss lantern")}\n${entry(2, "the mossy lantern is not it; Moss  Lantern neither (two spaces)")}`);
      await put("Log/2026-12-19.md", `# 2026-12-19\n\n${entry(3, "Moss Lantern roadmap: moss lantern pricing, Moss Lantern demo, MossLantern docs")}\n${entry(4, "one more word on moss lantern")}`);
      const [lantern] = await findNamedSubjects(root, "2026-12-20");
      expect(lantern?.key).toBe("mosslantern");
      expect(lantern!.captures.map(h => [h.capture.key, h.mentions])).toEqual([["2026-12-18#^e-000001", 5], ["2026-12-19#^e-000003", 4], ["2026-12-19#^e-000004", 1]]);
      expect(lantern!.mentions).toBe(10);
      expect(lantern!.days).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
