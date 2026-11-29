import assert from 'node:assert/strict';
import { it } from 'node:test';
import { runReportReadiness } from '../src/insights/report-readiness.ts';
import { iso } from '../src/time.ts';
import { context, createDb, DAY, insert, NOW } from './helpers.ts';

it('counts the selected dates once and looks outside them for recent evidence', async () => {
  const db = createDb();
  const ctx = context(db);
  const latest = NOW - 2 * DAY;
  insert(db, [
    { ts_ms: NOW - 10 * DAY },
    { ts_ms: latest },
    { ts_ms: NOW - DAY, event: 'export_completed' },
    { ts_ms: NOW, project: 'other' },
    { ts_ms: NOW - 400 * DAY, project: 'other' },
  ]);

  const ready = await runReportReadiness({ from: latest, to: NOW - DAY }, ctx);
  assert.equal(ready.status, 'pageviews_in_range');
  assert.equal(ready.pageviews, 1);
  assert.equal(ready.lastEventAt, iso(NOW - DAY));
  assert.equal(ready.lastPageviewAt, iso(latest));
  assert.equal(ready.suggestedRange, null);

  const empty = await runReportReadiness({ from: NOW - 4 * DAY, to: latest }, ctx);
  assert.equal(empty.status, 'pageviews_outside_range');
  assert.equal(empty.pageviews, 0);
  assert.deepEqual(empty.suggestedRange, { from: iso(latest - 7 * DAY), to: iso(latest + 1) });
  const reopened = await runReportReadiness(empty.suggestedRange!, ctx);
  assert.ok(reopened.pageviews > 0);
});

it('distinguishes events without pageviews from no evidence and honors historical dates', async () => {
  const db = createDb();
  const ctx = context(db);
  const spec = { from: '-7d' };
  const historical = NOW - 100 * DAY;
  insert(db, [{ ts_ms: historical }, { ts_ms: NOW, project: 'other' }]);
  const quiet = await runReportReadiness(spec, ctx);
  assert.equal(quiet.status, 'no_events');
  assert.equal(quiet.lastEventAt, null);
  assert.equal(quiet.lastPageviewAt, null);
  assert.deepEqual(quiet.recentRange, { from: iso(NOW - 30 * DAY), to: iso(NOW) });

  insert(db, [{ ts_ms: NOW - DAY, event: 'export_completed' }]);
  const events = await runReportReadiness(spec, ctx);
  assert.equal(events.status, 'events_without_pageviews');
  assert.equal(events.lastEventAt, iso(NOW - DAY));
  assert.equal(events.lastPageviewAt, null);
  assert.deepEqual(events.suggestedRange, { from: iso(NOW - 8 * DAY), to: iso(NOW - DAY + 1) });
  const archived = await runReportReadiness({ from: historical, to: historical + 1 }, ctx);
  assert.equal(archived.status, 'pageviews_in_range');
  assert.equal(archived.lastPageviewAt, iso(historical));
  assert.equal(archived.pageviews, 1);
});
