import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { localToUtc } from '../src/time.js';

// The spec's own "today": Thursday, October 15, 2026 (section 14).
export const SPEC_TODAY = () => localToUtc('2026-10-15', '12:00', 'America/New_York');

export async function startApp({ env = { NODE_ENV: 'development' }, realNow = SPEC_TODAY } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shift-test-'));
  const app = createApp({ dbPath: join(dir, 'test.db'), env, realNow });
  const server = http.createServer((req, res) => app.handler(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    app,
    db: app.db,
    base,
    async stop() {
      await new Promise((r) => server.close(r));
      app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// A browser-like client with a cookie jar. Follows redirects on request.
export function client(base) {
  const jar = new Map();
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const store = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (attrs.some((a) => /max-age=0/i.test(a.trim())) || v === '') jar.delete(k);
      else jar.set(k, v);
    }
  };
  async function request(method, path, form, { follow = true, headers = {} } = {}) {
    let url = base + path;
    let body;
    const h = { ...headers };
    if (form) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) {
        if (Array.isArray(v)) v.forEach((x) => params.append(k, x));
        else if (v !== undefined && v !== null) params.append(k, v);
      }
      body = params.toString();
      h['content-type'] = 'application/x-www-form-urlencoded';
    }
    for (let i = 0; i < 5; i++) {
      const res = await fetch(url, { method, body, headers: { ...h, cookie: cookieHeader() }, redirect: 'manual' });
      store(res);
      if (follow && res.status >= 300 && res.status < 400) {
        url = new URL(res.headers.get('location'), url).toString();
        method = 'GET';
        body = undefined;
        delete h['content-type'];
        continue;
      }
      const text = await res.text();
      return { status: res.status, text, headers: res.headers, url };
    }
    throw new Error('too many redirects');
  }
  return {
    jar,
    get: (path, opts) => request('GET', path, null, opts),
    post: (path, form = {}, opts) => request('POST', path, form, opts),
    async signIn(email) {
      return request('POST', '/signin', { email });
    },
  };
}

export function textOf(htmlStr) {
  return htmlStr.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
}

// The text shown in the flash message, if any.
export function flashOf(htmlStr) {
  const m = /class="flash [^"]*"[^>]*>([^<]*)</.exec(htmlStr);
  return m ? textOf(m[1]).trim() : null;
}
