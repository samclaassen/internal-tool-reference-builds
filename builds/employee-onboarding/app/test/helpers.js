import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, loadConfig } from '../src/app.js';

// Real "now" used by most tests: noon in New York on Tue Oct 13, 2026 (the blueprint's example seed day).
export const OCT_13_NOON = Date.parse('2026-10-13T16:00:00Z');

export async function startApp({ env = {}, realNow = () => OCT_13_NOON } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eo-test-'));
  const config = loadConfig({ DATABASE_PATH: path.join(dir, 'test.db'), NODE_ENV: 'test', ...env });
  const app = createApp(config, { realNow });
  const server = http.createServer((req, res) => app.handle(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    app,
    db: app.db,
    base,
    client: (headers) => makeClient(base, headers),
    async close() {
      await new Promise((resolve) => server.close(resolve));
      app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function makeClient(base, defaultHeaders = {}) {
  const cookies = {};
  async function request(method, urlPath, form, headers = {}) {
    const h = { ...defaultHeaders, ...headers };
    const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) h.cookie = cookie;
    if (form) h['content-type'] = 'application/x-www-form-urlencoded';
    const res = await fetch(base + urlPath, { method, redirect: 'manual', headers: h, body: form ? new URLSearchParams(form).toString() : undefined });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i);
      if (/Max-Age=0/i.test(c)) delete cookies[k];
      else cookies[k] = kv.slice(i + 1);
    }
    return { status: res.status, text: await res.text(), location: res.headers.get('location') };
  }
  return {
    cookies,
    get: (p, headers) => request('GET', p, null, headers),
    post: (p, form = {}, headers) => request('POST', p, form, headers),
    async signInAs(personId) {
      return request('POST', '/dev/sign-in', { person_id: personId });
    },
  };
}

/** Text content of the first element with class="alert", or null. */
export function alertText(htmlText) {
  const m = /<div class="alert"[^>]*>([\s\S]*?)<\/div>/.exec(htmlText);
  return m ? decode(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : null;
}

export function headerText(htmlText) {
  const m = /<header>([\s\S]*?)<\/header>/.exec(htmlText);
  return m ? decode(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '';
}

export function decode(s) {
  return s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
