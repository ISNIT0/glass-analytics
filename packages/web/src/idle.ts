/**
 * When a recording stops and starts again. A tab nobody touches can stay open for days while
 * the page keeps changing by itself (a looping video, a ticking clock), and uploading that
 * makes recordings nobody can watch. So:
 *
 * - after `IDLE_MS` with nothing from the person, events are dropped (the SDK's own session
 *   ends after the same 30 minutes);
 * - the next thing the person does starts a new page with its own snapshot;
 * - so does anything they do once a page has been recorded for `MAX_PAGE_MS`, because the
 *   Worker files a cookieless page under a session worked out from when it started, which
 *   it can only do for a day.
 */

/** rrweb incremental sources that come from a person: mouse, clicks, scroll, input, touch, drag. */
const PERSON = new Set([1, 2, 3, 5, 6, 12]);
export const IDLE_MS = 30 * 60_000;
export const MAX_PAGE_MS = 12 * 60 * 60_000;

/** keep: record it. drop: paused, leave it out. restart: leave it out and start a new page. */
export type Verdict = 'keep' | 'drop' | 'restart';

export interface WatchedEvent {
  type: number;
  timestamp: number;
  data?: { source?: number };
}

export function idleWatch(start: number, idleMs = IDLE_MS, maxPageMs = MAX_PAGE_MS) {
  let lastInput = start;
  let pageStart = start;
  let paused = false;
  return {
    see(event: WatchedEvent): Verdict {
      const t = event.timestamp;
      if (event.type === 3 && PERSON.has(event.data?.source ?? -1)) {
        const restart = paused || t - pageStart > maxPageMs;
        lastInput = t;
        if (!restart) return 'keep';
        paused = false;
        pageStart = t;
        return 'restart';
      }
      if (!paused && t - lastInput > idleMs) paused = true;
      return paused ? 'drop' : 'keep';
    },
  };
}
