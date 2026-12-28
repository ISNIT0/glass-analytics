import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isD1Overloaded, retryOverloaded } from '../src/overload.ts';

const OVERLOADED =
  'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.';

describe('retryOverloaded', () => {
  it('recognises only D1 overload errors', () => {
    assert.equal(isD1Overloaded(new Error(OVERLOADED)), true);
    assert.equal(isD1Overloaded(new Error('D1_ERROR: no such table: events')), false);
    assert.equal(isD1Overloaded(OVERLOADED), false);
  });

  it('waits and tries again while D1 is overloaded', async () => {
    const waits: number[] = [];
    let calls = 0;
    const result = await retryOverloaded(
      async () => {
        if (++calls < 3) throw new Error(OVERLOADED);
        return 'ok';
      },
      [10, 20, 30],
      async (ms) => {
        waits.push(ms);
      },
    );
    assert.equal(result, 'ok');
    assert.deepEqual(waits, [10, 20]);
  });

  it('gives up after the last wait with the overload error', async () => {
    let calls = 0;
    await assert.rejects(
      retryOverloaded(
        async () => {
          calls++;
          throw new Error(OVERLOADED);
        },
        [1, 1],
        async () => {},
      ),
      /overloaded/,
    );
    assert.equal(calls, 3);
  });

  it('passes other errors straight through', async () => {
    let calls = 0;
    await assert.rejects(
      retryOverloaded(
        async () => {
          calls++;
          throw new Error('boom');
        },
        [1],
        async () => {},
      ),
      /boom/,
    );
    assert.equal(calls, 1);
  });
});
