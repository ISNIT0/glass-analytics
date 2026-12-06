import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isErrorOutcome,
  observabilitySummary,
  placeSpans,
  quantile,
  type Span,
  traceExtent,
} from '../src/observability.ts';

const span = (spanId: string, parentId: string | null, start: number, durationMs = 10): Span => ({
  spanId,
  parentId,
  name: spanId,
  service: 'svc',
  start,
  durationMs,
  status: 'unset',
  attributes: {},
});

describe('observability', () => {
  it('places parents before children, siblings by start, and orphans as roots', () => {
    const placed = placeSpans([
      span('db', 'root', 30),
      span('root', null, 0, 100),
      span('kv', 'root', 10),
      span('query', 'db', 35),
      span('orphan', 'missing', 50),
    ]);
    assert.deepEqual(
      placed.map((s) => [s.spanId, s.depth]),
      [
        ['root', 0],
        ['kv', 1],
        ['db', 1],
        ['query', 2],
        ['orphan', 0],
      ],
    );
  });

  it('survives a cycle without repeating spans', () => {
    const placed = placeSpans([span('a', 'b', 0), span('b', 'a', 1), span('c', null, 2)]);
    assert.deepEqual(
      placed.map((s) => s.spanId),
      ['c'],
    );
  });

  it('measures a trace from its earliest start to its latest end', () => {
    assert.deepEqual(traceExtent([span('a', null, 100, 50), span('b', 'a', 120, 80)]), {
      start: 100,
      durationMs: 100,
    });
    assert.deepEqual(traceExtent([]), { start: 0, durationMs: 0 });
  });

  it('takes nearest-rank quantiles', () => {
    assert.equal(quantile([], 0.5), null);
    assert.equal(quantile([5, 1, 3], 0.5), 3);
    assert.equal(quantile([1, 2, 3, 4, 100], 0.99), 100);
    assert.equal(quantile([7], 0), 7);
  });

  it('counts exceptions but not client cancellations as failures', () => {
    assert.equal(isErrorOutcome('ok'), false);
    assert.equal(isErrorOutcome('canceled'), false);
    assert.equal(isErrorOutcome('exception'), true);
    assert.equal(isErrorOutcome('exceededCpu'), true);
  });

  it('summarises what an agent needs to act on', () => {
    const base = {
      source: 'cloudflare' as const,
      service: 'shop',
      latency: { median: 42, p99: 2500 },
    };
    assert.equal(
      observabilitySummary({
        ...base,
        requests: 200,
        errors: 4,
        errorRate: 0.02,
        outcomes: [
          { outcome: 'ok', count: 196 },
          { outcome: 'exception', count: 4 },
        ],
      }),
      'Worker shop: 200 requests, median 42ms, p99 2.5s. 4 failed (2.0%: exception 4).',
    );
    assert.equal(
      observabilitySummary({ ...base, requests: 0, errors: 0, errorRate: 0, outcomes: [] }),
      'Worker shop: no requests in this period.',
    );
    assert.match(
      observabilitySummary({
        ...base,
        source: 'otlp',
        latency: { median: null, p99: null },
        requests: 3,
        errors: 0,
        errorRate: 0,
        outcomes: [],
      }),
      /^OTLP service shop: 3 requests, median n\/a, p99 n\/a\. No failures\.$/,
    );
    assert.match(
      observabilitySummary({
        ...base,
        source: null,
        requests: 0,
        errors: 0,
        errorRate: 0,
        outcomes: [],
      }),
      /No Worker traces/,
    );
  });
});
