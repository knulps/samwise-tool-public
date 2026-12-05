// test/slug.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextSlug } from '../src/lib/slug.mjs';

test('first slug of a day is -01', () => {
  assert.equal(nextSlug('2026-07-15', []), '2026-07-15-01');
});

test('increments past existing same-day slugs', () => {
  const existing = [{ slug: '2026-07-15-01' }, { slug: '2026-07-15-02' }, { slug: '2026-07-14-09' }];
  assert.equal(nextSlug('2026-07-15', existing), '2026-07-15-03');
});

test('ignores unrelated dates', () => {
  assert.equal(nextSlug('2026-07-16', [{ slug: '2026-07-15-05' }]), '2026-07-16-01');
});
