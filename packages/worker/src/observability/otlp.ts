/**
 * OTLP/HTTP trace ingest (JSON encoding): Effect and other OpenTelemetry services, sent directly
 * or forwarded by a collector.
 *
 * Point an exporter (or a collector's otlphttp exporter) at `<worker>/otlp` with the server key:
 *   OTEL_EXPORTER_OTLP_ENDPOINT=https://observe.example/otlp
 *   OTEL_EXPORTER_OTLP_PROTOCOL=http/json
 *   OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <server key>"
 *
 * Each resource's spans go to a project: the X-Dataflare-Project header, else the resource's
 * `dataflare.project`, else a project listing the `service.name` in its `services` setting, else
 * the project whose id is the service name (without a -web, -api, -app, -worker, -onebox,
 * -server or -console suffix). Previews (-beta, -staging, -preview, -pr-N) and unknown services
 * are dropped and counted in the response.
 *
 * Every request (server or root span) counts in `span_metrics`. Whole traces are stored in
 * `spans` when they failed, were slow (GLASS_SPAN_SLOW_MS, default 1000) or fall in the sample
 * (GLASS_SPAN_SAMPLE_RATE, default 1: all).
 */

import {
  type AppTelemetry,
  type EndpointStats,
  HISTOGRAM_SIZE,
  histogramBucket,
  histogramQuantile,
  placeSpans,
  type Span,
  type TraceResult,
  type TraceSummary,
  traceExtent,
} from '@dataflare/core/observability';
import type { D1Database, D1PreparedStatement, Env } from '../env.ts';
import { HttpError } from '../http.ts';
import { getProject, listProjects } from '../projects.ts';
import { type OtlpResource, parseOtlp, type StoredSpan } from './otlp-parse.ts';

/** Spans one request may carry. */
const MAX_SPANS_PER_REQUEST = 5000;
/** Default days spans and span metrics are kept (`GLASS_SPAN_RETENTION_DAYS`). */
const SPAN_RETENTION_DAYS = 14;
const MAX_ATTRIBUTES_BYTES = 8192;
const BUCKET_MS = 5 * 60_000;
const PREVIEW = /-(beta|staging|preview|pr-\d+)$/;
const SUFFIX = /-(web|api|app|worker|onebox|server|console)$/;
const HISTOGRAM_COLUMNS = Array.from({ length: HISTOGRAM_SIZE }, (_, i) => `h${i}`);

/** Map a service.name to its project, or null to drop it. */
type ServiceResolver = (resource: OtlpResource) => string | null;

async function serviceResolver(db: D1Database): Promise<ServiceResolver> {
  const projects = await listProjects(db);
  const ids = new Set(projects.map((p) => p.id));
  const explicit = new Map<string, string>();
  for (const p of projects) for (const s of p.settings.services ?? []) explicit.set(s, p.id);
  return ({ service, project }) => {
    if (project && ids.has(project)) return project;
    const named = explicit.get(service);
    if (named) return named;
    if (PREVIEW.test(service)) return null;
    if (ids.has(service)) return service;
    const base = service.replace(SUFFIX, '');
    return ids.has(base) ? base : null;
  };
}

/** Root span names with ids in them ("GET /orders/123") folded to one endpoint. */
export function endpointName(name: string): string {
  return name
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\b[0-9a-f]{12,}\b/gi, ':id')
    .replace(/\b\d{2,}\b/g, ':id')
    .slice(0, 120);
}

interface Metric {
  project: string;
  service: string;
  name: string;
  bucket: number;
  count: number;
  errors: number;
  sumMs: number;
  histogram: number[];
}

function addRequest(metrics: Map<string, Metric>, project: string, span: StoredSpan) {
  const name = endpointName(span.name);
  const bucket = Math.floor(span.start / BUCKET_MS) * BUCKET_MS;
  const key = `${project}\u0000${span.service}\u0000${name}\u0000${bucket}`;
  let m = metrics.get(key);
  if (!m) {
    m = {
      project,
      service: span.service,
      name,
      bucket,
      count: 0,
      errors: 0,
      sumMs: 0,
      histogram: new Array<number>(HISTOGRAM_SIZE).fill(0),
    };
    metrics.set(key, m);
  }
  m.count++;
  if (span.status === 'error') m.errors++;
  m.sumMs += span.durationMs;
  m.histogram[histogramBucket(span.durationMs)]!++;
}

function upsertMetric(db: D1Database, m: Metric): D1PreparedStatement {
  const columns = [
    'project',
    'service',
    'name',
    'bucket',
    'count',
    'errors',
    'sum_ms',
    ...HISTOGRAM_COLUMNS,
  ];
  const adds = ['count', 'errors', 'sum_ms', ...HISTOGRAM_COLUMNS].map(
    (c) => `${c} = ${c} + excluded.${c}`,
  );
  return db
    .prepare(
      `INSERT INTO span_metrics (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
       ON CONFLICT (project, service, name, bucket) DO UPDATE SET ${adds.join(', ')}`,
    )
    .bind(m.project, m.service, m.name, m.bucket, m.count, m.errors, m.sumMs, ...m.histogram);
}

