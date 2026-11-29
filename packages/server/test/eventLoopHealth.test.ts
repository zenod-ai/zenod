import { describe, expect, it } from "vitest";
import { EventLoopMonitor, eventLoopOptionsFromEnv } from "../src/eventLoopHealth.js";

function busy(ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* block the loop */ }
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("EventLoopMonitor", () => {
  it("reports a snapshot shape before and after a window rolls", async () => {
    const m = new EventLoopMonitor({ windowMs: 60_000 }).start();
    try {
      const s = m.snapshot();
      expect(s.complete).toBe(false);
      expect(s.p99Ms).toBeGreaterThanOrEqual(0);
      await tick(60);
      const r = m.rollWindow();
      expect(r.complete).toBe(true);
      expect(m.snapshot()).toEqual(r);
      expect(r.utilization).toBeGreaterThanOrEqual(0);
      expect(r.utilization).toBeLessThanOrEqual(1);
    } finally {
      m.stop();
    }
  });

  it("detects a blocked loop and warns at most once per interval", async () => {
    let t = 1_000_000;
    const warnings: Record<string, unknown>[] = [];
    const m = new EventLoopMonitor({
      p99WarnMs: 50,
      now: () => t,
      warn: (e) => warnings.push(e),
    }).start();
    try {
      await tick(30);
      busy(300);
      await tick(40);
      const s = m.rollWindow();
      expect(s.maxMs).toBeGreaterThan(100);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({ event: "event_loop.lag", level: "warn" });

      busy(300);
      await tick(40);
      t += 10_000; // inside the 60s rate limit
      m.rollWindow();
      expect(warnings).toHaveLength(1);

      busy(300);
      await tick(40);
      t += 60_000;
      m.rollWindow();
      expect(warnings).toHaveLength(2);
    } finally {
      m.stop();
    }
  });

  it("warns on one long block even when p99 and utilization look fine (19 Nov: a 41 s block in a 60 s window)", async () => {
    const warnings: Record<string, unknown>[] = [];
    const m = new EventLoopMonitor({
      p99WarnMs: 10_000, utilizationWarn: 2, maxWarnMs: 150, warn: (e) => warnings.push(e),
    }).start();
    try {
      await tick(30);
      busy(300);
      await tick(40);
      m.rollWindow();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({ event: "event_loop.lag", max_threshold_ms: 150 });
      expect(Number(warnings[0]!.max_ms)).toBeGreaterThanOrEqual(150);
    } finally {
      m.stop();
    }
  });

  it("does not warn when under thresholds", async () => {
    const warnings: unknown[] = [];
    const m = new EventLoopMonitor({ p99WarnMs: 10_000, utilizationWarn: 2, warn: (e) => warnings.push(e) }).start();
    try {
      await tick(50);
      m.rollWindow();
      expect(warnings).toHaveLength(0);
    } finally {
      m.stop();
    }
  });

  it("reads thresholds from env and ignores bad values", () => {
    expect(
      eventLoopOptionsFromEnv({
        EVENT_LOOP_P99_WARN_MS: "500",
        EVENT_LOOP_UTILIZATION_WARN: "0.5",
        EVENT_LOOP_WINDOW_MS: "bad",
      }),
    ).toEqual({ windowMs: 60_000, p99WarnMs: 500, maxWarnMs: 5_000, utilizationWarn: 0.5 });
    expect(eventLoopOptionsFromEnv({ EVENT_LOOP_MAX_WARN_MS: "2000" }).maxWarnMs).toBe(2_000);
  });
});

describe("memory.heap line per window (EPIC-24 M44)", () => {
  it("logs heap used, heap limit and RSS in MB at each window when asked, and nothing when not", () => {
    const lines: Array<Record<string, unknown>> = [];
    const monitor = new EventLoopMonitor({ windowMs: 60_000, memory: (entry) => lines.push(entry), warn: () => {} });
    monitor.rollWindow();
    monitor.rollWindow();
    monitor.stop();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ event: "memory.heap", level: "info" });
    for (const key of ["heap_used_mb", "heap_total_mb", "heap_limit_mb", "rss_mb", "external_mb"]) expect(typeof lines[0]![key]).toBe("number");
    expect(lines[0]!.heap_limit_mb as number).toBeGreaterThan(lines[0]!.heap_used_mb as number);
    const quiet = new EventLoopMonitor({ windowMs: 60_000, warn: () => {} });
    expect(() => quiet.rollWindow()).not.toThrow();
    quiet.stop();
  });
});
