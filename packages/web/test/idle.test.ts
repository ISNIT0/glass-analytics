import assert from 'node:assert/strict';
import { it } from 'node:test';
import { IDLE_MS, idleWatch, MAX_PAGE_MS } from '../src/idle.ts';

const MIN = 60_000;
const page = (timestamp: number) => ({ type: 3, timestamp, data: { source: 7 } }); // a video looping
const person = (timestamp: number) => ({ type: 3, timestamp, data: { source: 2 } }); // a click
const snapshot = (timestamp: number) => ({ type: 2, timestamp });

it('records a page that is in use', () => {
  const w = idleWatch(0);
  assert.equal(w.see(snapshot(0)), 'keep');
  assert.equal(w.see(page(20 * MIN)), 'keep');
  assert.equal(w.see(person(25 * MIN)), 'keep');
  assert.equal(
    w.see(page(50 * MIN)),
    'keep',
    'the clock starts again at the last thing the person did',
  );
});

it('pauses a page nobody has touched for 30 minutes, and starts a new page when they come back', () => {
  const w = idleWatch(0);
  assert.equal(w.see(page(IDLE_MS)), 'keep');
  assert.equal(w.see(page(IDLE_MS + 1)), 'drop');
  assert.equal(w.see(page(3 * IDLE_MS)), 'drop');
  assert.equal(w.see(person(3 * IDLE_MS + 1)), 'restart');
  assert.equal(w.see(snapshot(3 * IDLE_MS + 2)), 'keep');
  assert.equal(w.see(page(3 * IDLE_MS + 3)), 'keep');
});

it('starts a new page when one has been recorded for 12 hours', () => {
  const w = idleWatch(0);
  for (let t = 10 * MIN; t <= MAX_PAGE_MS; t += 10 * MIN) assert.equal(w.see(person(t)), 'keep');
  assert.equal(w.see(person(MAX_PAGE_MS + 10 * MIN)), 'restart');
  assert.equal(w.see(person(MAX_PAGE_MS + 20 * MIN)), 'keep');
});
