'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { zonedToUtc } = require('../src/clock');
const { makePng } = require('../src/png');

// Start an app on a random port with its own temp database, with the clock
// set to the spec's "today": Thursday, October 15, 2026, 10:00 New York time.
async function startApp({ production = false, at = [2026, 10, 15, 10, 0], ...opts } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insp-test-'));
  const app = createApp({ dbPath: path.join(dir, 'app.db'), photoDir: path.join(dir, 'photos'), production, ...opts });
  if (!production) {
    app.clock.setTo(zonedToUtc(...at, 'America/New_York'));
    app.resetToSeed();
  }
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return {
    app, base, dir,
    async stop() { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); },
    client() { return new Client(base); },
  };
}

class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  async req(method, p, { form, json, body, headers = {}, accept } = {}) {
    const h = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (accept) h.accept = accept;
    let b = body;
    if (form) { b = new URLSearchParams(form).toString(); h['content-type'] = 'application/x-www-form-urlencoded'; }
    if (json) { b = JSON.stringify(json); h['content-type'] = 'application/json'; }
    const res = await fetch(this.base + p, { method, headers: h, body: b, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const [k, v] = kv.split('=');
      if (k === 'insp_session') this.cookie = v ? `${k}=${v}` : '';
    }
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, location: res.headers.get('location'), text, json: data, headers: res.headers };
  }
  get(p, o) { return this.req('GET', p, o); }
  post(p, form, o = {}) { return this.req('POST', p, { form, ...o }); }
  // JSON-flavoured POST (form body, JSON response) like the page's fetch() saves.
  postJ(p, form) { return this.req('POST', p, { form, accept: 'application/json' }); }
  getJ(p) { return this.req('GET', p, { accept: 'application/json' }); }
  async login(email) { return this.post('/dev/login', { email }); }
  async upload(p, fields, file, { html = false } = {}) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    if (file) fd.append('photo', new Blob([file.data], { type: file.type || 'image/png' }), file.name || 'photo.png');
    return this.req('POST', p, { body: fd, accept: html ? undefined : 'application/json' });
  }
}

const tinyPng = () => makePng(8, 8, () => [200, 30, 30]);

module.exports = { startApp, Client, tinyPng };
