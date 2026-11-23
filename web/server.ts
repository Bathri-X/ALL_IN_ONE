import express from 'express';
import path from 'path';
import dotenv from 'dotenv';
import { handleApiRequest } from './server/apiCore';
import { securityHeaders } from './server/security';
import { inProcessKicker, setResyncKicker } from './server/core/resync';
import { gzipJson } from './server/core/compress';

dotenv.config();
// Fix round 1 (1.1): this server runs as long as it likes, so the re-sync queue is worked here, right after the answer.
setResyncKicker(inProcessKicker());

const isProduction = process.env.NODE_ENV === 'production';
const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);

app.disable('x-powered-by');
// Only trust X-Forwarded-For when explicitly deployed behind a reverse proxy.
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);

// Security headers on every response (CSP + HSTS in production only).
const headers = securityHeaders(isProduction);
app.use((_req, res, next) => {
  res.set(headers);
  next();
});

// Production: hidden files/folders (/.env, /.git/config, …) get a plain 404 instead of the app page.
// (Dev mode is excluded: Vite serves its own files from /node_modules/.vite and already denies /.env.)
if (isProduction) {
  app.use((req, res, next) => {
    if (/(^|\/)\.(?!well-known(\/|$))/.test(req.path)) return res.status(404).type('text/plain').send('Not found');
    return next();
  });
}

app.use(express.json({ limit: '1mb' }));

// No CORS middleware on purpose: the API is same-origin only, so browsers block other sites.
// Every /api/* route is served by the shared API core (same code as the Netlify function).
app.all(/^\/api\/.*/, async (req, res) => {
  const qIndex = req.originalUrl.indexOf('?');
  const result = await handleApiRequest({
    method: req.method,
    path: req.path,
    query: qIndex >= 0 ? req.originalUrl.slice(qIndex + 1) : '',
    authorization: req.headers.authorization,
    cookie: req.headers.cookie,
    userAgent: req.headers['user-agent'] || null,
    body: req.body,
    clientIp: req.ip || req.socket.remoteAddress || 'unknown',
  });
  res.status(result.status).set('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(result.headers || {})) res.setHeader(k, v);
  if (result.raw) {
    res.type(result.raw.contentType);
    if (result.raw.filename) res.setHeader('Content-Disposition', `attachment; filename="${result.raw.filename.replace(/"/g, '')}"`);
    res.send(typeof result.raw.data === 'string' ? result.raw.data : Buffer.from(result.raw.data));
    return;
  }
  // Same as the Netlify function: big JSON answers travel gzipped
  const out = gzipJson(JSON.stringify(result.body), req.headers['accept-encoding'] as string | undefined);
  res.setHeader('Vary', 'Accept-Encoding');
  res.type('application/json');
  if (out.gzip) res.setHeader('Content-Encoding', 'gzip');
  res.send(typeof out.body === 'string' ? out.body : Buffer.from(out.body));
});

// Malformed JSON bodies → clean 400 instead of a stack trace.
app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
    return res.status(400).json({ success: false, error: 'Invalid request body.' });
  }
  return next(err);
});

async function startServer() {
  if (!isProduction) {
    // Imported lazily so the production bundle never loads Vite.
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath, { index: false, dotfiles: 'deny' }));
    // SPA fallback: only for non-API routes
    app.get(/^(?!\/api).*$/, (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // No host argument → listens on IPv6 and IPv4, so http://localhost works whichever one the browser picks.
  app.listen(PORT, () => {
    console.log(`Clevermate running at http://localhost:${PORT} (${isProduction ? 'production' : 'development'})`);
  });
}

startServer();
