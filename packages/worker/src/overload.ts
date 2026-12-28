/**
 * D1 overload.
 *
 * A D1 database runs one query at a time. When it has done too much work in a short window it
 * refuses every query for a few seconds with "D1 DB is overloaded". The query never ran, so
 * trying again later is safe.
 *
 * - Ingest retries with backoff: every step of an event batch or a replay chunk is safe to
 *   repeat (events are INSERT OR IGNORE by id, replay chunks are counted once), and without a
 *   retry the browser drops a replay chunk after its own single retry.
 * - Everything else answers 503 with Retry-After (see `errorResponse`), so a dashboard or an
 *   agent waits instead of adding more queries to a database that is already over its budget.
 */

/** True for D1's "overloaded" refusal. */
export function isD1Overloaded(err: unknown): boolean {
  return err instanceof Error && /D1 DB is overloaded/i.test(err.message);
}

/** Seconds a client should wait: D1 measures load over a 10 second window. */
export const OVERLOAD_RETRY_AFTER_SECONDS = 10;

/** Waits between attempts. Together they span most of D1's 10 second window. */
const BACKOFF_MS = [500, 1500, 3000, 5000];

/** Run `attempt`, trying again with backoff while D1 is overloaded. Other errors pass through. */
export async function retryOverloaded<T>(
  attempt: () => Promise<T>,
  backoffMs: readonly number[] = BACKOFF_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<T> {
  for (const wait of backoffMs) {
    try {
      return await attempt();
    } catch (err) {
      if (!isD1Overloaded(err)) throw err;
      await sleep(wait);
    }
  }
  return attempt();
}
