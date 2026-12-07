/**
 * Worker alerts: watch a site's Worker (Cloudflare Workers Observability) or OTLP service (e.g.
 * Effect) for an error rate, latency or traffic level over a sliding window. Checked every five
 * minutes; channels hear when an alert starts firing and when it resolves, and Alertmanager is
 * re-posted on every check in between so it doesn't time the alert out.
 */

import type { Notice } from '@dataflare/core/destinations/notices';
import type { D1Database } from './env.ts';
import { HttpError } from './http.ts';
import type { Channels } from './reports.ts';

export const WORKER_METRICS = ['error_rate', 'p99_ms', 'median_ms', 'requests', 'errors'] as const;
export type WorkerMetric = (typeof WORKER_METRICS)[number];
export type Severity = 'critical' | 'error' | 'warning' | 'info';

export interface WorkerAlertSpec {
  metric: WorkerMetric;
  op: 'above' | 'below';
  threshold: number;
  /** Minutes of data each check reads, ending now. */
  windowMinutes: number;
  /** auto: the Worker when there is one, else OTLP. */
  source: 'auto' | 'cloudflare' | 'otlp';
  /** An OTLP endpoint (root span name) to watch instead of the whole service. */
  endpoint?: string;
  /** Rates and latencies need this many requests in the window to count. */
  minRequests: number;
  severity: Severity;
}

export type WorkerAlertState = 'ok' | 'firing' | 'errored';

export interface WorkerAlert {
  id: string;
  name: string;
  spec: WorkerAlertSpec;
  channels: Channels;
  enabled: boolean;
  state: WorkerAlertState;
  lastValue: number | null;
  lastRequests: number | null;
  lastCheckedAt: number | null;
  nextCheckAt: number;
  startedAt: number | null;
  error: string | null;
}

/** What a check measured. */
export interface Reading {
  value: number | null;
  requests: number;
  /** The Worker script or OTLP service read. */
  service: string | null;
  source: 'cloudflare' | 'otlp' | null;
}

export const CHECK_INTERVAL_MS = 5 * 60_000;
/** Alertmanager holds a firing alert this long without a re-post. */
const HOLD_MS = 3 * CHECK_INTERVAL_MS;
const HISTORY_DAYS = 7;
export const MAX_WORKER_ALERTS = 50;

interface Row {
  id: string;
  name: string;
  spec: string;
  channels: string;
  enabled: number;
  state: string;
  last_value: number | null;
  last_requests: number | null;
  last_checked_at: number | null;
  next_check_at: number;
  started_at: number | null;
  error: string | null;
}

const toAlert = (r: Row): WorkerAlert => ({
  id: r.id,
  name: r.name,
  spec: JSON.parse(r.spec) as WorkerAlertSpec,
  channels: JSON.parse(r.channels) as Channels,
  enabled: r.enabled === 1,
  state: r.state as WorkerAlertState,
  lastValue: r.last_value,
  lastRequests: r.last_requests,
  lastCheckedAt: r.last_checked_at,
  nextCheckAt: r.next_check_at,
  startedAt: r.started_at,
  error: r.error,
});

export async function listWorkerAlerts(db: D1Database, project: string): Promise<WorkerAlert[]> {
  const { results } = await db
    .prepare('SELECT * FROM worker_alerts WHERE project = ? ORDER BY name')
    .bind(project)
    .all<Row>();
  return results.map(toAlert);
}

export async function getWorkerAlert(db: D1Database, project: string, id: string) {
  const row = await db
    .prepare('SELECT * FROM worker_alerts WHERE project = ? AND id = ?')
    .bind(project, id)
    .first<Row>();
  if (!row)
    throw new HttpError(404, `No Worker alert ${id}`, 'List them with GET /api/worker-alerts.');
  return toAlert(row);
}

