import month from '../../../site/public/demo/data/0ac675a9f1f48f4a.json';
import quarter from '../../../site/public/demo/data/2203fe87f3e48a8c.json';
import week from '../../../site/public/demo/data/8190296b454b9ca6.json';
import recordedPaths from '../assets/demo-paths.json';
import {
  type Observability,
  type Period,
  pathsSchema,
  reportSchema,
  type Site,
  type Trace,
  traceSchema,
  workerDays,
} from './data.ts';

// The same recorded reports as the public dashboard demo, including their original dates.
const samples = { 7: week, 30: month, 90: quarter };
export function demoReport(days: Period) {
  return reportSchema.parse(samples[days]);
}

export function demoSites(days: Period): Site[] {
  const { project, totals } = samples[days];
  return [{ project, visitors: totals.visitors, pageviews: totals.pageviews }];
}

// Captured from the real Paths Worker query over scripts/demo-data.ts at the public demo's dates.
export function demoPaths(days: Period, events: boolean) {
  return pathsSchema.parse(recordedPaths[days][events ? 'events' : 'pages']);
}

const DEMO_TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

// A representative Worker: the shapes /api/observability returns for a Cloudflare-served site.
export function demoObservability(days: Period): Observability {
  const scale = workerDays(days);
  const requests = 6_420 * scale;
  const errors = 9 * scale;
  const to = Date.now();
  return {
    kind: 'observability',
    project: 'demo',
    source: 'cloudflare',
    service: 'demo-site',
    hosts: ['demo.dataflare.dev'],
    range: {
      from: new Date(to - scale * 86_400_000).toISOString(),
      to: new Date(to).toISOString(),
    },
    requests,
    errors,
    errorRate: errors / requests,
    latency: { median: 38, p99: 610 },
    outcomes: [
      { outcome: 'ok', count: requests - errors - 4 * scale },
      { outcome: 'exception', count: errors },
      { outcome: 'canceled', count: 4 * scale },
    ],
    traces: [
      {
        traceId: DEMO_TRACE,
        name: 'GET https://demo.dataflare.dev/pricing',
        start: to - 90_000,
        durationMs: 212,
        spans: 4,
        errors: 0,
      },
      {
        traceId: '0af7651916cd43dd8448eb211c80319c',
        name: 'POST https://demo.dataflare.dev/api/signup',
        start: to - 420_000,
        durationMs: 1_480,
        spans: 6,
        errors: 1,
      },
      {
        traceId: 'b7ad6b7169203331b7ad6b7169203331',
        name: 'scheduled',
        start: to - 900_000,
        durationMs: 3_120,
        spans: 3,
        errors: 0,
      },
    ],
    summary: `Worker demo-site: ${requests} requests, median 38ms, p99 610ms. ${errors} failed.`,
  };
}

export function demoTrace(traceId: string): Trace {
  const start = Date.now() - 90_000;
  const failed = traceId !== DEMO_TRACE;
  return traceSchema.parse({
    kind: 'trace',
    project: 'demo',
    source: 'cloudflare',
    traceId,
    start,
    durationMs: 212,
    spans: [
      {
        spanId: 'root',
        parentId: null,
        name: 'GET /pricing',
        service: 'demo-site',
        start,
        durationMs: 212,
        status: failed ? 'error' : 'ok',
        attributes: { 'http.status_code': failed ? 500 : 200 },
        depth: 0,
      },
      {
        spanId: 'kv',
        parentId: 'root',
        name: 'kv_get',
        service: 'demo-site',
        start: start + 4,
        durationMs: 11,
        status: 'unset',
        attributes: {},
        depth: 1,
      },
      {
        spanId: 'db',
        parentId: 'root',
        name: 'd1_query',
        service: 'demo-site',
        start: start + 18,
        durationMs: 140,
        status: failed ? 'error' : 'unset',
        attributes: { 'db.statement': 'SELECT * FROM plans' },
        depth: 1,
      },
      {
        spanId: 'fetch',
        parentId: 'root',
        name: 'fetch',
        service: 'demo-site',
        start: start + 162,
        durationMs: 44,
        status: 'unset',
        attributes: { 'url.full': 'https://api.stripe.com/v1/prices' },
        depth: 1,
      },
    ],
  });
}
