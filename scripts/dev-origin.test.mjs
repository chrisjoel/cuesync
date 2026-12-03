import assert from 'node:assert/strict';
import test from 'node:test';

import { parseRequestTarget, safeRedirectLocation, sanitizeUpstreamHeaders } from './dev-origin.mjs';

test('accepts origin-form paths and preserves their query strings', () => {
  assert.deepEqual(parseRequestTarget('/v1/sync/batch?cursor=abc'), {
    pathname: '/v1/sync/batch',
    path: '/v1/sync/batch?cursor=abc',
  });
});

test('allows only same-origin redirect locations from upstream services', () => {
  assert.equal(safeRedirectLocation('/v1/tickets?created=1'), '/v1/tickets?created=1');
  assert.equal(safeRedirectLocation('next'), 'next');
  for (const location of [
    'https://attacker.example/',
    '//attacker.example/',
    '\\\\attacker.example\\',
    '/path\r\nLocation: https://attacker.example',
    '',
  ]) {
    assert.equal(safeRedirectLocation(location), null, location);
  }
});

test('removes unsafe upstream redirect headers without mutating upstream headers', () => {
  const upstreamHeaders = { location: 'https://attacker.example/', 'content-type': 'text/plain' };
  assert.deepEqual(sanitizeUpstreamHeaders(upstreamHeaders), { 'content-type': 'text/plain' });
  assert.equal(upstreamHeaders.location, 'https://attacker.example/');
  assert.deepEqual(sanitizeUpstreamHeaders({ location: '/v1/tickets' }), {
    location: '/v1/tickets',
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