/** Up to `limit` enabled alerts, across projects, due for a check. */
export async function dueWorkerAlerts(db: D1Database, now: number, limit: number) {
  const { results } = await db
    .prepare(
      'SELECT * FROM worker_alerts WHERE enabled = 1 AND next_check_at <= ? ORDER BY next_check_at LIMIT ?',
    )
    .bind(now, limit)
    .all<Row & { project: string }>();
  return results.map((r) => ({ project: r.project, alert: toAlert(r) }));
}

export async function saveWorkerAlert(
  db: D1Database,
  project: string,
  input: { id: string; name: string; spec: WorkerAlertSpec; channels: Channels; enabled: boolean },
  existing: WorkerAlert | null,
  now: number,
): Promise<void> {
  if (!existing) {
    const count = await db
      .prepare('SELECT COUNT(*) AS n FROM worker_alerts WHERE project = ?')
      .bind(project)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_WORKER_ALERTS)
      throw new HttpError(
        400,
        `A project has at most ${MAX_WORKER_ALERTS} Worker alerts.`,
        'Delete one first.',
      );
  }
  // A changed alert starts over: checked at the next tick, from a clean state.
  await db
    .prepare(
      `INSERT INTO worker_alerts (project, id, name, spec, channels, enabled, state, next_check_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'ok', ?, ?, ?)
       ON CONFLICT (project, id) DO UPDATE SET name = excluded.name, spec = excluded.spec,
         channels = excluded.channels, enabled = excluded.enabled, state = 'ok', started_at = NULL,
         error = NULL, next_check_at = excluded.next_check_at, updated_at = excluded.updated_at`,
    )
    .bind(
      project,
      input.id,
      input.name,
      JSON.stringify(input.spec),
      JSON.stringify(input.channels),
      input.enabled ? 1 : 0,
      now,
      now,
      now,
    )
    .run();
}

export async function deleteWorkerAlert(db: D1Database, project: string, id: string) {
  await getWorkerAlert(db, project, id);
  await db.batch([
    db.prepare('DELETE FROM worker_alerts WHERE project = ? AND id = ?').bind(project, id),
    db.prepare('DELETE FROM worker_alert_checks WHERE project = ? AND alert = ?').bind(project, id),
  ]);
}

export async function workerAlertHistory(
  db: D1Database,
  project: string,
  id: string,
  since: number,
) {
  const { results } = await db
    .prepare(
      'SELECT at, value, requests, fired, error FROM worker_alert_checks WHERE project = ? AND alert = ? AND at >= ? ORDER BY at',
    )
    .bind(project, id, since)
    .all<{
      at: number;
      value: number | null;
      requests: number | null;
      fired: number;
      error: string | null;
    }>();
  return results.map((r) => ({ ...r, fired: r.fired === 1 }));
}

/** Whether a reading crosses the alert's line. Rates and latencies need enough requests. */
export function breached(spec: WorkerAlertSpec, reading: Reading): boolean {
  if (reading.value === null) return false;
  const counts = spec.metric === 'requests' || spec.metric === 'errors';
  if (!counts && reading.requests < spec.minRequests) return false;
  return spec.op === 'above' ? reading.value > spec.threshold : reading.value < spec.threshold;
}

/** The state after a check, and whether to tell everyone (a change) or refresh Alertmanager. */
export function workerTransition(before: WorkerAlertState, firing: boolean) {
  if (firing)
    return {
      state: 'firing' as const,
      tell: before === 'firing' ? ('refresh' as const) : ('firing' as const),
    };
  return { state: 'ok' as const, tell: before === 'firing' ? ('resolved' as const) : null };
}

const METRIC_LABELS: Record<WorkerMetric, string> = {
  error_rate: 'error rate',
  p99_ms: 'p99 latency',
  median_ms: 'median latency',
  requests: 'requests',
  errors: 'failed requests',
};

