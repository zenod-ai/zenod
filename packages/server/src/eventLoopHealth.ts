import { monitorEventLoopDelay, performance, type EventLoopUtilization, type IntervalHistogram } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";

/** Event-loop health over the last completed window; reported in /api/health, never gates it. */
export interface EventLoopHealth {
  p50Ms: number;
  p99Ms: number;
  maxMs: number;
  /** 0..1 fraction of the window the loop was busy (performance.eventLoopUtilization). */
  utilization: number;
  windowMs: number;
  /** True when this is a completed window; false while the first window is still filling. */
  complete: boolean;
}

export interface EventLoopMonitorOptions {
  windowMs?: number;
  resolutionMs?: number;
  p99WarnMs?: number;
  /** One block this long in a window warns even when p99 and utilization look fine (EPIC-24 M24: a 41 s block in a 60 s window of 20 ms samples). */
  maxWarnMs?: number;
  utilizationWarn?: number;
  /** Minimum gap between warnings. */
  warnIntervalMs?: number;
  warn?: (entry: Record<string, unknown>) => void;
  /**
   * EPIC-24 M44: one `memory.heap` line per window (heap used, heap limit, RSS), so a heap that climbs toward the
   * --max-old-space-size guard shows in the log as a graph long before V8 aborts (production died at 448 MB on 29 Nov).
   */
  memory?: (entry: Record<string, unknown>) => void;
  now?: () => number;
}

const MB = 1_048_576;

/** The process's heap and memory now, in MB (one decimal). */
export function memorySample(): Record<string, unknown> {
  const usage = process.memoryUsage();
  const mb = (n: number) => Math.round((n / MB) * 10) / 10;
  return {
    level: "info",
    event: "memory.heap",
    heap_used_mb: mb(usage.heapUsed),
    heap_total_mb: mb(usage.heapTotal),
    heap_limit_mb: mb(getHeapStatistics().heap_size_limit),
    rss_mb: mb(usage.rss),
    external_mb: mb(usage.external),
  };
}

const NS = 1e6;
const round = (n: number, d = 2) => Number(n.toFixed(d));

function envNumber(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function eventLoopOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): EventLoopMonitorOptions {
  return {
    windowMs: envNumber(env, "EVENT_LOOP_WINDOW_MS", 60_000),
    p99WarnMs: envNumber(env, "EVENT_LOOP_P99_WARN_MS", 200),
    maxWarnMs: envNumber(env, "EVENT_LOOP_MAX_WARN_MS", 5_000),
    utilizationWarn: envNumber(env, "EVENT_LOOP_UTILIZATION_WARN", 0.8),
  };
}

export class EventLoopMonitor {
  private readonly histogram: IntervalHistogram;
  private readonly windowMs: number;
  private readonly p99WarnMs: number;
  private readonly maxWarnMs: number;
  private readonly utilizationWarn: number;
  private readonly warnIntervalMs: number;
  private readonly warn: (entry: Record<string, unknown>) => void;
  private readonly memory: ((entry: Record<string, unknown>) => void) | null;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private elu0: EventLoopUtilization = performance.eventLoopUtilization();
  private windowStart: number;
  private last: EventLoopHealth | null = null;
  private lastWarnAt = Number.NEGATIVE_INFINITY;

  constructor(options: EventLoopMonitorOptions = {}) {
    this.windowMs = options.windowMs ?? 60_000;
    this.p99WarnMs = options.p99WarnMs ?? 200;
    this.maxWarnMs = options.maxWarnMs ?? 5_000;
    this.utilizationWarn = options.utilizationWarn ?? 0.8;
    this.warnIntervalMs = options.warnIntervalMs ?? 60_000;
    this.warn = options.warn ?? ((entry) => console.warn(JSON.stringify(entry)));
    this.memory = options.memory ?? null;
    this.now = options.now ?? Date.now;
    this.histogram = monitorEventLoopDelay({ resolution: options.resolutionMs ?? 20 });
    this.windowStart = this.now();
  }

  start(): this {
    if (this.timer) return this;
    this.histogram.enable();
    this.elu0 = performance.eventLoopUtilization();
    this.windowStart = this.now();
    this.timer = setInterval(() => this.rollWindow(), this.windowMs);
    this.timer.unref();
    return this;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.histogram.disable();
  }

  /** Close the current window: publish it, maybe warn, reset. Exposed for tests. */
  rollWindow(): EventLoopHealth {
    const snapshot = this.read(true);
    this.last = snapshot;
    this.histogram.reset();
    this.elu0 = performance.eventLoopUtilization();
    this.windowStart = this.now();
    this.maybeWarn(snapshot);
    if (this.memory) this.memory(memorySample());
    return snapshot;
  }

  /** Last completed window, or the partial current window before the first roll. */
  snapshot(): EventLoopHealth {
    return this.last ?? this.read(false);
  }

  private read(complete: boolean): EventLoopHealth {
    const h = this.histogram;
    // Histogram is empty (sentinel min/max values) before the first sample lands.
    const empty = h.count === 0;
    return {
      p50Ms: empty ? 0 : round(h.percentile(50) / NS),
      p99Ms: empty ? 0 : round(h.percentile(99) / NS),
      maxMs: empty ? 0 : round(h.max / NS),
      utilization: round(performance.eventLoopUtilization(this.elu0).utilization, 3),
      windowMs: Math.max(0, this.now() - this.windowStart),
      complete,
    };
  }

  private maybeWarn(s: EventLoopHealth): void {
    if (s.p99Ms <= this.p99WarnMs && s.utilization <= this.utilizationWarn && s.maxMs < this.maxWarnMs) return;
    const t = this.now();
    if (t - this.lastWarnAt < this.warnIntervalMs) return;
    this.lastWarnAt = t;
    this.warn({
      level: "warn",
      event: "event_loop.lag",
      p50_ms: s.p50Ms,
      p99_ms: s.p99Ms,
      max_ms: s.maxMs,
      utilization: s.utilization,
      window_ms: s.windowMs,
      p99_threshold_ms: this.p99WarnMs,
      max_threshold_ms: this.maxWarnMs,
      utilization_threshold: this.utilizationWarn,
    });
  }
}

let shared: EventLoopMonitor | null = null;

/** Process-wide monitor, started lazily on first use (unref'd, so it never keeps the process alive). */
export function sharedEventLoopMonitor(): EventLoopMonitor {
  if (!shared) {
    shared = new EventLoopMonitor({
      ...eventLoopOptionsFromEnv(),
      ...(process.env.ZENOD_HEAP_LOG === "0" ? {} : { memory: (entry: Record<string, unknown>) => console.info(JSON.stringify(entry)) }),
    }).start();
  }
  return shared;
}

export function eventLoopHealth(): EventLoopHealth {
  return sharedEventLoopMonitor().snapshot();
}
