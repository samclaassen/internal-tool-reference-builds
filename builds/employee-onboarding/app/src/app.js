import path from 'node:path';
import { openDb, getSettings, getState, setState, tx, newId } from './db.js';
import { createClock } from './clock.js';
import { loadSeed, SEED_TIME_ZONE } from './seed.js';
import { html, raw, alertBox, noticeBox, CSS } from './html.js';
import { HttpError, notFound, forbidden } from './errors.js';
import { checkPerson, checkEmail, createSession, sessionPersonId, deleteSession } from './auth.js';
import { formatDate, parseDate, parseTime } from './dates.js';
import { templateRoutes } from './routes/templates.js';
import { adminRoutes } from './routes/admin.js';
import { onboardingRoutes } from './routes/onboardings.js';
import { outboxRoutes } from './routes/outbox.js';
import { firstWeeksRoutes } from './routes/firstWeeks.js';
import { jobRoutes } from './routes/job.js';
import { exportRoutes } from './routes/exports.js';
import { describeRun, runJob } from './services/job.js';
import { firstWeeksIsHome, ownOnboarding, hasOtherOnboardingWork } from './services/firstWeeks.js';

export const PEOPLE_TEAM_ONLY = 'Only the people team can open this page.';
export const PEOPLE_TEAM_ONLY_ACTION = 'Only the people team can do this.';

export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  return {
    port: Number(env.PORT || 3000),
    databasePath: env.DATABASE_PATH || path.join(process.cwd(), 'data', 'onboarding.db'),
    production,
    cronSecret: env.CRON_SECRET || null,
    appUrl: (env.APP_URL || '').trim().replace(/\/+$/, ''),
    trustedEmailHeader: (env.TRUSTED_EMAIL_HEADER || '').trim().toLowerCase() || null,
    allowedEmailDomain: (env.ALLOWED_EMAIL_DOMAIN || '').trim().toLowerCase().replace(/^@/, '') || null,
    bootstrapAdminEmail: (env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase() || null,
    bootstrapAdminName: (env.BOOTSTRAP_ADMIN_NAME || '').trim() || null,
    bootstrapCompanyName: (env.BOOTSTRAP_COMPANY_NAME || '').trim() || null,
  };
}

export function createApp(config, { realNow, mailer = null } = {}) {
  if (config.production && (!config.trustedEmailHeader || !config.allowedEmailDomain)) {
    throw new Error('In production set TRUSTED_EMAIL_HEADER (the header your sign-in proxy sets with the verified email) and ALLOWED_EMAIL_DOMAIN.');
  }
  const db = openDb(config.databasePath);
  const clock = createClock({ db, production: config.production, realNow });
  // mailer: ({ to, subject, body }) => Promise. None is configured by default, so emails are logged (section 10).
  const app = { config, db, clock, mailer };

  app.resetToSeed = () => {
    const seedDay = clock.realToday(SEED_TIME_ZONE);
    const starts = loadSeed(db, seedDay);
    setState(db, 'seed_day', seedDay);
    db.prepare("DELETE FROM app_state WHERE key = 'last_job_run'").run();
    if (!config.production) clock.setLocal(seedDay, '08:00', SEED_TIME_ZONE);
    return { seedDay, starts };
  };

  /** Section 11: run the scheduled job now (the HTTP endpoint and the development button call this). */
  app.runJob = (opts) => runJob(app, opts);

  // First start: load the seed in development; in production create the minimum to sign in.
  if (!getSettings(db)) {
    if (!config.production) app.resetToSeed();
    else bootstrapProduction(db, config);
  }

  const routes = [...devRoutes(app), ...coreRoutes(app), ...onboardingRoutes(app), ...firstWeeksRoutes(app), ...templateRoutes(app), ...adminRoutes(app), ...outboxRoutes(app), ...jobRoutes(app), ...exportRoutes(app)];

  app.handle = async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const ctx = { app, req, res, url, method: req.method, cookies: parseCookies(req.headers.cookie), setCookies: [], form: {} };
    ctx.api = url.pathname.startsWith('/api/'); // JSON endpoints answer errors in JSON too
    try {
      if (req.method === 'POST') {
        checkOrigin(req);
        ctx.form = await readForm(req);
      }
      if (ctx.cookies.flash) {
        ctx.flash = safeDecode(ctx.cookies.flash);
        ctx.setCookies.push('flash=; Path=/; Max-Age=0; SameSite=Lax');
      }
      authenticate(app, ctx);

      let matched = null;
      let methodMismatch = false;
      for (const r of routes) {
        const m = r.pattern.exec(url.pathname);
        if (!m) continue;
        if (r.method !== req.method) { methodMismatch = true; continue; }
        matched = { route: r, params: m.groups ?? {} };
        break;
      }
      if (!matched) {
        if (methodMismatch) throw new HttpError(405, 'That action is not available here.');
        throw notFound();
      }
      const { route, params } = matched;
      ctx.params = params;
      if (!route.public) {
        if (ctx.api && ctx.refusal) return sendJson(ctx, ctx.refusal.status, { error: ctx.refusal.message });
        if (ctx.api && !ctx.person) return sendJson(ctx, 401, { error: 'Sign in first.' });
        if (ctx.refusal) return renderRefusal(ctx);
        if (!ctx.person) return renderSignIn(ctx);
        if (route.peopleTeam && !ctx.person.is_people_team) {
          throw forbidden(req.method === 'GET' ? PEOPLE_TEAM_ONLY : PEOPLE_TEAM_ONLY_ACTION);
        }
      }
      await route.handler(ctx);
    } catch (err) {
      if (err instanceof HttpError && ctx.api) return sendJson(ctx, err.status, { error: err.messages.join(' ') });
      if (err instanceof HttpError) {
        return send(ctx, err.status, layout(ctx, {
          title: err.status === 404 ? 'Not found' : 'Sorry',
          body: html`<h1>${err.status === 404 ? 'Not found' : 'Not allowed'}</h1>${alertBox(err.messages)}<p><a href="/">Back to home</a></p>`,
        }));
      }
      console.error(err);
      if (ctx.api) return sendJson(ctx, 500, { error: 'Something went wrong on our side. Please try again.' });
      return send(ctx, 500, layout(ctx, { title: 'Error', body: html`<h1>Something went wrong</h1>${alertBox('Something went wrong on our side. Please try again.')}` }));
    }
  };

  app.close = () => db.close();
  return app;
}

