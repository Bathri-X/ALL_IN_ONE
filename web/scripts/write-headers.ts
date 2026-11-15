/**
 * Netlify serves dist/_headers. Its Content-Security-Policy must name THIS deployment's Supabase
 * project, so the placeholder origin in public/_headers is replaced at build time from
 * VITE_SUPABASE_URL. The build fails instead of shipping a CSP that points at the wrong project.
 */
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();
const file = path.resolve('dist/_headers');
const raw = (process.env.VITE_SUPABASE_URL || '').trim();
let origin = '';
try {
  origin = new URL(raw).origin;
} catch {
  /* handled below */
}
if (!fs.existsSync(file)) process.exit(0);
const text = fs.readFileSync(file, 'utf8');
if (!origin) {
  if (process.env.CONTEXT === 'production') {
    console.error('VITE_SUPABASE_URL is missing: cannot write the Content-Security-Policy.');
    process.exit(1);
  }
  console.warn('[headers] VITE_SUPABASE_URL not set; leaving the placeholder origin in dist/_headers.');
  process.exit(0);
}
const ws = origin.replace(/^https:/, 'wss:');
fs.writeFileSync(file, text.split('https://YOUR-PROJECT-REF.supabase.co').join(origin).split('wss://YOUR-PROJECT-REF.supabase.co').join(ws));
console.log(`[headers] CSP now allows ${origin}`);
