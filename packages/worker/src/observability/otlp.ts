/**
 * OTLP/HTTP trace ingest (JSON encoding), the fallback trace source.
 *
 * Point any OpenTelemetry exporter at `<worker>/otlp` with the server key:
 *   OTEL_EXPORTER_OTLP_ENDPOINT=https://observe.example/otlp
 *   OTEL_EXPORTER_OTLP_PROTOCOL=http/json
 *   OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <server key>,X-Dataflare-Project=<project>"
 * The project comes from the X-Dataflare-Project header, the `dataflare.project` resource
 * attribute, or a `service.name` that is a project id, in that order.
 */

import {
  placeSpans,
  quantile,
  type Span,
  type SpanStatus,
  type TraceResult,
  type TraceSummary,
  traceExtent,
} from '@dataflare/core/observability';
import type { D1Database, Env } from '../env.ts';
import { HttpError } from '../http.ts';
import { getProject } from '../projects.ts';

/** Spans one request may carry. */
const MAX_SPANS_PER_REQUEST = 2000;
/** Default days spans are kept (`GLASS_SPAN_RETENTION_DAYS`). */
const SPAN_RETENTION_DAYS = 14;
const MAX_ATTRIBUTES_BYTES = 4096;

type AnyValue = {
  stringValue?: string;
  intValue?: string | number;
  doubleValue?: number;
  boolValue?: boolean;
};
type KeyValue = { key: string; value?: AnyValue };

interface OtlpSpan {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  startTimeUnixNano?: string | number;
  endTimeUnixNano?: string | number;
  status?: { code?: number | string };
  attributes?: KeyValue[];
}

interface OtlpRequest {
  resourceSpans?: {
    resource?: { attributes?: KeyValue[] };
    scopeSpans?: { spans?: OtlpSpan[] }[];
  }[];
}

export interface StoredSpan extends Span {
  traceId: string;
}

function value(v: AnyValue | undefined): string | number | boolean | undefined {
  if (!v) return undefined;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.intValue !== undefined) return Number(v.intValue);
  return undefined;
}

function attributes(list: KeyValue[] | undefined): Span['attributes'] {
  const out: Span['attributes'] = {};
  for (const kv of list ?? []) {
    const v = value(kv.value);
    if (v !== undefined) out[kv.key] = typeof v === 'string' ? v.slice(0, 500) : v;
  }
  return out;
}

const nanosToMs = (n: string | number | undefined) => Number(BigInt(n ?? 0) / 1_000_000n);

/** OTLP status codes: 1 OK, 2 ERROR, anything else unset. */
function status(code: number | string | undefined): SpanStatus {
  if (code === 2 || code === 'STATUS_CODE_ERROR') return 'error';
  if (code === 1 || code === 'STATUS_CODE_OK') return 'ok';
  return 'unset';
}

const hexId = (id: string | undefined, length: number) =>
  typeof id === 'string' && new RegExp(`^[0-9a-f]{${length}}$`, 'i').test(id)
    ? id.toLowerCase()
    : null;

/** One OTLP span, or null without a valid trace and span id. */
function toStoredSpan(s: OtlpSpan, service: string): StoredSpan | null {
  const traceId = hexId(s.traceId, 32);
  const spanId = hexId(s.spanId, 16);
  if (!traceId || !spanId) return null;
  const start = nanosToMs(s.startTimeUnixNano);
  return {
    traceId,
    spanId,
    parentId: hexId(s.parentSpanId, 16),
    name: String(s.name ?? 'span').slice(0, 200),
    service,
    start,
    durationMs: Math.max(0, nanosToMs(s.endTimeUnixNano) - start),
    status: status(s.status?.code),
    attributes: attributes(s.attributes),
  };
}

/** The spans of an OTLP JSON export, each with its resource's `service.name`, and project hints. */
export function parseOtlp(body: unknown): { spans: StoredSpan[]; projects: string[] } {
  const spans: StoredSpan[] = [];
  const projects: string[] = [];
  for (const rs of ((body ?? {}) as OtlpRequest).resourceSpans ?? []) {
    const resource = attributes(rs.resource?.attributes);
    const service = String(resource['service.name'] ?? '');
    const hint = resource['dataflare.project'] ?? resource['service.name'];
    if (typeof hint === 'string' && hint) projects.push(hint);
    const raw = (rs.scopeSpans ?? []).flatMap((scope) => scope.spans ?? []);
    for (const span of raw.map((s) => toStoredSpan(s, service))) if (span) spans.push(span);
  }
  return { spans, projects };
}

async function resolveProject(db: D1Database, header: string | null, hints: string[]) {
  for (const id of [header, ...hints]) {
    if (id && (await getProject(db, id))) return id;
  }
  throw new HttpError(
    404,
    header ? `Unknown project "${header}"` : 'No project for these spans',
    'Send X-Dataflare-Project: <project>, or set the dataflare.project resource attribute.',
  );
}

