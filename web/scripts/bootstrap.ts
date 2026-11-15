/**
 * One-time secure setup for the NEW project:
 *   1. Creates the initial Super Admin (if none exists) with a one-time password.
 *   2. Stores the deletion PIN as a bcrypt hash (from DELETE_PIN in .env) — ONLY if no PIN
 *      exists yet. Re-running bootstrap never replaces a PIN a Super Admin has changed.
 *
 *   npm run bootstrap -- --username SUPERADMIN --name "Master Admin" --recovery-email owner@example.com
 *
 * The first Super Admin becomes the PIN-recovery owner; --recovery-email is stored unverified and a
 * verification link is printed (open it while signed in as that Super Admin).
 *
 * Forgotten PIN (emergency only): put a new 4-digit DELETE_PIN in .env and run
 *   npm run bootstrap -- --reset-pin
 * then remove DELETE_PIN from .env again. The reset is recorded in the audit log.
 *
 * The temporary password is printed ONCE to this terminal and never stored in plaintext.
 * The Super Admin must change it on first login.
 */
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { usernameToAuthEmail, USERNAME_PATTERN } from '../shared/accounts';
import { generateTempPassword } from '../server/apiCore';
import { createHash, randomBytes } from 'node:crypto';

dotenv.config();

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const url = (process.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !serviceKey) throw new Error('VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env');

  const username = arg('username', 'SUPERADMIN');
  const fullName = arg('name', 'Super Admin');
  if (!USERNAME_PATTERN.test(username)) throw new Error('Invalid username.');

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  // ── Delete PIN ──
  const pin = (process.env.DELETE_PIN || '').trim();
  const resetPin = process.argv.includes('--reset-pin');
  const { data: pinRow, error: pinErr } = await admin.from('app_secrets').select('key').eq('key', 'delete_pin').maybeSingle();
  if (pinErr) throw new Error(`Schema not installed? ${pinErr.message}`);
  const pinExists = Boolean(pinRow);
  if (pinExists && !resetPin) {
    console.log('✓ A deletion PIN is already set — left unchanged. Super Admins change it in Admin → Settings.');
    if (pin) console.log('  DELETE_PIN in .env was ignored. Please remove that line from .env.');
  } else if (/^[0-9]{4}$/.test(pin)) {
    const { error } = await admin.rpc('set_delete_pin', { p_pin: pin, p_actor: null });
    if (error) throw new Error(`Could not set delete PIN: ${error.message}`);
    if (pinExists) {
      await admin.rpc('write_audit', {
        p_actor: null,
        p_action: 'settings.reset_delete_pin',
        p_target_type: 'app_secrets',
        p_target_id: 'delete_pin',
        p_metadata: { source: 'bootstrap --reset-pin' },
      });
    }
    console.log(`✓ Deletion PIN ${pinExists ? 'reset' : 'stored'} securely (bcrypt hash). Now remove DELETE_PIN from .env.`);
  } else {
    console.log(
      pinExists
        ? '• --reset-pin needs a 4-digit DELETE_PIN in .env — PIN left unchanged.'
        : '• DELETE_PIN not set to 4 digits in .env — no deletion PIN stored yet.'
    );
  }

  // ── Super Admin ──
  const { data: existing, error: exErr } = await admin
    .from('profiles')
    .select('username')
    .eq('role', 'super_admin')
    // Throw-away accounts of `npm run test:security` never count as the real Super Admin.
    .not('username', 'ilike', 'zz\\_test\\_%');
  if (exErr) throw new Error(`Schema not installed? ${exErr.message}`);
  if (existing && existing.length > 0) {
    console.log(`✓ Super Admin already exists (${existing.map((e) => e.username).join(', ')}). Nothing to create.`);
    return;
  }

  const password = generateTempPassword();
  const { data: created, error } = await admin.auth.admin.createUser({
    email: usernameToAuthEmail(username),
    password,
    email_confirm: true,
    app_metadata: { app_role: 'super_admin' },
    user_metadata: { username, full_name: fullName },
  });
  if (error || !created.user) throw new Error(`Could not create auth user: ${error?.message}`);

  const { error: pErr } = await admin.from('profiles').insert({
    id: created.user.id,
    username,
    full_name: fullName,
    role: 'super_admin',
    account_status: 'active',
    must_change_password: true,
  });
  if (pErr) {
    await admin.auth.admin.deleteUser(created.user.id);
    throw new Error(`Could not create profile: ${pErr.message}`);
  }
  await admin.rpc('write_audit', {
    p_actor: created.user.id,
    p_action: 'account.bootstrap_super_admin',
    p_target_type: 'profile',
    p_target_id: created.user.id,
    p_metadata: { username },
  });

  // PIN recovery owner + recovery e-mail (features/04 B: captured at the first Super Admin registration).
  await admin.from('app_settings').update({ recovery_owner_id: created.user.id }).eq('id', 1);
  const recovery = arg('recovery-email', '').trim().toLowerCase();
  let verifyLink = '';
  if (recovery) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recovery)) throw new Error('--recovery-email is not a valid address.');
    const token = randomBytes(32).toString('base64url');
    const { error: rErr } = await admin.from('recovery_contacts').upsert({
      profile_id: created.user.id,
      email: recovery,
      verify_token_hash: createHash('sha256').update(token).digest('hex'),
      verify_expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
    });
    if (rErr) throw new Error(`Could not store the recovery e-mail: ${rErr.message}`);
    verifyLink = `${(process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '')}/security/verify-email?token=${encodeURIComponent(token)}`;
  }

  console.log('\n════════════════════════════════════════════');
  console.log('  SUPER ADMIN CREATED');
  console.log(`  Login ID : ${username}`);
  console.log(`  Password : ${password}   (one-time — you must change it at first login)`);
  if (verifyLink) console.log(`  Verify the recovery e-mail (sign in first, valid 24 h):\n  ${verifyLink}`);
  else console.log('  No --recovery-email given: set it in Settings → Page locks & PINs before using page locks.');
  console.log('════════════════════════════════════════════\n');
}

main().catch((err) => {
  console.error('Bootstrap failed:', err.message || err);
  process.exit(1);
});
