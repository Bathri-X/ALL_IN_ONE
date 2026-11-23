/**
 * Group H, H1b: the Supabase egress meter counts each request's own answers (and nothing outside a request).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countingFetch, withEgressMeter } from '../core/egress';

test('egress meter: bytes of each answer are counted for the request that asked', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const body = String(input).includes('big') ? 'x'.repeat(5000) : '[]';
    // one answer says its length, one does not (chunked): both are counted
    return new Response(body, { headers: String(input).includes('chunked') ? {} : { 'content-length': String(body.length) } });
  }) as typeof fetch;
  try {
    const a = await withEgressMeter(async () => {
      await countingFetch('https://example.test/rest/v1/big');
      await countingFetch('https://example.test/rest/v1/big-chunked');
      return 'done';
    });
    assert.equal(a.result, 'done');
    assert.equal(a.calls, 2);
    assert.ok(a.bytes >= 10_000 && a.bytes < 12_000, String(a.bytes));
    const b = await withEgressMeter(async () => countingFetch('https://example.test/rest/v1/small'));
    assert.equal(b.calls, 1);
    assert.ok(b.bytes < 1_000, 'another request has its own meter');
    const outside = await countingFetch('https://example.test/rest/v1/big');
    assert.equal((await outside.text()).length, 5000, 'outside a request the answer is untouched');
  } finally {
    globalThis.fetch = real;
  }
});
