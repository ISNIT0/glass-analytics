import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  alertmanagerRequest,
  PAGERDUTY,
  pagerdutyRequest,
  parseLabels,
} from '@dataflare/core/destinations/incidents';
import type { NoticeAlert } from '@dataflare/core/destinations/notices';
import { runMaintenance } from '../src/cron.ts';
import { clearDestinationCache, configureDeliveries } from '../src/destinations.ts';
import { D1Store } from '../src/stores/d1.ts';
import { breached, describeWorkerAlert, workerTransition } from '../src/worker-alerts.ts';
import { READ, type TestApp, testApp } from './harness.ts';

const NOW = Date.now();
const hex = (n: number, length: number) => n.toString(16).padStart(length, '0');
const ns = (ms: number) => String(BigInt(Math.round(ms)) * 1_000_000n);

const ALERT: NoticeAlert = {
  key: 'shop:worker:w1',
  name: 'Shop errors',
  project: 'shop',
  status: 'firing',
  severity: 'error',
  summary: 'shop error rate is 30%: error rate above 10% over 15 min.',
  startsAt: '2026-12-07T10:00:00.000Z',
  endsAt: '2026-12-07T10:15:00.000Z',
  labels: { metric: 'error_rate', service: 'shop' },
  link: 'https://observe.example/app#/reports?project=shop',
};

describe('incident templates', () => {
  it('posts Alertmanager v2 alerts with labels, and ends them on resolve', () => {
    const req = alertmanagerRequest(ALERT, {
      url: 'https://am.example/api/v2/alerts/',
      token: 'tok',
      labels: 'team=web, env=prod, bad label=x, empty',
    });
    assert.equal(req.url, 'https://am.example/api/v2/alerts');
    assert.equal(req.headers.Authorization, 'Bearer tok');
    const [alert] = JSON.parse(req.body!) as Record<string, Record<string, string>>[];
    assert.deepEqual(alert!.labels, {
      team: 'web',
      env: 'prod',
      metric: 'error_rate',
      service: 'shop',
      alertname: 'Shop errors',
      severity: 'error',
      project: 'shop',
      dataflare_alert: 'shop:worker:w1',
    });
    assert.equal(alert!.annotations!.summary, ALERT.summary);
    assert.equal(alert!.endsAt, ALERT.endsAt);
    assert.equal(alert!.generatorURL, ALERT.link);
    const resolved = alertmanagerRequest(
      { ...ALERT, status: 'resolved' },
      { url: 'https://am.example', username: 'u', password: 'p' },
      Date.parse('2026-12-07T10:05:00Z'),
    );
    assert.equal(resolved.headers.Authorization, `Basic ${btoa('u:p')}`);
    assert.equal(JSON.parse(resolved.body!)[0].endsAt, '2026-12-07T10:05:00.000Z');
  });

  it('triggers and resolves PagerDuty incidents under one dedup key', () => {
    const trigger = JSON.parse(
      pagerdutyRequest(ALERT, { routing_key: 'rk', severity: 'critical' }).body!,
    );
    assert.equal(trigger.routing_key, 'rk');
    assert.equal(trigger.event_action, 'trigger');
    assert.equal(trigger.dedup_key, 'shop:worker:w1');
    assert.equal(trigger.payload.severity, 'critical');
    assert.equal(trigger.payload.source, 'shop');
    assert.deepEqual(trigger.links, [{ href: ALERT.link, text: 'Open in Dataflare' }]);
    const resolve = JSON.parse(
      pagerdutyRequest({ ...ALERT, status: 'resolved' }, { routing_key: 'rk', severity: 'loud' })
        .body!,
    );
    assert.deepEqual(resolve, {
      routing_key: 'rk',
      dedup_key: 'shop:worker:w1',
      event_action: 'resolve',
    });
    assert.equal(
      JSON.parse(pagerdutyRequest(ALERT, { routing_key: 'rk', severity: 'loud' }).body!).payload
        .severity,
      'error',
    );
  });

  it('reads extra labels and forwards no events', async () => {
    assert.deepEqual(parseLabels(' a=1 ,b=x=y,=z, 9x=1'), { a: '1', b: 'x=y' });
    assert.equal(await PAGERDUTY.render({} as never, {}), null);
  });
});

