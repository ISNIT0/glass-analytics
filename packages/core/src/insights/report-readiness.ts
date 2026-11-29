import { SYSTEM_EVENTS } from '../events.ts';
import { num } from '../sql/source.ts';
import { DAY_MS, iso, resolveRange, type TimeRange, WEEK_MS } from '../time.ts';
import { fmt, type QueryContext, type ResultBase } from './types.ts';

type Status =
  | 'pageviews_in_range'
  | 'pageviews_outside_range'
  | 'events_without_pageviews'
  | 'no_events';

export interface ReportReadiness extends ResultBase {
  status: Status;
  /** Unfiltered pageviews in the requested period. */
  pageviews: number;
  /** In addition to the requested period, search the most recent 30 days. */
  recentRange: ResultBase['range'];
  lastEventAt: string | null;
  lastPageviewAt: string | null;
  /** A range containing a pageview or, for an event-only project, a recorded event. */
  suggestedRange: ResultBase['range'] | null;
}

const dates = (range: TimeRange) => ({ from: iso(range.from), to: iso(range.to) });

function statusFor(
  pageviews: number,
  lastPageview: number | null,
  lastEvent: number | null,
): Status {
  if (pageviews) return 'pageviews_in_range';
  if (lastPageview !== null) return 'pageviews_outside_range';
  return lastEvent === null ? 'no_events' : 'events_without_pageviews';
}

export async function runReportReadiness(
  spec: { from?: string | number; to?: string | number },
  ctx: QueryContext,
): Promise<ReportReadiness> {
  const now = ctx.now ?? Date.now();
  const range = resolveRange(spec.from, spec.to, now);
  const recent = { from: now - 30 * DAY_MS, to: now };
  const d = ctx.dialect;
  const inside = (r: TimeRange) =>
    `ts_ms >= ${d.num(Math.ceil(r.from))} AND ts_ms < ${d.num(Math.ceil(r.to))}`;
  const pv = d.str(SYSTEM_EVENTS.pageview);
  const sql = `SELECT SUM(CASE WHEN event = ${pv} AND ${inside(range)} THEN 1 ELSE 0 END) AS pageviews,
    MAX(CASE WHEN event = ${pv} THEN ts_ms END) AS last_pageview, MAX(ts_ms) AS last_event
    FROM ${d.table('events')}
    WHERE project = ${d.str(ctx.project)} AND ((${inside(range)}) OR (${inside(recent)}))`;
  const [row] = await ctx.execute(sql);
  const pageviews = num(row?.pageviews);
  const lastPageview = row?.last_pageview == null ? null : num(row.last_pageview);
  const lastEvent = row?.last_event == null ? null : num(row.last_event);
  const status = statusFor(pageviews, lastPageview, lastEvent);
  const suggestedAt = pageviews ? null : (lastPageview ?? lastEvent);
  const summary = {
    pageviews_in_range: `${fmt(pageviews)} unfiltered pageviews in the selected dates.`,
    pageviews_outside_range:
      'Pageviews were observed on other dates. Open the suggested range to see them.',
    events_without_pageviews:
      'The dates checked include events and zero pageviews. Check that the client records a page or screen view.',
    no_events:
      'No events were found in the selected dates or the last 30 days. Check the project installation and send a test visit.',
  };
  return {
    kind: 'report_readiness',
    status,
    range: dates(range),
    recentRange: dates(recent),
    pageviews,
    lastEventAt: lastEvent === null ? null : iso(lastEvent),
    lastPageviewAt: lastPageview === null ? null : iso(lastPageview),
    suggestedRange:
      suggestedAt === null ? null : dates({ from: suggestedAt - WEEK_MS, to: suggestedAt + 1 }),
    sql: [sql],
    summary: summary[status],
  };
}
