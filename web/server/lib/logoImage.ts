/**
 * Academy logo upload check (owner 2026-12-04). The browser shrinks the picture and sends it as base64; the server
 * trusts nothing it says: the type comes from the file's first bytes (PNG, JPEG or WebP only — never SVG or anything
 * that can carry script), the size is limited, and the fingerprint is computed here.
 */
import { createHash } from 'node:crypto';

export const LOGO_MAX_BYTES = 256 * 1024;
export type LogoMime = 'image/png' | 'image/jpeg' | 'image/webp';

/** The picture's real type from its first bytes, or null when it is not a PNG, JPEG or WebP. */
export function sniffLogoMime(b: Uint8Array): LogoMime | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

export type LogoCheck =
  | { ok: true; mime: LogoMime; base64: string; bytes: number; sha256: string }
  | { ok: false; message: string };

/** Accepts plain base64 or a data: URL. */
export function checkLogoUpload(input: unknown): LogoCheck {
  if (typeof input !== 'string' || !input.trim()) return { ok: false, message: 'Choose a picture first.' };
  const base64 = input.trim().replace(/^data:[^,]*;base64,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return { ok: false, message: 'The picture could not be read. Choose it again.' };
  // Refuse before decoding anything far too large
  if (base64.length > Math.ceil(LOGO_MAX_BYTES / 3) * 4) return { ok: false, message: 'The picture is larger than 256 KB. Choose a smaller one.' };
  const buf = Buffer.from(base64, 'base64');
  if (buf.length === 0) return { ok: false, message: 'The picture is empty.' };
  if (buf.length > LOGO_MAX_BYTES) return { ok: false, message: 'The picture is larger than 256 KB. Choose a smaller one.' };
  const mime = sniffLogoMime(buf);
  if (!mime) return { ok: false, message: 'Use a PNG, JPEG or WebP picture.' };
  // Stored in the canonical form, so the same picture always has the same text and fingerprint
  return { ok: true, mime, base64: buf.toString('base64'), bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
}
