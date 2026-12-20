/**
 * E7-S57: the weekly tree sweep (Sunday 03:04Z) held the event loop 100 s on the big vault: name counting and
 * topic naming are synchronous loops. The healthcheck (6 tries, 5 s) failed, Swarm killed the task (exit 137) and a
 * start-first roll cannot help because that is a kill, not an update: 502 for about 8 s on /testers.
 * Same remedy as the memory index (EPIC-24 M35): after about `budgetMs` of work a loop hands the event loop back for
 * one macrotask (timers, sockets and the healthcheck run before it goes on). Results are exactly what one block gave.
 *
 * E24-M47: the sweep also stops when the process is told to stop (SIGTERM, `stopSlicedWork`): a stoppable clock throws
 * `sliced_work_stopped` at its next slice, the sweep reverts what it wrote, and the shutdown ends well inside Swarm's
 * 60 s stop grace instead of being force-killed mid-sweep. Filing keeps its own clocks unstoppable: M35 hands those
 * jobs back instead.
 */
export const SLICE_BUDGET_MS = 20;
export const SLICED_WORK_STOPPED = "sliced_work_stopped";

let stopping = false;

/** SIGTERM: every stoppable slice clock throws `sliced_work_stopped` at its next slice. */
export function stopSlicedWork(): void {
  stopping = true;
}

/** Tests only: let stoppable work run again. */
export function resumeSlicedWork(): void {
  stopping = false;
}

export interface SliceClockOptions {
  /** Throw `sliced_work_stopped` once the process is stopping (`stopSlicedWork`). */
  stoppable?: boolean;
}

/** `await slice()` inside a loop: a no-op until the budget is spent, then one macrotask pause. */
export function sliceClock(budgetMs: number = SLICE_BUDGET_MS, options: SliceClockOptions = {}): () => Promise<void> {
  let since = Date.now();
  return async () => {
    if (options.stoppable && stopping) throw new Error(SLICED_WORK_STOPPED);
    if (Date.now() - since < budgetMs) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    since = Date.now();
    if (options.stoppable && stopping) throw new Error(SLICED_WORK_STOPPED);
  };
}
