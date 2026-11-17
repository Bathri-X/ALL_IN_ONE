/**
 * Clevermate ID re-issue (Step 7a, owner Q48) — dry run on the real database.
 *   npm run db:reissue-ids -- --dry-run
 * Runs every migration not applied yet (in order, so the re-issue sees the Step 7a schema) inside ONE transaction,
 * prints what the re-issue would rename, then ROLLS EVERYTHING BACK. Nothing is changed.
 * The real apply is `npm run db:migrate` (after the engine is redeployed — see docs/PROGRESS.md).
 * Requires SUPABASE_DB_URL in .env (same checks as db:migrate).
 */
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';

dotenv.config();

async function main() {
  if (!process.argv.includes('--dry-run')) {
    console.log('Use --dry-run to preview. The re-issue itself is applied by `npm run db:migrate`.');
    process.exit(1);
  }
  const dbUrl = (process.env.SUPABASE_DB_URL || '').trim();
  if (!dbUrl || dbUrl.includes('[YOUR-PASSWORD]')) throw new Error('SUPABASE_DB_URL is missing in .env.');
  const ref = (process.env.VITE_SUPABASE_URL || '').match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
  if (ref && !dbUrl.includes(ref)) throw new Error(`SUPABASE_DB_URL does not point at project "${ref}". Refusing to run.`);
  const guard = process.env.ORIGINAL_SUPABASE_PROJECT_REF?.trim();
  if (guard && dbUrl.includes(guard)) throw new Error('SUPABASE_DB_URL points at the ORIGINAL project. Refusing to run.');

  const dir = path.resolve('supabase/migrations');
  const target = '20261127010000_reissue_student_ids.sql';
  const client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
  client.on('notice', (n) => console.log(`  ${n.message}`));
  await client.connect();
  try {
    const applied = new Set((await client.query<{ name: string }>('select name from app_private.schema_migrations')).rows.map((r) => r.name));
    const pending = fs.readdirSync(dir).filter((f) => f.endsWith('.sql') && !applied.has(f)).sort().filter((f) => f <= target);
    if (!pending.includes(target)) console.log('(The re-issue migration is already applied — this run shows that nothing is left to re-issue.)');
    await client.query('begin');
    for (const f of pending.length ? pending : [target]) {
      console.log(`→ ${f} (dry run)`);
      await client.query(fs.readFileSync(path.join(dir, f), 'utf8'));
    }
    const sample = await client.query(`select old_code, new_code from public.student_code_reissues order by new_code limit 12`).catch(() => ({ rows: [] as any[] }));
    if (sample.rows.length) console.log('Examples:', sample.rows.map((r: any) => `${r.old_code} → ${r.new_code}`).join(', '));
    const n = await client.query(`select count(*)::int n from public.student_code_reissues`).catch(() => ({ rows: [{ n: 0 }] }));
    console.log(`Students that would get a new ID: ${n.rows[0].n}`);
  } finally {
    await client.query('rollback');
    await client.end();
  }
  console.log('Dry run only: everything was rolled back. Nothing changed.');
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
