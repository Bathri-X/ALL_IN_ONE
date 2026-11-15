// Runs in front of /api/* on Netlify's edge. Netlify's Node runtime crashes (and prints its own
// stack trace) when a GET/HEAD request carries a body, before our function code runs, so such
// malformed requests are refused here with a plain JSON error instead.
export default async (req: Request): Promise<Response | undefined> => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    const length = req.headers.get('content-length');
    if ((length && length !== '0') || req.headers.has('transfer-encoding')) {
      return new Response(JSON.stringify({ success: false, error: 'Invalid request.' }), {
        status: 400,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
  }
  return undefined; // continue to the API function
};

export const config = { path: '/api/*' };
