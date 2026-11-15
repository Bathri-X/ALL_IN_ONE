/**
 * Starts a throw-away PostgreSQL (PGlite) with every Clevermate migration applied, on a local TCP port,
 * for tests that need a real Postgres wire connection (e.g. the scheduler's Postgres mode):
 *   npx tsx scripts/db/serve.ts [port]          (default 55432; Ctrl+C to stop)
 *   SCHEDULER_TEST_PG_URL=postgresql://postgres@127.0.0.1:55432/postgres python -m pytest …
 * Data lives in memory only and disappears when the process stops.
 */
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createTestDb } from './harness';

const port = Number(process.argv[2] || 55432);
const t = await createTestDb();
const server = new PGLiteSocketServer({ db: t.db, port, host: '127.0.0.1', maxConnections: 20 });
await server.start();
console.log(`PGlite with Clevermate migrations listening on postgresql://postgres@127.0.0.1:${port}/postgres`);
process.on('SIGINT', async () => {
  await server.stop();
  await t.close();
  process.exit(0);
});
