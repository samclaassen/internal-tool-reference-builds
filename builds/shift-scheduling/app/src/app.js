import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb, getSettings, getDevState, newId, newToken, logEvent } from './db.js';
import { now, nowIso, setOffsetMs, setClockEnabled, getOffsetMs } from './clock.js';
import { loadSeed } from './seed.js';
import { html, raw, options } from './html.js';
import { fmtInstant, fmtDate, addDays } from './time.js';
import { normalizeEmail, isEmail } from './rules.js';

import * as authRoutes from './routes/auth.js';
import * as peopleRoutes from './routes/people.js';
import * as availabilityRoutes from './routes/availability.js';
import * as timeOffRoutes from './routes/timeoff.js';
import * as templateRoutes from './routes/templates.js';
import * as adminRoutes from './routes/admin.js';
import * as devRoutes from './routes/dev.js';
import * as scheduleRoutes from './routes/schedule.js';
import * as requestRoutes from './routes/requests.js';
import * as exportRoutes from './routes/export.js';

const here = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(join(here, '..', 'public', 'app.css'), 'utf8');

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* ignore malformed cookie */
    }
  }
  return out;
}

function cookie(name, value, { maxAge, httpOnly = true } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=/; SameSite=Lax`;
  if (httpOnly) c += '; HttpOnly';
  if (maxAge !== undefined) c += `; Max-Age=${maxAge}`;
  return c;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 200_000) throw new HttpError(413, 'Request too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function compile(pattern) {
  const keys = [];
  const re = pattern.replace(/:([a-z_]+)/g, (_, k) => {
    keys.push(k);
    return '([^/]+)';
  });
  return { re: new RegExp(`^${re}$`), keys };
}

const NAV_MANAGER = [
  ['/schedule', 'Schedule'],
  ['/requests', 'Requests'],
  ['/my-shifts', 'My shifts'],
  ['/people', 'People'],
  ['/availability', 'Availability'],
  ['/time-off', 'Time off'],
  ['/templates', 'Templates'],
  ['/settings', 'Settings'],
  ['/outbox', 'Outbox'],
  ['/events', 'Event log'],
];
const NAV_STAFF = [
  ['/', 'My shifts'],
  ['/schedule', 'Schedule'],
  ['/availability', 'Availability'],
  ['/time-off', 'Time off'],
  ['/calendar', 'Calendar'],
];

export function createApp({ dbPath = ':memory:', env = process.env, realNow } = {}) {
  const isDev = env.NODE_ENV !== 'production';
  setClockEnabled(isDev);
  const db = openDb(dbPath);

  if (!getSettings(db)) {
    if (isDev) {
      loadSeed(db, realNow ? realNow() : new Date());
    } else {
      // Production first run: an empty location plus an optional first manager.
      db.prepare("INSERT INTO settings (id, location_name, time_zone, min_rest_minutes) VALUES (1, 'My location', 'America/New_York', 600)").run();
      const email = normalizeEmail(env.BOOTSTRAP_MANAGER_EMAIL);
      if (email && isEmail(email)) {
        db.prepare(`INSERT INTO person (id, name, email, phone, is_manager, active, wage_cents, max_weekly_minutes, calendar_token)
          VALUES (?, ?, ?, NULL, 1, 1, 0, 2400, ?)`).run(newId('per'), env.BOOTSTRAP_MANAGER_NAME || 'Manager', email, newToken());
      }
    }
  } else if (isDev) {
    setOffsetMs(Number(getDevState(db, 'clock_offset_ms', '0')));
  }

  const routes = [];
  const route = (method, pattern, access, fn) => routes.push({ method, ...compile(pattern), access, fn });
  const seedDate = realNow || (() => new Date());
  const api = { route, HttpError, seedDate };
  for (const mod of [authRoutes, peopleRoutes, availabilityRoutes, timeOffRoutes, templateRoutes, adminRoutes, scheduleRoutes, requestRoutes, exportRoutes]) mod.register(api);
  if (isDev) devRoutes.register(api);

  function layout(ctx, title, body, status = 200) {
    const settings = ctx.settings;
    const p = ctx.person;
    const nav = p ? (p.is_manager ? NAV_MANAGER : NAV_STAFF) : [];
    const path = ctx.url.pathname;
    const pendingCount = p && p.is_manager ? requestRoutes.pendingManagerCount(db) : 0;
    const isActive = (href) => (href === '/' ? path === '/' || path.startsWith('/my/')
      : path === href || path.startsWith(`${href}/`) || (href === '/schedule' && ((path === '/' && p?.is_manager) || path.startsWith('/shifts'))) || (href === '/my-shifts' && path.startsWith('/my/')));
    const flash = ctx.flash
      ? html`<div class="flash ${ctx.flash.type === 'error' ? 'error' : 'ok'}" role="${ctx.flash.type === 'error' ? 'alert' : 'status'}">${ctx.flash.msg}</div>`
      : '';
    const page = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${settings?.location_name || 'Shift Scheduling'}</title>
<link rel="stylesheet" href="/static/app.css">
</head>
<body>
${isDev ? devBar(ctx) : ''}
<header class="top"><div class="inner">
  <a class="brand" href="/">${settings?.location_name || 'Shift Scheduling'}</a>
  <nav aria-label="Main">${nav.map(([href, label]) => html`<a href="${href}"${isActive(href) ? raw(' class="active" aria-current="page"') : ''}>${label}${href === '/requests' && pendingCount ? html` <span class="badge warn">${pendingCount}</span>` : ''}</a>`)}</nav>
  ${p ? html`<div class="who"><span>${p.name}${p.is_manager ? html` <span class="badge info">Manager</span>` : ''}</span>
    <form method="post" action="/signout"><button class="small secondary" type="submit">Sign out</button></form></div>` : ''}
</div></header>
<main${ctx.wide ? raw(' class="wide"') : ''}>
${flash}
${body}
</main>
</body>
</html>`;
    ctx.send(status, String(page), { 'content-type': 'text/html; charset=utf-8' });
  }

  function devBar(ctx) {
    const tz = ctx.settings?.time_zone || 'America/New_York';
    const people = db.prepare('SELECT id, name, active, is_manager FROM person ORDER BY is_manager DESC, name').all();
    const back = ctx.url.pathname.startsWith('/dev/') ? '/' : ctx.url.pathname + ctx.url.search;
    const offsetMin = Math.round(getOffsetMs() / 60000);
    const anchor = getDevState(db, 'seed_current_monday');
    const seedMap = anchor
      ? html`<div class="seedmap">Seed dates: the spec's published week of Oct 12 is the week of <b>${fmtDate(anchor)}</b>; its draft week of Oct 19 is the week of <b>${fmtDate(addDays(anchor, 7))}</b> (spec Oct 19 = ${fmtDate(addDays(anchor, 7))}, Oct 24 to 25 = ${fmtDate(addDays(anchor, 12))} to ${fmtDate(addDays(anchor, 13))}, Nov 2 = ${fmtDate(addDays(anchor, 21))}).</div>`
      : '';
    return html`<div class="devbar" role="region" aria-label="Development controls"><div class="dev-inner">
  <strong class="tag">DEVELOPMENT</strong>
  <span>Clock: <b>${fmtInstant(now().toISOString(), tz)}</b> <span class="small">(${tz}; offset ${offsetMin >= 0 ? '+' : ''}${offsetMin} min)</span></span>
  <form method="post" action="/dev/sign-in-as">
    <input type="hidden" name="back" value="${back}">
    <label class="inline" for="dev-person" style="margin:0">Sign in as</label>
    <select id="dev-person" name="person_id">${options(people.map((x) => [x.id, `${x.name}${x.is_manager ? ' (manager)' : ''}${x.active ? '' : ' (inactive)'}`]), ctx.person?.id)}</select>
    <button type="submit">Go</button>
  </form>
  <form method="post" action="/dev/clock">
    <input type="hidden" name="back" value="${back}">
    <label class="inline" for="dev-amount" style="margin:0">Move clock forward</label>
    <input id="dev-amount" type="number" name="amount" min="1" max="10000" value="1" style="width:4.5rem">
    <select name="unit" aria-label="Unit">${options([['minutes', 'minutes'], ['hours', 'hours'], ['days', 'days'], ['weeks', 'weeks']], 'hours')}</select>
    <button type="submit">Forward</button>
  </form>
  <form method="post" action="/dev/run-job">
    <input type="hidden" name="back" value="${back}">
    <input type="hidden" name="job" value="retry-notifications">
    <button type="submit" title="Hourly job: retry failed emails">Run job now: retry emails</button>
  </form>
  <form method="post" action="/dev/reset" onsubmit="return confirm('Reset all data to the seed and set the clock to Thursday 09:00?')">
    <input type="hidden" name="back" value="${back}">
    <button type="submit">Reset to seed data</button>
  </form>
  ${seedMap}
</div></div>`;
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const cookies = parseCookies(req.headers.cookie);
    const setCookies = [];
    let sent = false;

    const ctx = {
      db,
      req,
      url,
      isDev,
      env,
      params: {},
      form: new URLSearchParams(),
      settings: getSettings(db),
      person: null,
      flash: null,
      setCookie: (c) => setCookies.push(c),
      send(status, body, headers = {}) {
        if (sent) return;
        sent = true;
        const h = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers };
        if (setCookies.length) h['set-cookie'] = setCookies;
        res.writeHead(status, h);
        res.end(body);
      },
      redirect(location, flash) {
        if (flash) setCookies.push(cookie('flash', Buffer.from(JSON.stringify(flash)).toString('base64url')));
        ctx.send(303, '', { location });
      },
      json(obj, status = 200) {
        ctx.send(status, JSON.stringify(obj, null, 2), { 'content-type': 'application/json; charset=utf-8' });
      },
      page(title, body, status) {
        layout(ctx, title, body, status);
      },
      fail(status, message) {
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/jobs/')) return ctx.json({ error: message }, status);
        const titles = { 403: 'Not allowed', 404: 'Not found', 400: 'Bad request', 413: 'Too large' };
        layout(ctx, titles[status] || 'Error', html`<h1>${titles[status] || 'Error'}</h1><p>${message}</p><p><a href="/">Back to home</a></p>`, status);
      },
      tz: null,
    };
    ctx.tz = ctx.settings?.time_zone || 'America/New_York';

    try {
      if (url.pathname === '/static/app.css') {
        return ctx.send(200, CSS, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'max-age=300' });
      }

      // Flash message (one-shot cookie).
      if (cookies.flash) {
        try {
          ctx.flash = JSON.parse(Buffer.from(cookies.flash, 'base64url').toString('utf8'));
        } catch {
          /* ignore */
        }
        setCookies.push(cookie('flash', '', { maxAge: 0 }));
      }

      // Session: the signed-in email must belong to an active Person.
      ctx.signedOutReason = null;
      if (cookies.sid) {
        const session = db.prepare('SELECT * FROM session WHERE id = ?').get(cookies.sid);
        const person = session ? db.prepare('SELECT * FROM person WHERE id = ?').get(session.person_id) : null;
        if (person && person.active) {
          ctx.person = person;
          ctx.sessionId = session.id;
        } else if (session) {
          db.prepare('DELETE FROM session WHERE id = ?').run(session.id);
          setCookies.push(cookie('sid', '', { maxAge: 0 }));
          if (person && !person.active) ctx.signedOutReason = 'inactive';
        }
      }
      ctx.startSession = (personId) => {
        const sid = newToken();
        db.prepare('INSERT INTO session (id, person_id, created_at) VALUES (?, ?, ?)').run(sid, personId, new Date().toISOString());
        setCookies.push(cookie('sid', sid, { maxAge: 60 * 60 * 24 * 30 }));
      };
      ctx.endSession = () => {
        if (cookies.sid) db.prepare('DELETE FROM session WHERE id = ?').run(cookies.sid);
        setCookies.push(cookie('sid', '', { maxAge: 0 }));
      };

      const method = req.method === 'HEAD' ? 'GET' : req.method;
      let match = null;
      let pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== method) continue;
        match = r;
        r.keys.forEach((k, i) => {
          ctx.params[k] = decodeURIComponent(m[i + 1]);
        });
        break;
      }
      if (!match) return ctx.fail(pathMatched ? 405 : 404, pathMatched ? 'Method not allowed.' : 'Not found.');

      if (method === 'POST') {
        // Cross-site form posts are refused (cookies are also SameSite=Lax).
        const origin = req.headers.origin;
        if (origin && origin !== 'null') {
          let host = '';
          try {
            host = new URL(origin).host;
          } catch {
            /* ignore */
          }
          if (host !== req.headers.host) throw new HttpError(403, 'Cross-site request refused.');
        }
        const body = await readBody(req);
        ctx.form = new URLSearchParams(body);
      }

      if (match.access !== 'public') {
        if (!ctx.person) {
          if (url.pathname.startsWith('/api/')) return ctx.json({ error: 'Sign in first.' }, 401);
          if (ctx.signedOutReason === 'inactive') {
            return ctx.redirect('/signin', { type: 'error', msg: 'Ask your manager to add you.' });
          }
          return ctx.redirect('/signin');
        }
        if (match.access === 'manager' && !ctx.person.is_manager) {
          return ctx.fail(403, 'This is for managers only.');
        }
      }

      await match.fn(ctx);
      if (!sent) ctx.fail(500, 'No response.');
    } catch (e) {
      if (e instanceof HttpError) return ctx.fail(e.status, e.message);
      console.error(e);
      if (!sent) ctx.fail(500, 'Something went wrong.');
    }
  }

  return { handler, db, isDev, close: () => db.close() };
}

export { logEvent, nowIso };
