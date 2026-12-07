/**
 * OTLP/HTTP JSON trace exports, read into spans grouped by the resource (service) that sent
 * them. Exception events and the status message are kept as attributes: that's where Effect
 * puts a failure's type, message, stack and cause.
 */

import type { Span, SpanStatus } from '@dataflare/core/observability';

type AnyValue = {
  stringValue?: string;
  intValue?: string | number;
  doubleValue?: number;
  boolValue?: boolean;
};
type KeyValue = { key: string; value?: AnyValue };

interface OtlpEvent {
  name?: string;
  attributes?: KeyValue[];
}

interface OtlpSpan {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  kind?: number | string;
  startTimeUnixNano?: string | number;
  endTimeUnixNano?: string | number;
  status?: { code?: number | string; message?: string };
  attributes?: KeyValue[];
  events?: OtlpEvent[];
}

interface OtlpRequest {
  resourceSpans?: {
    resource?: { attributes?: KeyValue[] };
    scopeSpans?: { spans?: OtlpSpan[] }[];
  }[];
}

export interface StoredSpan extends Span {
  traceId: string;
  /** A server span, or one without a parent: it stands for one request. */
  request: boolean;
}

export interface OtlpResource {
  service: string;
  /** `dataflare.project`, when the resource names its project. */
  project: string | null;
  spans: StoredSpan[];
}

const SPAN_KINDS = ['unspecified', 'internal', 'server', 'client', 'producer', 'consumer'];
const LONG_VALUES = new Set(['exception.stacktrace', 'otel.status_message']);

function value(v: AnyValue | undefined): string | number | boolean | undefined {
  if (!v) return undefined;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.intValue !== undefined) return Number(v.intValue);
  return undefined;
}

function attributes(list: KeyValue[] | undefined, into: Span['attributes'] = {}) {
  for (const kv of list ?? []) {
    const v = value(kv.value);
    if (v === undefined) continue;
    into[kv.key] = typeof v === 'string' ? v.slice(0, LONG_VALUES.has(kv.key) ? 3000 : 500) : v;
  }
  return into;
}

const nanosToMs = (n: string | number | undefined) => Number(BigInt(n ?? 0) / 1_000_000n);

/** OTLP status codes: 1 OK, 2 ERROR, anything else unset. */
function status(code: number | string | undefined): SpanStatus {
  if (code === 2 || code === 'STATUS_CODE_ERROR') return 'error';
  if (code === 1 || code === 'STATUS_CODE_OK') return 'ok';
  return 'unset';
}

function kindName(kind: number | string | undefined): string {
  if (typeof kind === 'number') return SPAN_KINDS[kind] ?? 'unspecified';
  return String(kind ?? 'SPAN_KIND_UNSPECIFIED')
    .replace(/^SPAN_KIND_/, '')
    .toLowerCase();
}

const hexId = (id: string | undefined, length: number) =>
  typeof id === 'string' && new RegExp(`^[0-9a-f]{${length}}$`, 'i').test(id)
    ? id.toLowerCase()
    : null;

/** The span's attributes, its kind, status message and its first exception event. */
function spanAttributes(s: OtlpSpan, kind: string): Span['attributes'] {
  const attrs = attributes(s.attributes);
  attrs['span.kind'] = kind;
  if (s.status?.message) attrs['otel.status_message'] = s.status.message.slice(0, 3000);
  const exception = s.events?.find((e) => e.name === 'exception');
  if (exception) attributes(exception.attributes, attrs);
  return attrs;
}

/** One OTLP span, or null without a valid trace and span id. */
function toStoredSpan(s: OtlpSpan, service: string): StoredSpan | null {
  const traceId = hexId(s.traceId, 32);
  const spanId = hexId(s.spanId, 16);
  if (!traceId || !spanId) return null;
  const start = nanosToMs(s.startTimeUnixNano);
  const parentId = hexId(s.parentSpanId, 16);
  const kind = kindName(s.kind);
  const attrs = spanAttributes(s, kind);
  const failed = status(s.status?.code) === 'error' || 'exception.type' in attrs;
  return {
    traceId,
    spanId,
    parentId,
    name: String(s.name ?? 'span').slice(0, 200),
    service,
    start,
    durationMs: Math.max(0, nanosToMs(s.endTimeUnixNano) - start),
    status: failed ? 'error' : status(s.status?.code),
    attributes: attrs,
    request: kind === 'server' || parentId === null,
  };
}

/** The resources of an OTLP JSON export, each with its service and spans. */
export function parseOtlp(body: unknown): OtlpResource[] {
  const resources: OtlpResource[] = [];
  for (const rs of ((body ?? {}) as OtlpRequest).resourceSpans ?? []) {
    const resource = attributes(rs.resource?.attributes);
    const service = String(resource['service.name'] ?? '');
    const project = resource['dataflare.project'];
    const raw = (rs.scopeSpans ?? []).flatMap((scope) => scope.spans ?? []);
    const spans: StoredSpan[] = [];
    for (const span of raw.map((s) => toStoredSpan(s, service))) if (span) spans.push(span);
    resources.push({ service, project: typeof project === 'string' ? project : null, spans });
  }
  return resources;
}
