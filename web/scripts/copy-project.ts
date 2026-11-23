/**
 * Copy the data of the OLD Clevermate Supabase project into the NEW one (see scripts/copy-project/copyCore.ts).
 *
 *   npm run copy:project                      dry run: reads both, writes NOTHING, prints and saves a report of counts
 *   npm run copy:project -- --apply           copies (one transaction on the new project; all or nothing)
 *   npm run copy:project -- --apply --rerun   replaces an earlier copy (refused if the new project was changed since)
 *   npm run copy:project -- --apply --skip-storage   do not copy the photo files
 *
 * .env needs: SUPABASE_DB_URL (NEW, session pooler) · OLD_SUPABASE_DB_URL (the OLD project's session pooler string) ·
 * for the photos also OLD_SUPABASE_URL, OLD_SUPABASE_SERVICE_ROLE_KEY and the new VITE_SUPABASE_URL,
 * SUPABASE_SERVICE_ROLE_KEY. The old project is only ever read.
 */
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { copyProject, reportToMarkdown } from './copy-project/copyCore';

dotenv.config();

const apply = process.argv.includes('--apply');
const rerun = process.argv.includes('--rerun');
const skipStorage = process.argv.includes('--skip-storage');
const refOf = (s: string) => (s.match(/(?:postgres\.|db\.|https:\/\/)([a-z0-9]{15,})/) || [])[1] || '';

async function connect(url: string) {
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
}

async function main() {
  const oldUrl = (process.env.OLD_SUPABASE_DB_URL || '').trim();
  const newUrl = (process.env.SUPABASE_DB_URL || '').trim();
  if (!oldUrl) throw new Error('OLD_SUPABASE_DB_URL is missing in .env (the OLD project\'s Connect → Session pooler string).');
  if (!newUrl) throw new Error('SUPABASE_DB_URL is missing in .env (the NEW project).');
  if (oldUrl.includes('[YOUR-PASSWORD]') || newUrl.includes('[YOUR-PASSWORD]')) throw new Error('A connection string still contains [YOUR-PASSWORD].');
  const oldRef = refOf(oldUrl), newRef = refOf(newUrl);
  if (!oldRef || !newRef) throw new Error('Could not read the project letters from the two connection strings.');
  if (oldRef === newRef) throw new Error('OLD_SUPABASE_DB_URL and SUPABASE_DB_URL are the SAME project. Refusing to run.');
  const apiRef = refOf(process.env.VITE_SUPABASE_URL || '');
  if (apiRef && apiRef !== newRef) throw new Error('SUPABASE_DB_URL is not the project of VITE_SUPABASE_URL. Refusing to run.');

  console.log(`${apply ? 'APPLY' : 'DRY RUN'}: old project …${oldRef.slice(-4)} (read only) → new project …${newRef.slice(-4)}`);
  const oldC = await connect(oldUrl);
  const newC = await connect(newUrl);
  try {
    const report = await copyProject(oldC as any, newC as any, { apply, rerun, log: (l) => console.log(l) });
    const extra: string[] = [];
    if (report.applied && !skipStorage) extra.push(...(await copyStorage(oldC)));
    const md = reportToMarkdown(report, extra);
    const dir = path.resolve('scripts/migrate-legacy/reports');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `project-copy-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
    fs.writeFileSync(file, md);
    console.log('\n' + md);
    console.log(`Report saved: ${file}`);
    if (report.errors.length) process.exitCode = 1;
    else if (!apply) console.log('Nothing was written. If the counts look right, run again with --apply.');
  } finally {
    await oldC.end().catch(() => undefined);
    await newC.end().catch(() => undefined);
  }
}

/** Photo files: every object of the old Storage is downloaded and uploaded to the same bucket and path in the new project. */
async function copyStorage(oldDb: pg.Client): Promise<string[]> {
  const oldUrl = (process.env.OLD_SUPABASE_URL || '').trim();
  const oldKey = (process.env.OLD_SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const newUrl = (process.env.VITE_SUPABASE_URL || '').trim();
  const newKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!oldUrl || !oldKey) {
    return ["## Photos", "Not copied: OLD_SUPABASE_URL and OLD_SUPABASE_SERVICE_ROLE_KEY are not in .env. The database copy is complete. To copy the photos too, add those two lines (the old project URL and its secret key) and run: npm run copy:project -- --apply --rerun"];
  }
  const o = createClient(oldUrl, oldKey, { auth: { persistSession: false } });
  const n = createClient(newUrl, newKey, { auth: { persistSession: false } });
  const rows = (await oldDb.query(`SELECT bucket_id, name FROM storage.objects ORDER BY bucket_id, name`)).rows as { bucket_id: string; name: string }[];
  let ok = 0;
  const failed: string[] = [];
  for (const r of rows) {
    try {
      const d = await o.storage.from(r.bucket_id).download(r.name);
      if (d.error || !d.data) throw new Error(d.error?.message || 'download failed');
      const up = await n.storage.from(r.bucket_id).upload(r.name, d.data, { upsert: true, contentType: d.data.type || undefined });
      if (up.error) throw new Error(up.error.message);
      ok++;
    } catch (e: any) {
      failed.push(`${r.bucket_id}/${r.name.replace(/[0-9a-f-]{36}/g, '<id>')}: ${e.message}`);
    }
  }
  return ['## Photos', `${ok} of ${rows.length} files copied.`, ...failed.slice(0, 20).map((f) => `- ❌ ${f}`)];
}

main().catch((e) => {
  console.error('\nCopy stopped:', e.message || e);
  process.exit(1);
});
