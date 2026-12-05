'use strict';
// Shared helpers for end-to-end tests (a real server and a real SQLite file).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');

function text(html) {
  return html.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ');
}

async function start(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'okr-test-'));
  const emailLog = [];
  const app = createApp({ dbPath: path.join(dir, 'okr.db'), dev: true, sessionSecret: 'test-secret', emailLog: (l) => emailLog.push(l), ...opts });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const stop = () => new Promise((r) => app.server.close(() => { app.db.close(); fs.rmSync(dir, { recursive: true, force: true }); r(); }));
  return { app, base, stop, emailLog };
}

function client(base) {
  const jar = {};
  async function req(method, p, form) {
    const headers = { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
    let body;
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    const res = await fetch(base + p, { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i), v = pair.slice(i + 1);
      if (v === '' || /Max-Age=0/.test(c)) delete jar[k]; else jar[k] = v;
    }
    const html = await res.text();
    return { status: res.status, location: res.headers.get('location'), html, text: text(html), type: res.headers.get('content-type') };
  }
  return {
    get: (p) => req('GET', p),
    post: (p, form = {}) => req('POST', p, form),
    signInAs: (id) => req('POST', '/dev/sign-in-as', { person_id: id }),
  };
}

/** The text of one objective card on the home page. */
function card(pageHtml, objId) {
  const m = new RegExp(`<article class="card objective" aria-labelledby="obj-${objId}">([\\s\\S]*?)</article>`).exec(pageHtml);
  return m ? text(m[1]) : '';
}
/** The text of one key result row (home page or My check-ins). */
function krRow(pageHtml, krId) {
  const m = new RegExp(`<tr data-kr="${krId}">([\\s\\S]*?)</tr>`).exec(pageHtml);
  return m ? text(m[1]) : '';
}
/** The text of the element with this id (first closing tag of the same name). */
function byId(pageHtml, id) {
  const m = new RegExp(`<(\\w+)[^>]*id="${id}"[^>]*>([\\s\\S]*?)</\\1>`).exec(pageHtml);
  return m ? text(m[2]) : '';
}

module.exports = { text, start, client, card, krRow, byId };
