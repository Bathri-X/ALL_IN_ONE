/**
 * Gzip for API answers (optimisation pass, 2026-11-22). Netlify's Lambda functions send what the function returns as it
 * is, so the month's schedule (~2 MB of JSON) used to travel uncompressed on every schedule screen. JSON shrinks ~90 %.
 * Only bodies of 1 KB or more, and only when the browser says it accepts gzip.
 */
import { gzipSync } from 'node:zlib';

const MIN_BYTES = 1024;

export function gzipJson(text: string, acceptEncoding: string | null | undefined): { body: string | Uint8Array; gzip: boolean } {
  if (!/\bgzip\b/i.test(acceptEncoding || '')) return { body: text, gzip: false };
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length < MIN_BYTES) return { body: text, gzip: false };
  return { body: new Uint8Array(gzipSync(bytes, { level: 6 })), gzip: true };
}
