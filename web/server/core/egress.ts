/**
 * Group H, H1b — Supabase egress per API request. Supabase bills every byte its answers send; this counts them for the
 * request that caused them (the server's Supabase client uses countingFetch), so each answer carries
 * `X-Supabase-Bytes` and a request that downloads a lot is logged with its route. Bytes on the wire are what the
 * Content-Length says (compressed when Supabase compressed it); without one, the body's length is counted.
 * Numbers only: no data, tokens or bodies are logged.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface Meter {
  bytes: number;
  calls: number;
}

const store = new AsyncLocalStorage<Meter>();
/** a request that downloads more than this from Supabase is logged */
export const BIG_REQUEST_BYTES = 256 * 1024;
/** an answer's headers, roughly (status line, content-type, content-range, gateway headers) */
const HEADER_BYTES = 600;

export async function withEgressMeter<T>(run: () => Promise<T>): Promise<{ result: T; bytes: number; calls: number }> {
  const meter: Meter = { bytes: 0, calls: 0 };
  const result = await store.run(meter, run);
  return { result, bytes: meter.bytes, calls: meter.calls };
}

export const countingFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  const meter = store.getStore();
  if (!meter) return res;
  meter.calls += 1;
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared >= 0 && res.headers.has('content-length')) {
    meter.bytes += declared + HEADER_BYTES;
  } else {
    try {
      meter.bytes += (await res.clone().arrayBuffer()).byteLength + HEADER_BYTES;
    } catch {
      meter.bytes += HEADER_BYTES;
    }
  }
  return res;
};
