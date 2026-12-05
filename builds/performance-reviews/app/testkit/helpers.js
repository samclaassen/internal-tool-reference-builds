'use strict';
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createApp } = require('../lib/app');

function tempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-reviews-test-'));
  return path.join(dir, 'test.db');
}

// A fresh app with the seed loaded (development mode).
function freshApp(env = {}) {
  const dbPath = tempDbPath();
  const app = createApp({ dbPath, env: { NODE_ENV: 'development', ...env } });
  const close = app.close;
  app.close = () => { close(); fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }); };
  return app;
}

async function startServer(env = {}) {
  const app = freshApp(env);
  const server = http.createServer((req, res) => app.handle(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    app, base,
    async stop() { await new Promise((r) => server.close(r)); app.close(); },
    client() { return new Client(base); },
  };
}

class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  cookieHeader() { return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (/Max-Age=0/i.test(c) || v === '') delete this.cookies[k]; else this.cookies[k] = v;
    }
  }
  async get(p, headers = {}) {
    const res = await fetch(this.base + p, { redirect: 'manual', headers: { cookie: this.cookieHeader(), ...headers } });
    this.store(res);
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  }
  async post(p, fields = {}, headers = {}) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) body.append(k, v);
    const res = await fetch(this.base + p, { method: 'POST', redirect: 'manual', body, headers: { cookie: this.cookieHeader(), 'content-type': 'application/x-www-form-urlencoded', ...headers } });
    this.store(res);
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  }
  async login(first) { return this.post('/dev/login', { email: `${first}@pinecrest.example` }); }
}

// Visible text of an HTML page (no tags, no CSS).
function textOf(html) {
  return html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ')
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}
function alertText(html) {
  const m = /<div role="alert"[^>]*>([\s\S]*?)<\/div>/.exec(html);
  return m ? textOf(m[1]).trim() : null;
}

module.exports = { tempDbPath, freshApp, startServer, textOf, alertText };