describe('worker alert rules', () => {
  const spec = {
    metric: 'error_rate' as const,
    op: 'above' as const,
    threshold: 0.1,
    windowMinutes: 15,
    source: 'auto' as const,
    minRequests: 20,
    severity: 'error' as const,
  };
  it('needs enough requests for rates and latencies, but not for counts', () => {
    const reading = { value: 0.5, requests: 10, service: 's', source: 'otlp' as const };
    assert.equal(breached(spec, reading), false);
    assert.equal(breached(spec, { ...reading, requests: 20 }), true);
    assert.equal(
      breached(
        { ...spec, metric: 'requests', op: 'below', threshold: 50 },
        { ...reading, value: 10 },
      ),
      true,
    );
    assert.equal(breached(spec, { ...reading, value: null, requests: 100 }), false);
  });
  it('tells on a change, refreshes while firing', () => {
    assert.deepEqual(workerTransition('ok', true), { state: 'firing', tell: 'firing' });
    assert.deepEqual(workerTransition('firing', true), { state: 'firing', tell: 'refresh' });
    assert.deepEqual(workerTransition('firing', false), { state: 'ok', tell: 'resolved' });
    assert.deepEqual(workerTransition('ok', false), { state: 'ok', tell: null });
  });
  it('describes itself', () => {
    assert.equal(describeWorkerAlert(spec), 'error rate above 10% over 15 min');
    assert.equal(
      describeWorkerAlert({
        ...spec,
        metric: 'p99_ms',
        threshold: 1500,
        endpoint: 'OrdersApi.get',
      }),
      'OrdersApi.get p99 latency above 1.5 s over 15 min',
    );
  });
});

