import http from 'node:http';
import fs from 'node:fs';
import { routes, PORT, page, send, json, currentUser } from './app.js';
import { UserError } from './lib/core.js';

// Later phases register their routes on import.
for (const f of ['phase2.js', 'phase3.js', 'phase4.js']) if (fs.existsSync(new URL('./routes/' + f, import.meta.url))) await import('./routes/' + f);
// ---------- server ----------
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://local');
    req.me = currentUser(req);
    for (const [method, re, handler] of routes) {
      const m = u.pathname.match(re);
      if (m && method === req.method) return await handler(req, res, m, u.searchParams);
    }
    page(res, req, { title: 'Not found', body: '<div class="err">Page not found.</div>' }, 404);
  } catch (e) {
    if (e instanceof UserError) return json(res, e.status, { error: e.message });
    console.error(e);
    if (!res.headersSent) send(res, 500, 'Something went wrong.');
  }
});
if (process.argv[1] && process.argv[1].endsWith('server.js')) server.listen(PORT, () => console.log(`Maintenance Requests on http://localhost:${PORT}`));
