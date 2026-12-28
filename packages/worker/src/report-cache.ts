/**
 * Web reports, cached for a few seconds.
 *
 * A web report is the most expensive read Dataflare makes: several queries over every pageview
 * in the range. Someone refreshing the dashboard, or an agent asking twice, would otherwise run
 * it again each time, and on D1 a handful of repeats in ten seconds can exceed the database's
 * budget and make it refuse ingest too. Results are kept in the Workers Cache API, which
 * is per data centre and does nothing where it isn't available (workers.dev, tests).
 */

import { sha256Hex } from '@dataflare/core/hash';

/** How long a web report is reused. Short enough that it still reads as live. */
export const REPORT_CACHE_SECONDS = 30;

/** The part of the Cache API this uses. */
export interface ReportCache {
  match(url: string): Promise<Response | undefined>;
  put(url: string, response: Response): Promise<void>;
}

function workerCache(): ReportCache | null {
  const caches = (globalThis as { caches?: { default?: ReportCache } }).caches;
  return caches?.default ?? null;
}

/** `compute()`, or its result from the last REPORT_CACHE_SECONDS for the same `key`. */
export async function cachedReport<T>(
  key: string,
  compute: () => Promise<T>,
  cache: ReportCache | null = workerCache(),
): Promise<T> {
  if (!cache) return compute();
  const url = `https://dataflare.internal/report/${await sha256Hex(key)}`;
  const hit = await cache.match(url).catch(() => undefined);
  if (hit) return (await hit.json()) as T;
  const value = await compute();
  const response = new Response(JSON.stringify(value), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `max-age=${REPORT_CACHE_SECONDS}`,
    },
  });
  await cache.put(url, response).catch(() => {});
  return value;
}
