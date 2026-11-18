/** Writes docs/SECURITY_MATRIX.md from the route registry: npm run docs:security-matrix */
import fs from 'node:fs';
import path from 'node:path';
import { buildRoutes } from '../server/routes';

const who = {
  public: ['✓', '✓', '✓', '✓'],
  user: ['—', '✓', '✓', '✓'],
  staff: ['—', '—', '✓', '✓'],
  // Group G: an Admin only when a Super Admin chose them as an attendance approver; every Super Admin
  approver: ['—', '—', '✓ approver', '✓'],
  super_admin: ['—', '—', '—', '✓'],
} as const;
const rows = buildRoutes()
  .slice()
  .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
  .map((r) => {
    const w: string[] = [...who[r.auth]];
    if (r.page) for (const i of [2, 3]) if (w[i].startsWith('✓')) w[i] = `🔒 ${r.page}`;
    if (r.pageIf) for (const i of [2, 3]) if (w[i].startsWith('✓')) w[i] = `✓ (🔒 ${r.pageIf.page}: ${r.pageIf.note})`;
    return `| \`${r.method}\` | \`${r.path}\` | ${w.join(' | ')} | ${r.summary} |`;
  });
const md = `# Security matrix (generated)

Generated from \`web/server/routes\` by \`npm run docs:security-matrix\` — do not edit by hand.
🔒 = also needs a valid unlock session for that page when its lock is ON (otherwise **423**, no data). Four locks:
contacts, records (Achievements), fees and settings (the whole Settings page and every settings API, incl. accounts).
"✓ approver" = only an Admin a Super Admin chose as an attendance approver (Super Admins always approve).
A coach-only account writes nothing but its own work (Finish class, withdraw, class-log students, own profile / password).
Checked offline by \`scripts/security-offline.ts\` and live by \`scripts/test-security.ts\`.

| Method | Path | Signed out | Coach | Admin | Super Admin | What |
|---|---|---|---|---|---|---|
${rows.join('\n')}
`;
fs.writeFileSync(path.resolve('../docs/SECURITY_MATRIX.md'), md);
console.log(`docs/SECURITY_MATRIX.md: ${rows.length} routes`);
