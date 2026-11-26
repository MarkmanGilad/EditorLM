const test = require('node:test');
const assert = require('node:assert/strict');
const { renewalDelay } = require('../access/lease.cjs');

const minute = 60_000;

test('hourly and long offline leases refresh silently on the half hour', () => {
  assert.equal(renewalDelay(60 * minute), 30 * minute);
  assert.equal(renewalDelay(72 * 60 * minute), 30 * minute);
});

test('a five-minute lease arriving two seconds after issuance renews before its deadline', () => {
  assert.equal(renewalDelay(5 * minute - 2000), 4 * minute - 2000);
});

test('an unchanged deadline bounds retries and leaves the expiry timer in charge', () => {
  assert.equal(renewalDelay(minute), 30_000);
  for (const remaining of [30_000, 1, 0, -1]) assert.equal(renewalDelay(remaining), undefined);
});
