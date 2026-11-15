/** Writes docs/SECURITY_MATRIX.md from the route registry: npm run docs:security-matrix */
import fs from 'node:fs';
import path from 'node:path';
import { buildRoutes } from '../server/routes';

const who = { public: ['✓', '✓', '✓', '✓'], user: ['—', '✓', '✓', '✓'], staff: ['—', '—', '✓', '✓'], super_admin: ['—', '—', '—', '✓'] } as const;
const rows = buildRoutes()
  .slice()
  .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
  .map((r) => {
    const w: string[] = [...who[r.auth]];
    if (r.page) for (const i of [2, 3]) if (w[i] === '✓') w[i] = `🔒 ${r.page}`;
    return `| \`${r.method}\` | \`${r.path}\` | ${w.join(' | ')} | ${r.summary} |`;
  });
const md = `# Security matrix (generated)

Generated from \`web/server/routes\` by \`npm run docs:security-matrix\` — do not edit by hand.
🔒 = also needs a valid unlock session for that page when its lock is ON (otherwise **423**, no data).
Checked offline by \`scripts/security-offline.ts\` and live by \`scripts/test-security.ts\`.

| Method | Path | Signed out | Coach | Admin | Super Admin | What |
|---|---|---|---|---|---|---|
${rows.join('\n')}
`;
fs.writeFileSync(path.resolve('../docs/SECURITY_MATRIX.md'), md);
console.log(`docs/SECURITY_MATRIX.md: ${rows.length} routes`);
