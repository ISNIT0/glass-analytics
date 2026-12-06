import assert from 'node:assert/strict';
import { it } from 'node:test';
import { originHosts } from '../src/service.ts';
import { testApp, wire } from './harness.ts';

type Sites = { sites: { project: string; hosts: string[] }[] };

it('names each site by the hosts its pageviews came from, or else its allowed origins', async () => {
  const t = testApp();
  await t.json('POST', '/api/projects', {
    body: { id: 'shop', allowed_origins: ['https://shop.test', 'https://www.shop.test'] },
  });
  await t.json('POST', '/api/projects', {
    body: { id: 'live', allowed_origins: ['https://live.test'] },
  });
  await t.json('POST', '/api/projects', { body: { id: 'bare' } });
  await t.json('POST', '/api/import', {
    body: { project: 'live', events: [wire('$pageview', { url: 'https://app.live.test/' })] },
  });

  const { sites } = await t.json<Sites>('GET', '/api/sites?from=-7d');
  const hosts = Object.fromEntries(sites.map((s) => [s.project, s.hosts]));
  assert.deepEqual(hosts.shop, ['shop.test', 'www.shop.test']);
  assert.deepEqual(hosts.live, ['app.live.test']);
  assert.deepEqual(hosts.bare, []);
});

it('reads hostnames from origins, keeping one of each and anything that is not a URL', () => {
  assert.deepEqual(
    originHosts([
      'https://a.test',
      'http://a.test:8080',
      'b.test',
      '',
      'https://c.test',
      'https://d.test',
    ]),
    ['a.test', 'b.test', 'c.test'],
  );
});
