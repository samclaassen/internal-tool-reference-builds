'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../src/app');

// Start an app on a random port with a fresh temp database (seeded on open).
async function startApp(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-test-'));
  const server = createServer({ dbPath: path.join(dir, 'test.db'), uploadDir: path.join(dir, 'uploads'), dev: true, ...opts });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';

  async function request(method, url, form, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    let body;
    if (form instanceof FormData) body = form;
    else if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      // Objects, arrays of [key, value] pairs (for repeated keys) or URLSearchParams.
      body = (form instanceof URLSearchParams ? form : new URLSearchParams(form)).toString();
    }
    const res = await fetch(base + url, { method, headers, body, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) {
      const m = /tm_pid=([^;]*)/.exec(set);
      cookie = m && m[1] ? `tm_pid=${m[1]}` : '';
    }
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), headers: res.headers, text };
  }

  const app = {
    base,
    ctx: server.ctx,
    get: (url) => request('GET', url),
    post: (url, form, headers) => request('POST', url, form, headers),
    async signInAs(personId) {
      const r = await request('POST', '/dev/sign-in-as', { person_id: personId });
      if (r.status !== 303) throw new Error(`sign in as ${personId} failed: ${r.status}`);
      return r;
    },
    // GET following one redirect (after a POST).
    async follow(r) {
      return r.location ? request('GET', r.location) : r;
    },
    clearCookie() { cookie = ''; },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      server.ctx.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
  return app;
}

// Pull the inner text of the first element carrying data-testid="id".
function byTestId(html, id) {
  const re = new RegExp(`data-testid="${id}"[^>]*>([\\s\\S]*?)<\\/`, 'm');
  const m = re.exec(html);
  return m ? m[1].replace(/<[^>]+>/g, '').trim() : null;
}

function hasTestId(html, id) {
  return html.includes(`data-testid="${id}"`);
}

// The opening tag of the element with the given data-testid (to read data-* attributes).
function tagOf(html, id) {
  const re = new RegExp(`<[^>]*data-testid="${id}"[^>]*>`);
  const m = re.exec(html);
  return m ? m[0] : null;
}

function attr(tag, name) {
  const m = new RegExp(`${name}="([^"]*)"`).exec(tag || '');
  return m ? m[1] : null;
}

module.exports = { startApp, byTestId, hasTestId, tagOf, attr };
