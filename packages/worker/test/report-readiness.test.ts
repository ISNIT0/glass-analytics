import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ReportReadiness } from '@dataflare/core/insights/report-readiness';
import { DAY_MS, iso } from '@dataflare/core/time';
import { READ, testApp, wire } from './harness.ts';

type ReadinessResponse = ReportReadiness & { freshnessSeconds: number; dashboard: string };

it('serves the same report-readiness evidence to API and MCP readers', async ({ mock }) => {
  mock.timers.enable({ apis: ['Date'] });
  const t = testApp();
  await t.json('POST', '/api/projects', { body: { id: 'acme' } });
  const now = Date.now();
  const pageview = now - 5 * DAY_MS;
  await t.ingest([wire('$pageview', { ts: pageview })]);
  const args = { project: 'acme', from: iso(now - 2 * DAY_MS), to: iso(now) };
  const url = `/api/report-readiness?${new URLSearchParams(args)}`;
  assert.equal((await t.call('GET', url, { key: '' })).status, 401);
  const r = await t.json<ReadinessResponse>('GET', url, { key: READ });
  const mcp = await t.json<{ result: { structuredContent: ReadinessResponse } }>('POST', '/mcp', {
    key: READ,
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'report_readiness', arguments: args },
    },
  });
  assert.deepEqual(mcp.result.structuredContent, r);
  assert.equal(r.status, 'pageviews_outside_range');
  assert.equal(r.freshnessSeconds, 0);
  const link = new URL(r.dashboard);
  const [route, query] = link.hash.slice(1).split('?');
  const params = new URLSearchParams(query);
  assert.equal(route, '/reports');
  assert.equal(params.get('project'), 'acme');
  assert.equal(params.get('to'), iso(pageview + 1));
});

it('opens the event catalog at the historical event and respects its exclusive end', async () => {
  const t = testApp();
  await t.json('POST', '/api/projects', { body: { id: 'acme' } });
  const historical = Date.now() - 45 * DAY_MS;
  const events = [
    wire('export_completed', { ts: historical }),
    wire('event_outside_range', { ts: historical + 1 }),
  ];
  await t.json('POST', '/api/import', { body: { project: 'acme', events } });
  const range = { from: iso(historical), to: iso(historical + 1) };
  const query = new URLSearchParams({ ...range, project: 'acme' });
  const r = await t.json<ReadinessResponse>('GET', `/api/report-readiness?${query}`, { key: READ });
  assert.equal(r.status, 'events_without_pageviews');
  assert.equal(r.lastEventAt, range.from);
  const [route, params] = new URL(r.dashboard).hash.slice(1).split('?');
  assert.equal(route, '/events');
  const result = await t.json<{ events: { event: string }[] }>('GET', `/api/events?${params}`, {
    key: READ,
  });
  assert.deepEqual(
    result.events.map((event) => event.event),
    ['export_completed'],
  );
  const quiet = await t.json<ReadinessResponse>('GET', '/api/report-readiness?project=acme', {
    key: READ,
  });
  assert.equal(quiet.status, 'no_events');
  assert.match(new URL(quiet.dashboard).hash, /^#\/settings\?/);
});
