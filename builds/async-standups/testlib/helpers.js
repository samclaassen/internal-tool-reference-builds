'use strict';
// Test helpers: start the app on a random port with its own temporary database.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');

// Extra options go to createApp (fetchImpl, emailSender, cronSecret, ...).
// Tests never post to real Slack: the default fetchImpl refuses any request.
async function startApp({ production = false, ...options } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'standups-test-'));
  const app = createApp({
    dbPath: path.join(dir, 'test.db'), production, seedIfEmpty: true, quiet: true,
    fetchImpl: async () => { throw new Error('network disabled in tests'); },
    ...options,
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return {
    app, base,
    async close() {
      await new Promise((r) => app.server.close(r));
      app.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// A browser-like client with a cookie jar. Form posts use urlencoded bodies.
function client(base) {
  const jar = {};
  const cookieHeader = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  function store(res) {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim(); const v = pair.slice(i + 1).trim();
      if (attrs.some((a) => /max-age=0/i.test(a)) || v === '') delete jar[k]; else jar[k] = v;
    }
  }
  async function request(method, url, { form, json, accept } = {}) {
    const headers = { cookie: cookieHeader() };
    let body;
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) for (const x of [].concat(v)) p.append(k, x);
      body = p.toString();
    }
    if (json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
    if (accept) headers.accept = accept;
    const res = await fetch(base + url, { method, headers, body, redirect: 'manual' });
    store(res);
    const text = await res.text();
    let data = null;
    if ((res.headers.get('content-type') || '').includes('json')) data = JSON.parse(text);
    return { status: res.status, text, data, location: res.headers.get('location') };
  }
  return {
    jar,
    get: (url, opts) => request('GET', url, opts),
    post: (url, opts) => request('POST', url, opts),
    async signInAs(email) {
      const r = await request('POST', '/dev/sign-in-as', { form: { email } });
      return r;
    },
    // GET that follows redirects (for pages).
    async page(url) {
      let r = await request('GET', url);
      let hops = 0;
      while (r.status === 303 && hops++ < 5) r = await request('GET', r.location);
      return r;
    },
  };
}

module.exports = { startApp, client };
