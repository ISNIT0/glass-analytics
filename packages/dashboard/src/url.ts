/**
 * Hash-route helpers with no DOM, so Node tests can load them. state.ts applies them to
 * `location.hash`.
 */

/** A parameter change: a value sets it; null, undefined or '' removes it. */
export type ParamChanges = Record<string, string | undefined | null>;

/**
 * A copy of params with the changes applied. Every other parameter stays, repeated ones (`f`
 * filters) included: a page keeps its segment, filters and settings when one control changes.
 */
export function withChanges(params: URLSearchParams, changes: ParamChanges): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const [k, v] of Object.entries(changes)) {
    if (v === undefined || v === null || v === '') next.delete(k);
    else next.set(k, v);
  }
  return next;
}

/** params without one value of a repeated parameter, keeping its other values in order. */
export function withoutValue(params: URLSearchParams, key: string, value: string): URLSearchParams {
  const next = new URLSearchParams(params);
  const rest = next.getAll(key).filter((x) => x !== value);
  next.delete(key);
  for (const x of rest) next.append(key, x);
  return next;
}

/** The hash for a page and its parameters, e.g. `#/reports/segment?p=path&v=%2F`. */
export function hashFor(page: string, params: URLSearchParams): string {
  const q = params.toString();
  return `#/${page}${q ? `?${q}` : ''}`;
}