export function formatMetric(metric: WorkerMetric, value: number | null): string {
  if (value === null) return 'n/a';
  if (metric === 'error_rate') return `${Math.round(value * 1000) / 10}%`;
  if (metric === 'p99_ms' || metric === 'median_ms')
    return value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`;
  return Math.round(value).toLocaleString('en-US');
}

/** "error rate above 2% over 15 min" */
export function describeWorkerAlert(spec: WorkerAlertSpec): string {
  const what = spec.endpoint
    ? `${spec.endpoint} ${METRIC_LABELS[spec.metric]}`
    : METRIC_LABELS[spec.metric];
  return `${what} ${spec.op} ${formatMetric(spec.metric, spec.threshold)} over ${spec.windowMinutes} min`;
}

export function workerAlertNotice(
  project: string,
  a: Pick<WorkerAlert, 'id' | 'name' | 'spec' | 'startedAt'>,
  reading: Reading,
  firing: boolean,
  now: number,
  link: string,
): Notice {
  const { spec } = a;
  const value = formatMetric(spec.metric, reading.value);
  const subject = reading.service ? `${project} (${reading.service})` : project;
  const summary = firing
    ? `${subject} ${METRIC_LABELS[spec.metric]} is ${value}: ${describeWorkerAlert(spec)}.`
    : `${subject} ${METRIC_LABELS[spec.metric]} is back to ${value}.`;
  return {
    kind: 'alert',
    title: firing ? `🔔 ${a.name}` : `✅ Resolved: ${a.name}`,
    intro: summary,
    items: [
      {
        title: spec.endpoint ?? reading.service ?? project,
        value,
        note: `${reading.requests.toLocaleString('en-US')} requests in the last ${spec.windowMinutes} min (${reading.source ?? 'no data'})`,
        link,
      },
    ],
    link,
    linkLabel: 'Open the Worker',
    alert: {
      key: `${project}:worker:${a.id}`,
      name: a.name,
      project,
      status: firing ? 'firing' : 'resolved',
      severity: spec.severity,
      summary,
      description: `${describeWorkerAlert(spec)}. ${reading.requests} requests in the window.`,
      startsAt: new Date(a.startedAt ?? now).toISOString(),
      endsAt: new Date(now + HOLD_MS).toISOString(),
      labels: {
        metric: spec.metric,
        source: reading.source ?? 'none',
        ...(reading.service && { service: reading.service }),
        ...(spec.endpoint && { endpoint: spec.endpoint }),
      },
      link,
    },
  };
}

/** Store a check and the alert's new state; history is kept for a week. */
export async function recordWorkerCheck(
  db: D1Database,
  project: string,
  a: WorkerAlert,
  outcome: {
    state: WorkerAlertState;
    reading: Reading | null;
    fired: boolean;
    error: string | null;
  },
  now: number,
): Promise<void> {
  const startedAt = outcome.state === 'firing' ? (a.state === 'firing' ? a.startedAt : now) : null;
  await db.batch([
    db
      .prepare(
        'INSERT INTO worker_alert_checks (project, alert, at, value, requests, fired, error) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(
        project,
        a.id,
        now,
        outcome.reading?.value ?? null,
        outcome.reading?.requests ?? null,
        outcome.fired ? 1 : 0,
        outcome.error,
      ),
    db
      .prepare('DELETE FROM worker_alert_checks WHERE project = ? AND alert = ? AND at < ?')
      .bind(project, a.id, now - HISTORY_DAYS * 86_400_000),
    db
      .prepare(
        `UPDATE worker_alerts SET state = ?, last_value = ?, last_requests = ?, last_checked_at = ?,
           next_check_at = ?, started_at = ?, error = ? WHERE project = ? AND id = ?`,
      )
      .bind(
        outcome.state,
        outcome.reading?.value ?? null,
        outcome.reading?.requests ?? null,
        now,
        // A little early, so the five-minute cron never skips a tick.
        now + CHECK_INTERVAL_MS - 30_000,
        startedAt,
        outcome.error,
        project,
        a.id,
      ),
  ]);
}
