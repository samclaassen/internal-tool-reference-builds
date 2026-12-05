'use strict';
const http = require('node:http');
const { createApp } = require('../src/app');

function makeApp(opts = {}) {
  return createApp({ dbPath: ':memory:', quiet: true, ...opts });
}

const user = (app, id) => app.db.prepare('SELECT * FROM users WHERE id = ?').get(id);

// Start an HTTP server on a random port. Returns { app, base, close, client() }.
async function startServer(opts = {}) {
  const app = makeApp(opts);
  const server = http.createServer(app.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  app.port = server.address().port;
  const base = `http://127.0.0.1:${app.port}`;
  return {
    app, base,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
    client: () => new Client(base),
  };
}

// Minimal cookie-keeping HTTP client.
class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  store(res) {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim();
      const v = decodeURIComponent(pair.slice(i + 1));
      if (attrs.some((a) => /max-age=0/i.test(a.trim())) || v === '') delete this.cookies[k];
      else this.cookies[k] = v;
    }
  }
  header() { return Object.entries(this.cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; '); }
  async request(method, path, { form, json, headers = {} } = {}) {
    const h = { ...headers, cookie: this.header() };
    let body;
    if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    if (json) { h['content-type'] = 'application/json'; body = JSON.stringify(json); }
    const res = await fetch(this.base + path, { method, headers: h, body, redirect: 'manual' });
    this.store(res);
    const text = method === 'HEAD' ? '' : await res.text();
    return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
  }
  get(path) { return this.request('GET', path); }
  post(path, form) { return this.request('POST', path, { form }); }
  async signInAs(userId) {
    const r = await this.post('/admin/dev/sign-in-as', { user_id: userId, return_to: '/admin/links' });
    if (r.status !== 303) throw new Error(`sign-in-as failed: ${r.status}`);
    return r;
  }
  async csrf() {
    const r = await this.get('/admin/links');
    const m = /name="_csrf" value="([^"]+)"/.exec(r.text);
    if (!m) throw new Error('no csrf token on page');
    return m[1];
  }
}

module.exports = { makeApp, user, startServer };
