import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { LOGO_MAX_BYTES, checkLogoUpload, sniffLogoMime } from './logoImage';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
const WEBP = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1');

test('the type comes from the first bytes: PNG, JPEG and WebP only', () => {
  assert.equal(sniffLogoMime(PNG), 'image/png');
  assert.equal(sniffLogoMime(JPEG), 'image/jpeg');
  assert.equal(sniffLogoMime(WEBP), 'image/webp');
  assert.equal(sniffLogoMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(sniffLogoMime(Buffer.from('<!doctype html><html>')), null);
  assert.equal(sniffLogoMime(Buffer.from('GIF89a')), null);
  assert.equal(sniffLogoMime(Buffer.from([0x89, 0x50])), null);
});

test('a PNG (plain or data: URL) is accepted with its real type, size and fingerprint', () => {
  const plain = checkLogoUpload(PNG.toString('base64'));
  assert.ok(plain.ok);
  if (!plain.ok) return;
  assert.equal(plain.mime, 'image/png');
  assert.equal(plain.bytes, PNG.length);
  assert.equal(plain.sha256, createHash('sha256').update(PNG).digest('hex'));
  // A data: URL that claims another type still gets the type of its bytes
  const dataUrl = checkLogoUpload(`data:image/jpeg;base64,${PNG.toString('base64')}`);
  assert.ok(dataUrl.ok && dataUrl.mime === 'image/png' && dataUrl.sha256 === plain.sha256);
});

test('SVG, HTML, empty, not base64 and too large are refused with a message', () => {
  const refused = [
    '',
    undefined,
    42,
    'not base64 at all!',
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'),
    `data:image/png;base64,${Buffer.from('<html><script></script></html>').toString('base64')}`,
    Buffer.concat([PNG, Buffer.alloc(LOGO_MAX_BYTES)]).toString('base64'),
  ];
  for (const r of refused) {
    const c = checkLogoUpload(r);
    assert.equal(c.ok, false, String(r).slice(0, 40));
    if (!c.ok) assert.ok(c.message.length > 5);
  }
});

test('exactly 256 KB is still accepted', () => {
  const c = checkLogoUpload(Buffer.concat([PNG, Buffer.alloc(LOGO_MAX_BYTES - PNG.length)]).toString('base64'));
  assert.ok(c.ok && c.bytes === LOGO_MAX_BYTES);
});
