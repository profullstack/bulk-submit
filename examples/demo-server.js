// A runnable demo: an in-memory "directory" on http://127.0.0.1:$PORT/api/submit/bulk (default 8799)
//   node examples/demo-server.js        (real fetch, reputation, screenshots and AI)
//   FAKE_AI=1 node examples/demo-server.js
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createBulkSubmit } from '../src/index.js';
import { fetchHandler } from '../src/hono.js';

const port = Number(process.env.PORT ?? 8799);
const listed = new Map();
const bulk = createBulkSubmit({
  adapter: {
    name: 'demo.directory',
    categories: () => ['Developer Tools', 'Documentation', 'News & Media', 'Community', 'Reference', 'Games', 'Shopping'],
    exists: async (origin) => listed.has(origin),
    upsert: async (r) => {
      listed.set(r.origin, r);
      return { url: `http://127.0.0.1:${port}/sites/${r.host}` };
    },
  },
  // The guided page is at /api/submit/bulk/guided. BADGE_URL=https://www.iana.org/ makes example.com pass the badge check.
  badge: { url: process.env.BADGE_URL ?? 'https://demo.directory/' },
  ai: process.env.FAKE_AI ? { generateObject: async (req) => ({ object: req.schema({ short: 'Demo.', long: 'Demo listing.', category: 'Reference', tags: ['demo'], quality: 60, spam: false }), provider: 'fake', model: 'fake' }) } : undefined,
});
const handle = fetchHandler(bulk);

createServer(async (req, res) => {
  const url = `http://${req.headers.host}${req.url}`;
  const body = req.method === 'POST' ? Readable.toWeb(req) : undefined;
  const response = await handle(new Request(url, { method: req.method, headers: req.headers, body, duplex: 'half' }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) Readable.fromWeb(response.body).pipe(res);
  else res.end();
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/api/submit/bulk`));