describe('worker alerts end to end', () => {
  let t: TestApp;
  let posted: { url: string; body: Record<string, unknown> | unknown[] }[] = [];
  beforeEach(async () => {
    clearDestinationCache();
    posted = [];
    configureDeliveries({
      fetch: async (input, init) => {
        posted.push({ url: String(input), body: JSON.parse(String(init?.body ?? 'null')) });
        return new Response('{}', { status: 202 });
      },
    });
    t = testApp();
    await t.json('POST', '/api/projects', { body: { id: 'shop' } });
  });
  afterEach(() => configureDeliveries({ fetch: (input, init) => fetch(input, init) }));

  const destination = async (template: string, inputs: Record<string, string>) =>
    (
      await t.json<{ destination: { id: string } }>('POST', '/api/destinations', {
        body: { project: 'shop', template, inputs },
      })
    ).destination.id;

  const requests = async (ok: number, failed: number) => {
    const span = (i: number, error: boolean) => ({
      traceId: hex(1000 + i, 32),
      spanId: hex(1000 + i, 16),
      name: 'OrdersApi.list',
      kind: 2,
      startTimeUnixNano: ns(NOW - 60_000),
      endTimeUnixNano: ns(NOW - 60_000 + 30),
      status: { code: error ? 2 : 1 },
    });
    const res = await t.call('POST', '/otlp/v1/traces', {
      headers: { 'Content-Type': 'application/json' },
      body: {
        resourceSpans: [
          {
            resource: { attributes: [{ key: 'service.name', value: { stringValue: 'shop-api' } }] },
            scopeSpans: [
              {
                spans: [
                  ...Array.from({ length: ok }, (_, i) => span(i, false)),
                  ...Array.from({ length: failed }, (_, i) => span(500 + i, true)),
                ],
              },
            ],
          },
        ],
      },
    });
    assert.equal(res.status, 200);
  };

  it('fires to Alertmanager and PagerDuty, refreshes Alertmanager, then resolves both', async () => {
    const am = await destination('alertmanager', {
      url: 'https://am.example',
      labels: 'team=shop',
    });
    const pd = await destination('pagerduty', { routing_key: 'rk-123' });
    const saved = await t.json<{ id: string; state: string; watches: string }>(
      'POST',
      '/api/worker-alerts',
      {
        body: {
          project: 'shop',
          name: 'Shop errors',
          metric: 'error_rate',
          threshold: 0.1,
          source: 'otlp',
          channels: { destinations: [am, pd] },
        },
      },
    );
    assert.equal(saved.watches, 'error rate above 10% over 15 min');

    await requests(15, 10);
    type Check = {
      state: string;
      notified: string | null;
      reading: { value: number; requests: number; service: string };
    };
    const check = () =>
      t.json<Check>('POST', `/api/worker-alerts/${saved.id}/check`, { body: { project: 'shop' } });

    const first = await check();
    assert.equal(first.state, 'firing');
    assert.equal(first.notified, 'firing');
    assert.deepEqual(first.reading, {
      value: 0.4,
      requests: 25,
      service: 'shop-api',
      source: 'otlp',
    });
    assert.deepEqual(
      posted.map((p) => p.url),
      ['https://am.example/api/v2/alerts', 'https://events.pagerduty.com/v2/enqueue'],
    );
    const amAlert = (posted[0]!.body as Record<string, Record<string, string>>[])[0]!;
    assert.equal(amAlert.labels!.team, 'shop');
    assert.equal(amAlert.labels!.dataflare_alert, `shop:worker:${saved.id}`);
    assert.equal((posted[1]!.body as { event_action: string }).event_action, 'trigger');

    posted = [];
    const second = await check();
    assert.equal(second.notified, 'refresh');
    assert.deepEqual(
      posted.map((p) => p.url),
      ['https://am.example/api/v2/alerts'],
    );

    posted = [];
    t.db.sqlite.prepare('DELETE FROM span_metrics').run();
    await requests(30, 0);
    const third = await check();
    assert.equal(third.state, 'ok');
    assert.equal(third.notified, 'resolved');
    assert.equal((posted[1]!.body as { event_action: string }).event_action, 'resolve');

    const listed = await t.json<{ alerts: { state: string }[]; summary: string }>(
      'GET',
      '/api/worker-alerts?project=shop',
      { key: READ },
    );
    assert.equal(listed.alerts[0]!.state, 'ok');
    const one = await t.json<{ history: { fired: boolean }[] }>(
      'GET',
      `/api/worker-alerts/${saved.id}?project=shop`,
      { key: READ },
    );
    assert.deepEqual(
      one.history.map((h) => h.fired),
      [true, true, false],
    );
  });

  it('checks due alerts from the cron and records errors without notifying', async () => {
    const pd = await destination('pagerduty', { routing_key: 'rk' });
    const saved = await t.json<{ id: string }>('POST', '/api/worker-alerts', {
      body: {
        project: 'shop',
        name: 'Worker down',
        metric: 'requests',
        op: 'below',
        threshold: 1,
        source: 'cloudflare',
        channels: { destinations: [pd] },
      },
    });
    const result = await runMaintenance(t.env, new D1Store(t.db), Date.now() + 1000, {
      hourly: false,
    });
    assert.equal(result.tasks.workerAlerts, 1);
    const one = await t.json<{ state: string; error: string }>(
      'GET',
      `/api/worker-alerts/${saved.id}?project=shop`,
    );
    assert.equal(one.state, 'errored');
    assert.match(one.error, /Cloudflare access is not set up/);
    assert.equal(posted.length, 0);
    // Not due again until the next tick.
    const again = await runMaintenance(t.env, new D1Store(t.db), Date.now() + 2000, {
      hourly: false,
    });
    assert.equal(again.tasks.workerAlerts, 0);
  });

  it('validates channels, keeps writes to the admin key, and deletes', async () => {
    const bad = await t.call('POST', '/api/worker-alerts', {
      body: { project: 'shop', name: 'x', metric: 'errors', threshold: 1, channels: {} },
    });
    assert.equal(bad.status, 400);
    const pd = await destination('pagerduty', { routing_key: 'rk' });
    const body = {
      project: 'shop',
      name: 'x',
      metric: 'errors',
      threshold: 1,
      channels: { destinations: [pd] },
    };
    assert.equal((await t.call('POST', '/api/worker-alerts', { body, key: READ })).status, 403);
    const saved = await t.json<{ id: string }>('POST', '/api/worker-alerts', { body });
    const updated = await t.json<{ name: string; spec: { threshold: number } }>(
      'PUT',
      `/api/worker-alerts/${saved.id}`,
      {
        body: { ...body, name: 'y', threshold: 5 },
      },
    );
    assert.equal(updated.name, 'y');
    assert.equal(updated.spec.threshold, 5);
    await t.json('DELETE', `/api/worker-alerts/${saved.id}?project=shop`);
    assert.equal((await t.call('GET', `/api/worker-alerts/${saved.id}?project=shop`)).status, 404);
  });

  it('sends a test alert, firing then resolved, from the destination test', async () => {
    const pd = await destination('pagerduty', { routing_key: 'rk' });
    const res = await t.json<{ ok: boolean }>('POST', `/api/destinations/${pd}/test`, {
      body: { project: 'shop' },
    });
    assert.equal(res.ok, true);
    assert.deepEqual(
      posted.map((p) => (p.body as { event_action: string }).event_action),
      ['trigger', 'resolve'],
    );
  });
});
