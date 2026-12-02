/**
 * Next.js App Router: one catch-all route file.
 *
 *   // app/api/submit/bulk/[[...id]]/route.ts
 *   import { nextRoute } from '@profullstack/bulk-submit/next';
 *   import { bulk } from '@/lib/bulk';
 *   export const runtime = 'nodejs';
 *   export const dynamic = 'force-dynamic';
 *   export const { GET, POST } = nextRoute(bulk);
 */
import { createHandler } from './http.js';

export function nextRoute(bulk, opts = {}) {
  const handle = createHandler(bulk, opts);
  const route = async (request) => (await handle(request)) ?? new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  return { GET: route, POST: route };
}

export { createHandler };