/** Handle POST /otlp/v1/traces: store the spans, answer with an empty OTLP response. */
export async function handleOtlpTraces(request: Request, env: Env): Promise<number> {
  const type = request.headers.get('Content-Type') ?? '';
  if (!type.includes('json'))
    throw new HttpError(
      415,
      'Only OTLP/HTTP with JSON encoding is supported',
      'Set OTEL_EXPORTER_OTLP_PROTOCOL=http/json on the exporter.',
    );
  const body = await request.json().catch(() => {
    throw new HttpError(400, 'The body is not JSON');
  });
  const { spans, projects } = parseOtlp(body);
  if (spans.length > MAX_SPANS_PER_REQUEST)
    throw new HttpError(
      413,
      `At most ${MAX_SPANS_PER_REQUEST} spans per request`,
      'Lower the exporter batch size (OTEL_BSP_MAX_EXPORT_BATCH_SIZE).',
    );
  if (spans.length === 0) return 0;
  const project = await resolveProject(
    env.DB,
    request.headers.get('X-Dataflare-Project'),
    projects,
  );
  await storeSpans(env.DB, project, spans);
  return spans.length;
}

async function storeSpans(db: D1Database, project: string, spans: StoredSpan[]) {
  const insert = db.prepare(
    `INSERT OR REPLACE INTO spans
       (project, trace_id, span_id, parent_id, service, name, start_ms, duration_ms, status, attributes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const statements = spans.map((s) => {
    let attrs = JSON.stringify(s.attributes);
    if (attrs.length > MAX_ATTRIBUTES_BYTES) attrs = '{}';
    return insert.bind(
      project,
      s.traceId,
      s.spanId,
      s.parentId ?? '',
      s.service,
      s.name,
      s.start,
      s.durationMs,
      s.status,
      attrs,
    );
  });
  for (let i = 0; i < statements.length; i += 100) await db.batch(statements.slice(i, i + 100));
}

interface SpanRow {
  trace_id: string;
  span_id: string;
  parent_id: string;
  service: string;
  name: string;
  start_ms: number;
  duration_ms: number;
  status: string;
  attributes: string;
}

const toSpan = (r: SpanRow): Span => ({
  spanId: r.span_id,
  parentId: r.parent_id || null,
  name: r.name,
  service: r.service,
  start: r.start_ms,
  durationMs: r.duration_ms,
  status: r.status === 'ok' || r.status === 'error' ? r.status : 'unset',
  attributes: JSON.parse(r.attributes) as Span['attributes'],
});

export interface OtlpHealth {
  service: string;
  requests: number;
  errors: number;
  median: number | null;
  p99: number | null;
  traces: TraceSummary[];
}

/**
 * Root spans in the range as requests: errors, latency and the latest traces.
 * Null when the project has no spans in the range.
 */
export async function otlpHealth(
  db: D1Database,
  project: string,
  from: number,
  to: number,
): Promise<OtlpHealth | null> {
  const roots = (
    await db
      .prepare(
        `SELECT trace_id, name, service, start_ms, duration_ms, status FROM spans
         WHERE project = ? AND parent_id = '' AND start_ms >= ? AND start_ms < ?
         ORDER BY start_ms DESC LIMIT 10000`,
      )
      .bind(project, from, to)
      .all<SpanRow>()
  ).results;
  if (roots.length === 0) return null;
  const latest = roots.slice(0, 20);
  const counts = (
    await db
      .prepare(
        `SELECT trace_id, COUNT(*) AS spans, SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors
         FROM spans WHERE project = ? AND trace_id IN (${latest.map(() => '?').join(',')})
         GROUP BY trace_id`,
      )
      .bind(project, ...latest.map((r) => r.trace_id))
      .all<{ trace_id: string; spans: number; errors: number }>()
  ).results;
  const byTrace = new Map(counts.map((c) => [c.trace_id, c]));
  const durations = roots.map((r) => r.duration_ms);
  return {
    service: roots[0]!.service,
    requests: roots.length,
    errors: roots.filter((r) => r.status === 'error').length,
    median: quantile(durations, 0.5),
    p99: quantile(durations, 0.99),
    traces: latest.map((r) => ({
      traceId: r.trace_id,
      name: r.name,
      start: r.start_ms,
      durationMs: r.duration_ms,
      spans: Number(byTrace.get(r.trace_id)?.spans ?? 1),
      errors: Number(byTrace.get(r.trace_id)?.errors ?? 0),
    })),
  };
}

/** One stored trace, or null when it isn't there. */
export async function otlpTrace(
  db: D1Database,
  project: string,
  traceId: string,
): Promise<TraceResult | null> {
  const rows = (
    await db
      .prepare('SELECT * FROM spans WHERE project = ? AND trace_id = ? LIMIT 2000')
      .bind(project, traceId)
      .all<SpanRow>()
  ).results;
  if (rows.length === 0) return null;
  const spans = rows.map(toSpan);
  return {
    kind: 'trace',
    project,
    source: 'otlp',
    traceId,
    ...traceExtent(spans),
    spans: placeSpans(spans),
  };
}

/** Delete spans past retention, a slice per run. */
export async function expireSpans(env: Env, now: number): Promise<number> {
  const days = Number(env.GLASS_SPAN_RETENTION_DAYS) || SPAN_RETENTION_DAYS;
  const result = await env.DB.prepare(
    'DELETE FROM spans WHERE rowid IN (SELECT rowid FROM spans WHERE start_ms < ? LIMIT 5000)',
  )
    .bind(now - days * 86_400_000)
    .run();
  return Number(result.meta.changes ?? 0);
}
