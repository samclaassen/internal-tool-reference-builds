// Shared helpers for tests that run against the real HTTP server.
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createClock } from '../src/clock.js';
import { createApp } from '../src/app.js';

export async function start({ dev = true, inboundSecret = 'dev-inbound-secret' } = {}) {
  const db = openDb(':memory:');
  const clock = createClock(db);
  const handler = createApp({ db, clock, dev, inboundSecret, quiet: true });
  const server = createServer((req, res) => handler(req, res));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, clock, server, base };
}

// A tiny browser: keeps cookies; follow() follows one redirect with GET.
export function browser(base) {
  const jar = new Map();
  async function req(method, path, { form, json, accept, headers: extra = {}, raw } = {}) {
    const headers = { ...extra };
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let body;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    if (json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
    if (raw !== undefined) body = raw;
    if (accept) headers.accept = accept;
    const res = await fetch(base + path, { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (/Max-Age=0/.test(c)) jar.delete(k); else jar.set(k, v);
    }
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), headers: res.headers, text, json: () => JSON.parse(text) };
  }
  const b = {
    get: (p, o) => req('GET', p, o),
    post: (p, o) => req('POST', p, o),
    signInAs: (email) => req('POST', '/dev/sign-in-as', { form: { person_id: email, back: '/' } }),
    // POST a form and follow the redirect, returning the page it lands on.
    async submit(p, form) {
      const r = await req('POST', p, { form });
      if (r.status !== 303) return r;
      return req('GET', r.location);
    },
  };
  return b;
}

export const grab = (html, re) => [...html.matchAll(re)].map((m) => m[1]);
export const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

// The feedback cards on an inbox page: [{ id, state, customer, mrr, source, sender, quote, theme }].
export function cards(html) {
  return html.split('<article class="card fb"').slice(1).map((chunk) => {
    const one = (re) => { const m = chunk.match(re); return m ? unescape(m[1].trim()) : null; };
    return {
      id: one(/data-feedback="([^"]+)"/),
      state: one(/data-state="([^"]+)"/),
      customer: one(/data-customer>([^<]+)</),
      mrr: one(/data-mrr>([^<]+)</),
      source: one(/data-source>([^<]+)</),
      sender: one(/data-sender>([^<]+)</),
      quote: one(/data-quote>([^<]*)</),
      theme: one(/data-theme>([^<]+)</),
    };
  });
}

export function flash(html) {
  const m = html.match(/<div class="flash (ok|err)" role="status">([^<]*)<\/div>/);
  return m ? { type: m[1], message: unescape(m[2]) } : null;
}
