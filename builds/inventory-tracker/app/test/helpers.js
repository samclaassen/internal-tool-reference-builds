// Test helpers: an isolated app (temporary database) and a tiny HTTP client with cookies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../src/app.js';

export function makeApp({ production = false, allowedDomain = 'brightside.example', mailTransport = null, mailLog = () => {}, cronSecret = 'test-secret' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-test-'));
  const app = createApp({
    port: 0,
    production,
    dbPath: path.join(dir, 'test.db'),
    uploadsDir: path.join(dir, 'uploads'),
    allowedDomain,
    googleClientId: '',
    googleClientSecret: '',
    appUrl: 'http://localhost',
    cronSecret,
    publicUrl: '',
    mailTransport,
    mailLog,
  });
  const cleanup = () => { app.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { app, dir, cleanup };
}

export async function startServer(opts) {
  const { app, cleanup } = makeApp(opts);
  const server = http.createServer((req, res) => app.handler(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    app, base,
    client: () => new Client(base),
    stop: async () => { await new Promise((r) => server.close(r)); cleanup(); },
  };
}

export class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  cookieHeader() { return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '); }
  async request(method, p, { form, multipart, headers = {} } = {}) {
    const init = { method, redirect: 'manual', headers: { ...headers } };
    if (Object.keys(this.cookies).length) init.headers.cookie = this.cookieHeader();
    if (form) {
      init.body = new URLSearchParams(form).toString();
      init.headers['content-type'] = 'application/x-www-form-urlencoded';
    } else if (multipart) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(multipart)) fd.append(k, v);
      init.body = fd;
    }
    const res = await fetch(this.base + p, init);
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (attrs.some((a) => /max-age=0/i.test(a.trim())) || value === '') delete this.cookies[name];
      else this.cookies[name] = value;
    }
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), text, headers: res.headers };
  }
  get(p, o) { return this.request('GET', p, o); }
  post(p, o) { return this.request('POST', p, o); }
  async signInAs(personId) {
    const r = await this.post('/dev/sign-in-as', { form: { person_id: personId, back: '/' } });
    if (r.status !== 303) throw new Error(`sign-in-as ${personId} failed: ${r.status}`);
    return r;
  }
}

/** The visible text inside <main>, with tags removed. */
export function mainText(htmlText) {
  const m = /<main[^>]*>([\s\S]*)<\/main>/.exec(htmlText);
  return (m ? m[1] : '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

export const ADMIN = { id: 'per_dana', role: 'admin', name: 'Dana Reyes' };
export const STAFF = { id: 'per_tom', role: 'staff', name: 'Tom Bell' };
export const MARCO = { id: 'per_marco', role: 'admin', name: 'Marco Silva' };
export const PRIYA = { id: 'per_priya', role: 'staff', name: 'Priya Shah' };