function bootstrapProduction(db, config) {
  if (!config.bootstrapAdminEmail || !config.bootstrapAdminName) {
    console.warn('Empty database: set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_NAME to create the first people-team member.');
    return;
  }
  tx(db, () => {
    const id = newId('per');
    db.prepare('INSERT INTO person (id, name, email, title, manager_id, is_people_team, active, start_date) VALUES (?, ?, ?, NULL, NULL, 1, 1, NULL)')
      .run(id, config.bootstrapAdminName, config.bootstrapAdminEmail);
    db.prepare(`INSERT INTO settings (id, company_name, time_zone, it_owner_id, people_owner_id, digest_hour) VALUES (1, ?, 'America/New_York', ?, ?, 8)`)
      .run(config.bootstrapCompanyName || 'Our company', id, id);
  });
}

// ---------------------------------------------------------------- auth

function authenticate(app, ctx) {
  const { config, db, clock } = app;
  const today = clock.today();
  if (config.trustedEmailHeader) {
    const headerEmail = ctx.req.headers[config.trustedEmailHeader];
    if (headerEmail) {
      const r = checkEmail(db, Array.isArray(headerEmail) ? headerEmail[0] : headerEmail, today, config.allowedEmailDomain);
      ctx.person = r.person; ctx.refusal = r.refusal;
      return;
    }
  }
  if (config.production) return; // Production signs in only through the trusted header.
  const personId = sessionPersonId(db, ctx.cookies.sid, clock.now());
  if (!personId) return;
  const person = db.prepare('SELECT * FROM person WHERE id = ?').get(personId);
  const r = checkPerson(person, today);
  ctx.person = r.person; ctx.refusal = r.refusal;
}

// ---------------------------------------------------------------- HTTP helpers

export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return null; }
}

function checkOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return;
  let host;
  try { host = new URL(origin).host; } catch { throw forbidden('This request came from another site.'); }
  if (host !== req.headers.host) throw forbidden('This request came from another site.');
}

async function readForm(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 200_000) throw new HttpError(413, 'That form is too large.');
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString('utf8');
  const type = String(req.headers['content-type'] ?? '');
  if (type.includes('application/json')) {
    try { return JSON.parse(body || '{}'); } catch { throw new HttpError(400, 'The request body is not valid JSON.'); }
  }
  return Object.fromEntries(new URLSearchParams(body));
}

export function send(ctx, status, body, headers = {}) {
  const h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', ...headers };
  if (ctx.setCookies.length) h['Set-Cookie'] = ctx.setCookies;
  ctx.res.writeHead(status, h);
  ctx.res.end(String(body));
}

export function sendJson(ctx, status, data) {
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (ctx.setCookies.length) h['Set-Cookie'] = ctx.setCookies;
  ctx.res.writeHead(status, h);
  ctx.res.end(JSON.stringify(data));
}

