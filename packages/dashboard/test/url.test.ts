import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hashFor, withChanges, withoutValue } from '../src/url.ts';

describe('dashboard URLs', () => {
  it("keeps a segment page's property, value and filters when the date range changes", () => {
    const params = new URLSearchParams(
      'project=website&p=path&v=%2Fblog%2Fscience%2F&f=country%3AGB&f=device%3Amobile&from=-30d',
    );
    const next = withChanges(params, { from: '-7d', to: null });
    assert.equal(next.get('p'), 'path');
    assert.equal(next.get('v'), '/blog/science/');
    assert.deepEqual(next.getAll('f'), ['country:GB', 'device:mobile']);
    assert.equal(next.get('project'), 'website');
    assert.equal(next.get('from'), '-7d');
    assert.equal(params.get('from'), '-30d', 'the input is not changed');
  });

  it('removes a parameter set to null, undefined or empty', () => {
    const next = withChanges(new URLSearchParams('a=1&b=2&c=3&d=4'), {
      a: null,
      b: undefined,
      c: '',
      e: '5',
    });
    assert.equal(next.toString(), 'd=4&e=5');
  });

  it('removes one filter and keeps the others in order', () => {
    const params = new URLSearchParams('p=path&f=a%3A1&f=b%3A2&f=c%3A3');
    const next = withoutValue(params, 'f', 'b:2');
    assert.deepEqual(next.getAll('f'), ['a:1', 'c:3']);
    assert.equal(next.get('p'), 'path');
  });

  it('writes the hash with or without parameters', () => {
    assert.equal(hashFor('reports', new URLSearchParams()), '#/reports');
    assert.equal(
      hashFor('reports/segment', new URLSearchParams({ p: 'path', v: '/blog/' })),
      '#/reports/segment?p=path&v=%2Fblog%2F',
    );
  });
});
