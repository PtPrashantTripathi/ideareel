// A small concurrency pool for the staging fan-out. Unlike Promise.all it never rejects: every task runs to completion even when a
// sibling failed, so the work (and the money) already spent on the others is kept instead of being thrown away mid-flight.

/** Run `worker` over `items` with at most `concurrency` in flight, started in order. Results keep the item order. */
export async function runPool<T, R>(items: readonly T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = { status: 'fulfilled', value: await worker(items[index] as T, index) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  };
  const lanes = Number.isFinite(concurrency) ? Math.max(1, Math.min(Math.floor(concurrency), items.length)) : 1;
  await Promise.all(Array.from({ length: lanes }, lane));
  return results;
}

/** The first rejection in item order (or undefined). Aborts win: an interrupted run must not be reported as some scene's failure. */
export function firstFailure(results: readonly PromiseSettledResult<unknown>[], signal?: AbortSignal): unknown {
  if (signal?.aborted) return signal.reason ?? new DOMException('aborted', 'AbortError');
  const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  return rejected?.reason;
}
