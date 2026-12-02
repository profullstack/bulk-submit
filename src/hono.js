/**
 * Hono: mount the bulk-submit routes on an existing app. No hono import here;
 * the app is the caller's.
 *
 *   import { mountHono } from '@profullstack/bulk-submit/hono';
 *   mountHono(app, bulk, { basePath: '/api/submit/bulk' });
 */
import { createHandler } from './http.js';

export function mountHono(app, bulk, opts = {}) {
  const base = (opts.basePath ?? '/api/submit/bulk').replace(/\/$/, '');
  const handle = createHandler(bulk, { ...opts, basePath: base });
  const route = async (c) => (await handle(c.req.raw)) ?? c.notFound();
  app.all(base, route);
  app.all(`${base}/*`, route);
  return app;
}

/** A standalone Hono-compatible fetch handler (Bun.serve, Deno.serve, Workers). */
export function fetchHandler(bulk, opts = {}) {
  const handle = createHandler(bulk, opts);
  return async (request) => (await handle(request)) ?? new Response('not found', { status: 404 });
}

export { createHandler };
