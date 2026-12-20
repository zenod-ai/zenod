/**
 * E7-S57: the weekly tree sweep (Sunday 03:04Z) held the event loop 100 s on the big vault: name counting and
 * topic naming are synchronous loops. The healthcheck (6 tries, 5 s) failed, Swarm killed the task (exit 137) and a
 * start-first roll cannot help because that is a kill, not an update: 502 for about 8 s on /testers.
 * Same remedy as the memory index (EPIC-24 M35): after about `budgetMs` of work a loop hands the event loop back for
 * one macrotask (timers, sockets and the healthcheck run before it goes on). Results are exactly what one block gave.
 */
export const SLICE_BUDGET_MS = 20;

/** `await slice()` inside a loop: a no-op until the budget is spent, then one macrotask pause. */
export function sliceClock(budgetMs: number = SLICE_BUDGET_MS): () => Promise<void> {
  let since = Date.now();
  return async () => {
    if (Date.now() - since < budgetMs) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    since = Date.now();
  };
}
