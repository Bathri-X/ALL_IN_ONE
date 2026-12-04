import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSecret, sealSecret, secretHint } from './secretBox';

const KEY = 'made-up-server-secret';

test('secret box: round trip; every seal differs; the plain text never appears', () => {
  const a = sealSecret('re_test_1234567890', KEY);
  const b = sealSecret('re_test_1234567890', KEY);
  assert.notEqual(a, b, 'a new IV each time');
  assert.ok(!a.includes('re_test'), 'not readable');
  assert.equal(openSecret(a, KEY), 're_test_1234567890');
});

test('secret box: another server secret or a changed value does not open', () => {
  const a = sealSecret('re_test_1234567890', KEY);
  assert.equal(openSecret(a, 'another-secret'), null);
  const parts = a.split('.');
  parts[3] = Buffer.from('tampered').toString('base64url');
  assert.equal(openSecret(parts.join('.'), KEY), null);
  assert.equal(openSecret('garbage', KEY), null);
});

test('secret box: the hint is the last 4 characters of a real key only', () => {
  assert.equal(secretHint('re_test_1234567890'), '7890');
  assert.equal(secretHint('short'), '');
});
