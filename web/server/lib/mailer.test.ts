/**
 * The mailer never says "sent" when nothing left the server (2026-12-04: the recovery link and the test e-mail were only
 * printed in the server log while the screen said "sent"), and links in e-mails open the site's real address.
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { appUrl, deliveryOf, MailConfig, MailError, mailFailureText, sendMail } from '../mailer';

const KEYS = ['MAIL_PROVIDER', 'APP_URL', 'RAILWAY_PUBLIC_DOMAIN', 'URL', 'NODE_ENV'] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  globalThis.fetch = realFetch;
});
const clear = () => KEYS.forEach((k) => delete process.env[k]);

const nothing: MailConfig = { provider: 'console', from: 'x', key: '', source: 'none' };
const resend: MailConfig = { provider: 'resend', from: 'Academy <onboarding@resend.dev>', key: 're_test_key_123', source: 'settings' };
const mail = { to: 'someone@example.com', subject: 'Test', text: 'Hello' };

test('nothing set up: sending is refused with a clear message, never "sent"', async () => {
  clear();
  assert.equal(deliveryOf(nothing), 'none');
  await assert.rejects(sendMail(mail, nothing), (e: unknown) => e instanceof MailError && e.code === 'not_set_up' && /not set up/.test(e.message));
});

test('MAIL_PROVIDER=console writes to the log only in development, and says so', async () => {
  clear();
  process.env.MAIL_PROVIDER = 'console';
  assert.equal(deliveryOf(nothing), 'log');
  const log = console.log;
  console.log = () => undefined;
  try {
    assert.equal(await sendMail(mail, nothing), 'logged');
  } finally {
    console.log = log;
  }
  process.env.NODE_ENV = 'production';
  assert.equal(deliveryOf(nothing), 'none');
});

test('a key that can no longer be read is "not set up"', () => {
  assert.equal(deliveryOf({ ...resend, key: '', keyUnreadable: true }), 'none');
  assert.equal(deliveryOf({ ...resend, key: '' }), 'none');
  assert.equal(deliveryOf(resend), 'send');
});

test('a service refusal carries the service’s own reason', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ message: 'The gmail.com domain is not verified.' }), { status: 403 })) as typeof fetch;
  const err = console.error;
  console.error = () => undefined;
  try {
    await assert.rejects(sendMail(mail, resend), (e: unknown) => {
      assert.ok(e instanceof MailError && e.code === 'refused');
      assert.match(mailFailureText(e), /resend answered 403: The gmail\.com domain is not verified\./);
      return true;
    });
  } finally {
    console.error = err;
  }
});

test('a service that accepts answers "sent"', async () => {
  let body: any = null;
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    return new Response('{"id":"1"}', { status: 200 });
  }) as typeof fetch;
  assert.equal(await sendMail(mail, resend), 'sent');
  assert.deepEqual(body.to, ['someone@example.com']);
});

test('links open APP_URL, else the host’s public address, else this computer', () => {
  clear();
  assert.equal(appUrl(), 'http://localhost:3000');
  process.env.URL = 'https://site.example.netlify.app';
  assert.equal(appUrl(), 'https://site.example.netlify.app');
  process.env.RAILWAY_PUBLIC_DOMAIN = 'web-production.up.railway.app';
  assert.equal(appUrl(), 'https://web-production.up.railway.app');
  process.env.APP_URL = 'https://academy.example.com/';
  assert.equal(appUrl(), 'https://academy.example.com');
});
