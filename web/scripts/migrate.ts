/**
 * Applies supabase/migrations/*.sql to the NEW Supabase database, in order, once each.
 *   npm run db:migrate
 * Requires SUPABASE_DB_URL in .env (Project Settings → Database → Connection string).
 */
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';

dotenv.config();

const ORIGINAL_PROJECT_GUARD = process.env.ORIGINAL_SUPABASE_PROJECT_REF?.trim();

async function main() {
  const dbUrl = (process.env.SUPABASE_DB_URL || '').trim();
  if (!dbUrl || dbUrl.includes('[YOUR-PASSWORD]')) {
    throw new Error('SUPABASE_DB_URL is missing in .env (or still contains [YOUR-PASSWORD]).');
  }
  const apiUrl = (process.env.VITE_SUPABASE_URL || '').trim();
  const ref = apiUrl.match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
  if (ref && !dbUrl.includes(ref)) {
    throw new Error(`SUPABASE_DB_URL does not point at project "${ref}" from VITE_SUPABASE_URL. Refusing to run.`);
  }
  if (ORIGINAL_PROJECT_GUARD && dbUrl.includes(ORIGINAL_PROJECT_GUARD)) {
    throw new Error('SUPABASE_DB_URL points at the ORIGINAL project. Refusing to run.');
  }

  const dir = path.resolve('supabase/migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

  const client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
  await client.connect();
  console.log(`Connected to project ${ref ?? '(unknown)'}.`);

  await client.query(`
    create schema if not exists app_private;
    create table if not exists app_private.schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    );
  `);
  const { rows } = await client.query<{ name: string }>('select name from app_private.schema_migrations');
  const applied = new Set(rows.map((r) => r.name));

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`  ✓ ${file} (already applied)`);
      continue;
    }
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    process.stdout.write(`  → applying ${file} ... `);
    try {
      await client.query('begin');
      await client.query(sql);
      await client.query('insert into app_private.schema_migrations (name) values ($1)', [file]);
      await client.query('commit');
      console.log('done');
    } catch (err) {
      await client.query('rollback');
      console.log('FAILED');
      throw err;
    }
  }

  await client.end();
  console.log('All migrations applied.');
}

main().catch((err) => {
  console.error('\nMigration failed:', err.message || err);
  if (/ENOTFOUND|ENETUNREACH|EHOSTUNREACH/.test(String(err?.message))) {
    console.error(
      'Tip: the direct "db.<ref>.supabase.co" host is IPv6-only. Use the "Session pooler" connection\n' +
        'string instead (Project Settings → Database → Connection string → Session pooler).'
    );
  }
  process.exit(1);
});