/** Whether a trace id falls in a sample of `rate` (0–1), the same way in every batch. */
export function sampled(traceId: string, rate: number): boolean {
  if (rate >= 1) return true;
  return Number.parseInt(traceId.slice(0, 8), 16) / 0xffffffff < rate;
}

/** Traces worth keeping whole: any span failed, a request was slow, or the id is sampled. */
function keptTraces(spans: StoredSpan[], env: Env): Set<string> {
  const rate = env.GLASS_SPAN_SAMPLE_RATE === undefined ? 1 : Number(env.GLASS_SPAN_SAMPLE_RATE);
  const slow = Number(env.GLASS_SPAN_SLOW_MS) || 1000;
  const kept = new Set<string>();
  for (const s of spans) {
    if (s.status === 'error' || (s.request && s.durationMs >= slow) || sampled(s.traceId, rate))
      kept.add(s.traceId);
  }
  return kept;
}

function insertSpan(db: D1Database, project: string, s: StoredSpan): D1PreparedStatement {
  let attrs = JSON.stringify(s.attributes);
  if (attrs.length > MAX_ATTRIBUTES_BYTES) {
    const { 'exception.stacktrace': _stack, ...rest } = s.attributes;
    attrs = JSON.stringify(rest);
    if (attrs.length > MAX_ATTRIBUTES_BYTES) attrs = '{}';
  }
  return db
    .prepare(
      `INSERT OR REPLACE INTO spans
         (project, trace_id, span_id, parent_id, service, name, start_ms, duration_ms, status, attributes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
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
}

async function runBatches(db: D1Database, statements: D1PreparedStatement[]) {
  for (let i = 0; i < statements.length; i += 100) await db.batch(statements.slice(i, i + 100));
}

async function headerProject(db: D1Database, header: string | null): Promise<string | null> {
  if (!header) return null;
  if (await getProject(db, header)) return header;
  throw new HttpError(
    404,
    `Unknown project "${header}"`,
    'Create it first, or leave X-Dataflare-Project out to route spans by service.name.',
  );
}

/** The request's JSON, gunzipped when the exporter compressed it (the OTLP default). */
async function readBody(request: Request): Promise<unknown> {
  const encoding = (request.headers.get('Content-Encoding') ?? 'identity').toLowerCase();
  if (encoding !== 'identity' && encoding !== 'gzip')
    throw new HttpError(
      415,
      `Content-Encoding ${encoding} is not supported`,
      'Send gzip or no compression.',
    );
  const stream =
    encoding === 'gzip' && request.body
      ? request.body.pipeThrough(new DecompressionStream('gzip'))
      : request.body;
  const text = await new Response(stream).text().catch(() => {
    throw new HttpError(400, 'The body could not be decompressed');
  });
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'The body is not JSON');
  }
}

export interface OtlpIngest {
  accepted: number;
  rejected: number;
  stored: number;
}

/** Handle POST /otlp/v1/traces: count requests, store kept traces, report dropped spans. */
export async function handleOtlpTraces(request: Request, env: Env): Promise<OtlpIngest> {
  const type = request.headers.get('Content-Type') ?? '';
  if (!type.includes('json'))
    throw new HttpError(
      415,
      'Only OTLP/HTTP with JSON encoding is supported',
      'Set OTEL_EXPORTER_OTLP_PROTOCOL=http/json, or encoding: json on a collector otlphttp exporter.',
    );
  const body = await readBody(request);
  const resources = parseOtlp(body);
  const total = resources.reduce((n, r) => n + r.spans.length, 0);
  if (total > MAX_SPANS_PER_REQUEST)
    throw new HttpError(
      413,
      `At most ${MAX_SPANS_PER_REQUEST} spans per request`,
      'Lower the exporter batch size (OTEL_BSP_MAX_EXPORT_BATCH_SIZE, or send_batch_max_size on a collector).',
    );
  if (total === 0) return { accepted: 0, rejected: 0, stored: 0 };
  const forced = await headerProject(env.DB, request.headers.get('X-Dataflare-Project'));
  const resolve = forced ? () => forced : await serviceResolver(env.DB);
  return ingest(env, resources, resolve);
}

async function ingest(env: Env, resources: OtlpResource[], resolve: ServiceResolver) {
  const metrics = new Map<string, Metric>();
  const statements: D1PreparedStatement[] = [];
  let accepted = 0;
  let rejected = 0;
  for (const resource of resources) {
    const project = resolve(resource);
    if (!project) {
      rejected += resource.spans.length;
      continue;
    }
    accepted += resource.spans.length;
    for (const span of resource.spans) if (span.request) addRequest(metrics, project, span);
    const kept = keptTraces(resource.spans, env);
    for (const span of resource.spans)
      if (kept.has(span.traceId)) statements.push(insertSpan(env.DB, project, span));
  }
  const stored = statements.length;
  for (const m of metrics.values()) statements.push(upsertMetric(env.DB, m));
  await runBatches(env.DB, statements);
  return { accepted, rejected, stored };
}

interface MetricRow {
  service: string;
  name: string;
  count: number;
  errors: number;
  [column: string]: string | number;
}

const latencyOf = (histogram: number[]) => ({
  median: histogramQuantile(histogram, 0.5),
  p99: histogramQuantile(histogram, 0.99),
});

function endpointFrom(r: MetricRow): EndpointStats & { histogram: number[] } {
  const histogram = HISTOGRAM_COLUMNS.map((c) => Number(r[c] ?? 0));
  const requests = Number(r.count);
  const errors = Number(r.errors);
  return {
    name: r.name,
    service: r.service,
    requests,
    errors,
    errorRate: requests ? errors / requests : 0,
    latency: latencyOf(histogram),
    histogram,
  };
}

/** Request metrics per endpoint over [from, to). `name` keeps one endpoint. */
export async function otlpEndpoints(
  db: D1Database,
  project: string,
  from: number,
  to: number,
  name?: string,
) {
  const sums = HISTOGRAM_COLUMNS.map((c) => `SUM(${c}) AS ${c}`).join(', ');
  const rows = (
    await db
      .prepare(
        `SELECT service, name, SUM(count) AS count, SUM(errors) AS errors, ${sums} FROM span_metrics
         WHERE project = ? AND bucket >= ? AND bucket < ? ${name ? 'AND name = ?' : ''}
         GROUP BY service, name ORDER BY count DESC LIMIT 200`,
      )
      .bind(project, Math.floor(from / BUCKET_MS) * BUCKET_MS, to, ...(name ? [name] : []))
      .all<MetricRow>()
  ).results;
  return rows.map(endpointFrom);
}

/** The latest stored traces whose root started in [from, to). */
async function otlpTraces(
  db: D1Database,
  project: string,
  from: number,
  to: number,
): Promise<TraceSummary[]> {
  const roots = (
    await db
      .prepare(
        `SELECT trace_id, name, start_ms, duration_ms FROM spans
         WHERE project = ? AND parent_id = '' AND start_ms >= ? AND start_ms < ?
         ORDER BY start_ms DESC LIMIT 20`,
      )
      .bind(project, from, to)
      .all<{ trace_id: string; name: string; start_ms: number; duration_ms: number }>()
  ).results;
  if (roots.length === 0) return [];
  const counts = (
    await db
      .prepare(
        `SELECT trace_id, COUNT(*) AS spans, SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors
         FROM spans WHERE project = ? AND trace_id IN (${roots.map(() => '?').join(',')})
         GROUP BY trace_id`,
      )
      .bind(project, ...roots.map((r) => r.trace_id))
      .all<{ trace_id: string; spans: number; errors: number }>()
  ).results;
  const byTrace = new Map(counts.map((c) => [c.trace_id, c]));
  return roots.map((r) => ({
    traceId: r.trace_id,
    name: r.name,
    start: r.start_ms,
    durationMs: r.duration_ms,
    spans: Number(byTrace.get(r.trace_id)?.spans ?? 1),
    errors: Number(byTrace.get(r.trace_id)?.errors ?? 0),
  }));
}

/** The OTLP side of a site over [from, to), or null when it sent nothing. */
export async function appTelemetry(
  db: D1Database,
  project: string,
  from: number,
  to: number,
): Promise<AppTelemetry | null> {
  const [endpoints, traces] = await Promise.all([
    otlpEndpoints(db, project, from, to),
    otlpTraces(db, project, from, to),
  ]);
  if (endpoints.length === 0 && traces.length === 0) return null;
  const histogram = new Array<number>(HISTOGRAM_SIZE).fill(0);
  for (const e of endpoints) e.histogram.forEach((n, i) => (histogram[i]! += n));
  const requests = endpoints.reduce((n, e) => n + e.requests, 0);
  const errors = endpoints.reduce((n, e) => n + e.errors, 0);
  return {
    services: [...new Set(endpoints.map((e) => e.service))],
    requests,
    errors,
    errorRate: requests ? errors / requests : 0,
    latency: latencyOf(histogram),
    endpoints: endpoints.slice(0, 20).map(({ histogram: _h, ...e }) => e),
    traces,
  };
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

/** Delete spans and span metrics past retention, a slice of each per run. */
export async function expireSpans(env: Env, now: number): Promise<number> {
  const days = Number(env.GLASS_SPAN_RETENTION_DAYS) || SPAN_RETENTION_DAYS;
  const cutoff = now - days * 86_400_000;
  const [spans, metrics] = await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM spans WHERE rowid IN (SELECT rowid FROM spans WHERE start_ms < ? LIMIT 5000)',
    ).bind(cutoff),
    env.DB.prepare(
      'DELETE FROM span_metrics WHERE rowid IN (SELECT rowid FROM span_metrics WHERE bucket < ? LIMIT 5000)',
    ).bind(cutoff),
  ]);
  return Number(spans?.meta.changes ?? 0) + Number(metrics?.meta.changes ?? 0);
}