export function redirect(ctx, location, flash) {
  if (flash) ctx.setCookies.push(`flash=${encodeURIComponent(flash)}; Path=/; HttpOnly; SameSite=Lax`);
  if (ctx.setCookies.length) ctx.res.setHeader('Set-Cookie', ctx.setCookies);
  ctx.res.writeHead(303, { Location: location, 'Cache-Control': 'no-store' });
  ctx.res.end();
}

/** A same-site path from the Referer, for returning after a dev action. */
function backPath(ctx, fallback = '/') {
  try {
    const ref = new URL(ctx.req.headers.referer);
    if (ref.host === ctx.req.headers.host && !ref.pathname.startsWith('/dev/')) return ref.pathname + ref.search;
  } catch { /* no referer */ }
  return fallback;
}

// ---------------------------------------------------------------- layout

export function layout(ctx, { title, body }) {
  const { app, person } = ctx;
  const settings = getSettings(app.db);
  const company = settings?.company_name || 'Onboarding';
  const nav = [];
  if (person) {
    // A new hire's home is My first weeks (screen 5); My tasks and Onboardings appear only if they also work on others' onboardings.
    if (firstWeeksIsHome(app.db, person)) {
      nav.push(html`<a href="/">My first weeks</a>`);
      if (hasOtherOnboardingWork(app.db, person)) nav.push(html`<a href="/my-tasks">My tasks</a>`, html`<a href="/onboardings">Onboardings</a>`);
    } else {
      nav.push(html`<a href="/">My tasks</a>`, html`<a href="/onboardings">Onboardings</a>`);
      if (ownOnboarding(app.db, person)) nav.push(html`<a href="/my-first-weeks">My first weeks</a>`);
    }
    if (person.is_people_team) {
      nav.push(html`<a href="/onboardings/new">New onboarding</a>`, html`<a href="/templates">Templates</a>`,
        html`<a href="/admin/people">People</a>`, html`<a href="/admin/settings">Settings</a>`, html`<a href="/admin/outbox">Outbox</a>`);
    }
  }
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${company} Onboarding</title><style>${raw(CSS)}</style></head>
<body>
<header>
  <a class="brand" href="/">${company} Onboarding</a>
  ${person ? html`<nav aria-label="Main">${nav}</nav>
  <span class="who">${person.name}</span>
  <form method="post" action="/sign-out"><button class="link" type="submit">Sign out</button></form>` : ''}
</header>
<main>
${noticeBox(ctx.flash)}
${body}
</main>
${app.config.production ? '' : devTools(ctx)}
</body></html>`;
}

function devTools(ctx) {
  const { db, clock } = ctx.app;
  const tz = clock.timeZone();
  const today = clock.today();
  const local = clock.local();
  const people = db.prepare('SELECT * FROM person ORDER BY name COLLATE NOCASE').all();
  let lastRun = null;
  try { const s = getState(db, 'last_job_run'); if (s) lastRun = describeRun(JSON.parse(s)); } catch { /* ignore */ }
  const label = (p) => {
    const bits = [p.title, p.is_people_team ? 'people team' : null, !p.active ? 'inactive' : null,
      p.start_date && p.start_date > today ? `starts ${formatDate(p.start_date, today.slice(0, 4))}` : null].filter(Boolean);
    return bits.length ? `${p.name} (${bits.join(', ')})` : p.name;
  };
  return html`<section id="dev-tools" aria-label="Development tools">
  <h2>Development tools</h2>
  <form method="post" action="/dev/sign-in">
    <label for="dev-sign-in-as">Sign in as</label>
    <select id="dev-sign-in-as" name="person_id">
      ${people.map((p) => html`<option value="${p.id}"${ctx.person?.id === p.id ? raw(' selected') : ''}>${label(p)}</option>`)}
    </select>
    <button type="submit">Sign in</button>
  </form>
  <form method="post" action="/dev/sign-in-email">
    <label for="dev-sign-in-email">Or by email</label>
    <input id="dev-sign-in-email" type="email" name="email" placeholder="someone@fernway.com">
    <button type="submit" class="secondary">Sign in with email</button>
  </form>
  <p>Clock (team time, ${tz}): <strong id="dev-clock">${formatDate(local.date)} ${local.time}</strong></p>
  <form method="post" action="/dev/clock">
    <label>Date <input type="date" name="date" value="${local.date}" required></label>
    <label>Time <input type="time" name="time" value="${local.time}" required></label>
    <button type="submit">Set clock</button>
  </form>
  <form method="post" action="/dev/clock/forward"><button type="submit" class="secondary">Move clock forward one day</button></form>
  <form method="post" action="/dev/run-job"><button type="submit" id="dev-run-job">Run scheduled job now</button>
    <span class="muted" id="dev-last-job-run">${lastRun ? `Last run: ${lastRun}` : 'The job has not run since the last reset.'}</span></form>
  <form method="post" action="/dev/reset"><button type="submit" class="danger">Reset to seed data</button></form>
</section>`;
}

function renderSignIn(ctx) {
  const { config } = ctx.app;
  const body = config.production
    ? html`<h1>Sign in</h1><p>Sign in through your company sign-in page to continue.</p>`
    : html`<h1>Sign in</h1><p>Development mode: choose a person under <strong>Development tools</strong> below and press <strong>Sign in</strong>.</p>`;
  return send(ctx, 401, layout(ctx, { title: 'Sign in', body }));
}

function renderRefusal(ctx, refusal = ctx.refusal) {
  ctx.person = null;
  return send(ctx, refusal.status, layout(ctx, {
    title: 'Sign in',
    body: html`<h1>Sign in</h1>${alertBox(refusal.message)}`,
  }));
}

// ---------------------------------------------------------------- core routes

function coreRoutes(app) {
  return [
    { method: 'GET', pattern: /^\/sign-in$/, public: true, handler: (ctx) => {
      if (ctx.refusal) return renderRefusal(ctx);
      if (ctx.person) return redirect(ctx, '/');
      return renderSignIn(ctx);
    } },
    { method: 'POST', pattern: /^\/sign-out$/, public: true, handler: (ctx) => {
      deleteSession(app.db, ctx.cookies.sid);
      ctx.setCookies.push('sid=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
      return redirect(ctx, '/sign-in');
    } },
    { method: 'GET', pattern: /^\/health$/, public: true, handler: (ctx) => {
      ctx.res.writeHead(200, { 'Content-Type': 'application/json' });
      ctx.res.end(JSON.stringify({ ok: true, today: app.clock.today() }));
    } },
  ];
}

// ---------------------------------------------------------------- development tools

function devRoutes(app) {
  const { db, clock, config } = app;
  const guard = (fn) => (ctx) => {
    if (config.production) throw notFound();
    return fn(ctx);
  };
  const signIn = (ctx, result) => {
    deleteSession(db, ctx.cookies.sid);
    if (result.refusal) {
      ctx.setCookies.push('sid=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
      return renderRefusal(ctx, result.refusal);
    }
    const token = createSession(db, result.person.id, clock.now());
    ctx.setCookies.push(`sid=${token}; Path=/; HttpOnly; SameSite=Lax`);
    return redirect(ctx, '/', `Signed in as ${result.person.name}.`);
  };
  return [
    { method: 'POST', pattern: /^\/dev\/sign-in$/, public: true, handler: guard((ctx) => {
      const person = db.prepare('SELECT * FROM person WHERE id = ?').get(String(ctx.form.person_id ?? ''));
      if (!person) throw notFound('No such person.');
      if (config.allowedEmailDomain && !person.email.endsWith('@' + config.allowedEmailDomain)) {
        return signIn(ctx, checkEmail(db, person.email, clock.today(), config.allowedEmailDomain));
      }
      return signIn(ctx, checkPerson(person, clock.today()));
    }) },
    { method: 'POST', pattern: /^\/dev\/sign-in-email$/, public: true, handler: guard((ctx) => {
      return signIn(ctx, checkEmail(db, ctx.form.email, clock.today(), config.allowedEmailDomain));
    }) },
    { method: 'POST', pattern: /^\/dev\/clock$/, public: true, handler: guard((ctx) => {
      const date = parseDate(ctx.form.date);
      const time = parseTime(ctx.form.time);
      if (!date || !time) throw new HttpError(400, 'Enter a date (YYYY-MM-DD) and a time (HH:MM).');
      clock.setLocal(date, time);
      return redirect(ctx, backPath(ctx), `Clock set to ${formatDate(date)} ${time}.`);
    }) },
    { method: 'POST', pattern: /^\/dev\/clock\/forward$/, public: true, handler: guard((ctx) => {
      clock.forwardOneDay();
      const l = clock.local();
      return redirect(ctx, backPath(ctx), `Clock moved forward to ${formatDate(l.date)} ${l.time}.`);
    }) },
    { method: 'POST', pattern: /^\/dev\/reset$/, public: true, handler: guard((ctx) => {
      const { seedDay } = app.resetToSeed();
      return redirect(ctx, '/', `Reset to seed data. Seed day ${formatDate(seedDay)}; clock set to 08:00 team time.`);
    }) },
  ];
}

