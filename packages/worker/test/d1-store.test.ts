import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { D1Database } from '../src/env.ts';
import { D1Store } from '../src/stores/d1.ts';
import { SqliteD1 } from './harness.ts';

/** A primary that hands out sessions and records which one ran each statement. */
function replicated(): { db: D1Database; used: string[] } {
  const primary = new SqliteD1();
  const used: string[] = [];
  const tagged = (name: string): D1Database => ({
    prepare: (sql) => {
      used.push(`${name}: ${sql.split(' ')[0]}`);
      return primary.prepare(sql);
    },
    batch: (statements) => {
      used.push(`${name}: batch`);
      return primary.batch(statements);
    },
  });
  const db: D1Database = {
    ...tagged('primary'),
    withSession: (constraint) => {
      assert.equal(constraint, 'first-unconstrained');
      return tagged('session');
    },
  };
  return { db, used };
}

describe('D1Store', () => {
  it('reads through a session that may use a read replica, and writes to the primary', async () => {
    const { db, used } = replicated();
    const store = new D1Store(db);
    await store.query('SELECT COUNT(*) AS n FROM events');
    await store.deletePersonEvents('acme', ['dave']);
    assert.deepEqual(used, ['session: SELECT', 'primary: DELETE']);
  });

  it('reads from the database itself where sessions are not available', async () => {
    const store = new D1Store(new SqliteD1());
    const [row] = await store.query('SELECT 1 AS one');
    assert.equal(row?.one, 1);
  });
});
