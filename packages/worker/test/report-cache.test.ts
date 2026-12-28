import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cachedReport, type ReportCache } from '../src/report-cache.ts';

/** The Cache API in memory, honouring nothing but presence. */
function memoryCache(): ReportCache & { puts: string[] } {
  const store = new Map<string, string>();
  const puts: string[] = [];
  return {
    puts,
    async match(url) {
      const body = store.get(url);
      return body === undefined ? undefined : new Response(body);
    },
    async put(url, response) {
      puts.push(response.headers.get('Cache-Control') ?? '');
      store.set(url, await response.text());
    },
  };
}

describe('cachedReport', () => {
  it('reuses a result for the same key and computes a new one for another', async () => {
    const cache = memoryCache();
    let runs = 0;
    const compute = async () => ({ runs: ++runs });
    assert.deepEqual(await cachedReport('a', compute, cache), { runs: 1 });
    assert.deepEqual(await cachedReport('a', compute, cache), { runs: 1 });
    assert.deepEqual(await cachedReport('b', compute, cache), { runs: 2 });
    assert.deepEqual(cache.puts, ['max-age=30', 'max-age=30']);
  });

  it('computes every time where there is no cache', async () => {
    let runs = 0;
    const compute = async () => ++runs;
    await cachedReport('a', compute, null);
    await cachedReport('a', compute, null);
    assert.equal(runs, 2);
  });

  it('still answers when the cache fails', async () => {
    const broken: ReportCache = {
      match: async () => {
        throw new Error('cache down');
      },
      put: async () => {
        throw new Error('cache down');
      },
    };
    assert.equal(await cachedReport('a', async () => 42, broken), 42);
  });
});
