import assert from 'node:assert/strict';
import test from 'node:test';

import { parseRequestTarget } from './dev-origin.mjs';

test('accepts origin-form paths and preserves their query strings', () => {
  assert.deepEqual(parseRequestTarget('/v1/sync/batch?cursor=abc'), {
    pathname: '/v1/sync/batch',
    path: '/v1/sync/batch?cursor=abc',
  });
});

test('rejects absolute, protocol-relative, and malformed request targets', () => {
  for (const target of [
    'http://example.test/v1/sync',
    '//example.test/v1/sync',
    '/v1/sync/../tickets',
    '/v1/sync/%2e%2e/tickets',
    '/v1/sync/%2ftickets',
    '/v1/sync/%5ctickets',
    '/v1/sync/%0d%0a',
    '/v1/sync/%zz',
    '/v1/sync#fragment',
    '/v1/sync\\tickets',
  ]) {
    assert.equal(parseRequestTarget(target), null, target);
  }
});
