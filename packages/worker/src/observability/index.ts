/**
 * The health of the service behind a site: Cloudflare Workers Observability first, OTLP
 * spans stored on this Worker as the fallback.
 */

import {
  type ObservabilityResult,
  observabilitySummary,
  placeSpans,
  type TraceResult,
  traceExtent,
} from '@dataflare/core/observability';
import { iso } from '@dataflare/core/time';
import type { D1Database, Env } from '../env.ts';
import { HttpError } from '../http.ts';
import { CLOUDFLARE_RETENTION_MS, CloudflareTelemetry, type WorkerRef } from './cloudflare.ts';
import { otlpHealth, otlpTrace } from './otlp.ts';

const OBSERVABILITY_SETUP =
  "Cloudflare: set CF_OBSERVABILITY_TOKEN (Workers Observability Write, Workers Scripts Read) and CF_OBSERVABILITY_ACCOUNTS on this Worker, and turn on observability traces in the site Worker's wrangler config. Anything else: send OTLP/HTTP JSON traces to <this Worker>/otlp/v1/traces with the server key and X-Dataflare-Project.";

interface Scope {
  env: Env;
  project: string;
  /** The site's domains, most traffic first. */
  hosts: string[];
  from: number;
  to: number;
  /** A Worker script to use instead of looking one up from the domains. */
  service?: string;
}

/** The Worker serving the site, or null without Cloudflare access or a matching Worker. */
async function cloudflareWorker(
  cf: CloudflareTelemetry | null,
  scope: Scope,
): Promise<WorkerRef | null> {
  if (!cf) return null;
  if (scope.service) return { account: cf.accounts[0]!, service: scope.service };
  return cf.findWorker(scope.hosts);
}

function result(
  scope: Scope,
  from: number,
  fields: Omit<
    ObservabilityResult,
    'kind' | 'project' | 'hosts' | 'range' | 'summary' | 'errorRate'
  >,
): ObservabilityResult {
  const errorRate = fields.requests ? fields.errors / fields.requests : 0;
  return {
    kind: 'observability',
    project: scope.project,
    hosts: scope.hosts,
    range: { from: iso(from), to: iso(scope.to) },
    ...fields,
    errorRate,
    summary: observabilitySummary({ ...fields, errorRate }),
  };
}

async function fromCloudflare(cf: CloudflareTelemetry, worker: WorkerRef, scope: Scope) {
  // Workers Observability keeps a week; ask only for what it has.
  const from = Math.max(scope.from, scope.to - CLOUDFLARE_RETENTION_MS);
  const [health, traces] = await Promise.all([
    cf.health(worker, from, scope.to),
    cf.traces(worker, from, scope.to),
  ]);
  return result(scope, from, {
    source: 'cloudflare',
    service: worker.service,
    requests: health.requests,
    errors: health.errors,
    latency: { median: health.median, p99: health.p99 },
    outcomes: health.outcomes,
    traces,
  });
}

async function fromOtlp(db: D1Database, scope: Scope, warning?: string) {
  const health = await otlpHealth(db, scope.project, scope.from, scope.to);
  if (!health)
    return result(scope, scope.from, {
      source: null,
      service: null,
      requests: 0,
      errors: 0,
      latency: { median: null, p99: null },
      outcomes: [],
      traces: [],
      setup: OBSERVABILITY_SETUP,
      ...(warning && { warning }),
    });
  return result(scope, scope.from, {
    source: 'otlp',
    service: health.service,
    requests: health.requests,
    errors: health.errors,
    latency: { median: health.median, p99: health.p99 },
    outcomes: [
      { outcome: 'ok', count: health.requests - health.errors },
      { outcome: 'error', count: health.errors },
    ].filter((o) => o.count > 0),
    traces: health.traces,
    ...(warning && { warning }),
  });
}

export async function siteObservability(scope: Scope): Promise<ObservabilityResult> {
  const cf = CloudflareTelemetry.fromEnv(scope.env);
  let warning: string | undefined;
  try {
    const worker = await cloudflareWorker(cf, scope);
    if (cf && worker) return await fromCloudflare(cf, worker, scope);
  } catch (err) {
    warning = err instanceof Error ? err.message : String(err);
  }
  return fromOtlp(scope.env.DB, scope, warning);
}

export async function siteTrace(scope: Scope & { traceId: string }): Promise<TraceResult> {
  const stored = await otlpTrace(scope.env.DB, scope.project, scope.traceId);
  if (stored) return stored;
  const cf = CloudflareTelemetry.fromEnv(scope.env);
  const worker = await cloudflareWorker(cf, scope);
  if (cf && worker) {
    const from = Math.max(scope.from, scope.to - CLOUDFLARE_RETENTION_MS);
    const spans = await cf.trace(worker.account, scope.traceId, from, scope.to);
    if (spans.length)
      return {
        kind: 'trace',
        project: scope.project,
        source: 'cloudflare',
        traceId: scope.traceId,
        ...traceExtent(spans),
        spans: placeSpans(spans),
      };
  }
  throw new HttpError(
    404,
    `No trace ${scope.traceId} for ${scope.project}`,
    'Traces expire: Cloudflare keeps a week, OTLP spans GLASS_SPAN_RETENTION_DAYS (14). List current ones with GET /api/observability.',
  );
}
