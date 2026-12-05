// Test helpers: start the app on a random port with a temporary database, and a tiny browser-like client.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

export async function startApp(env = {}, deps = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-test-'));
  const config = loadConfig({ DATABASE_PATH: join(dir, 'kb.sqlite'), NODE_ENV: 'development', ...env });
  const app = createApp(config, deps);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return {
    ...app,
    base,
    client: () => new Client(base),
    async stop() {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }

  async request(method, path, { form, json, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    let body;
    if (form) {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) {
        for (const item of [].concat(v)) p.append(k, item);
      }
      body = p.toString();
      h['content-type'] = 'application/x-www-form-urlencoded';
    }
    if (json) {
      body = JSON.stringify(json);
      h['content-type'] = 'application/json';
    }
    const res = await fetch(this.base + path, { method, headers: h, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (attrs.some((a) => /max-age=0/i.test(a)) || v === '') this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
  }

  get(path, opts) { return this.request('GET', path, opts); }
  post(path, form, opts = {}) { return this.request('POST', path, { form, ...opts }); }

  /** GET following redirects (like a browser after a form post). */
  async follow(res) {
    let r = res;
    for (let i = 0; i < 5 && r.status === 303; i++) r = await this.get(r.location);
    return r;
  }

  async signInAs(email) {
    const r = await this.post('/dev/sign-in', { email, back: '/' });
    if (r.status !== 303) throw new Error(`sign-in failed: ${r.status}`);
    return r;
  }
}

/** Text content of HTML (tags stripped, entities decoded, whitespace collapsed). */
export function textOf(htmlStr) {
  return htmlStr
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** The text of the table row whose data-* attribute equals value. */
export function rowText(htmlStr, attr, value) {
  const re = new RegExp(`<tr data-${attr}="${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '&amp;')}">([\\s\\S]*?)</tr>`);
  const m = re.exec(htmlStr);
  return m ? textOf(m[1]) : null;
}
