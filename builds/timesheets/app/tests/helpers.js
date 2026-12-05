'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');

function tempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timesheets-test-'));
  return path.join(dir, 'test.db');
}

/** Start the app on a random port with a fresh database. */
async function startApp(options = {}) {
  const app = createApp({ dbPath: tempDbPath(), env: 'development', ...options });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  async function request(method, urlPath, { cookie, form, json, headers = {} } = {}) {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    let body;
    if (form) {
      h['content-type'] = 'application/x-www-form-urlencoded';
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) for (const one of [].concat(v)) params.append(k, one);
      body = params.toString();
    } else if (json) {
      h['content-type'] = 'application/json';
      h.accept = 'application/json';
      body = JSON.stringify(json);
    }
    const res = await fetch(base + urlPath, { method, headers: h, body, redirect: 'manual' });
    const text = await res.text();
    return { status: res.status, text, headers: res.headers, location: res.headers.get('location'),
      json: () => JSON.parse(text) };
  }

  async function login(personId) {
    const res = await request('POST', '/dev/login', { form: { person_id: personId } });
    if (res.status !== 303) throw new Error(`login failed for ${personId}: ${res.status}`);
    return res.headers.get('set-cookie').split(';')[0];
  }

  async function close() {
    await new Promise((resolve) => app.server.close(resolve));
    app.db.close();
  }

  return { app, base, request, login, close, db: app.db };
}

/** Text of the error banner on a page, unescaped. */
function alertText(html) {
  const m = /role="alert">([^<]*)</.exec(html);
  return m ? m[1].replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null;
}

module.exports = { startApp, tempDbPath, alertText };
