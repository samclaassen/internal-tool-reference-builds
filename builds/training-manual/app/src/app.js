'use strict';
// Application: request handling, sign-in, development controls, and route registration.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('./db');
const clock = require('./clock');
const seed = require('./seed');
const outbox = require('./outbox');
const job = require('./job');
const crypto = require('node:crypto');
const m = require('./model');
const { HttpError, Router, parseCookies, parseForm, redirect, withMsg } = require('./http');
const { h, layout } = require('./views');
const { isYmd, daysBetween } = require('./dates');

const COOKIE = 'tm_pid';
const DENIED = 'Ask an admin to add you.';

function createContext(opts = {}) {
  const dbPath = opts.dbPath || process.env.DB_PATH || './data.db';
  const ctx = {
    db: openDb(dbPath),
    dev: opts.dev !== undefined ? opts.dev : process.env.NODE_ENV !== 'production',
    uploadDir: path.resolve(opts.uploadDir || process.env.UPLOAD_DIR || './uploads'),
    emailDomain: (opts.emailDomain || process.env.COMPANY_EMAIL_DOMAIN || 'harborcoffee.example').toLowerCase(),
    // Links in emails. Section 10: no email provider is configured, so emails are logged in the outbox.
    baseUrl: opts.baseUrl || process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`,
    emailTransport: opts.emailTransport || null,
    logEmails: !!opts.logEmails,
    // Section 10: the daily job's HTTP endpoint requires this secret (CRON_SECRET header).
    cronSecret: opts.cronSecret !== undefined ? opts.cronSecret : (process.env.CRON_SECRET || ''),
    // Tests only: a fixed "real" time, so the seed's relative dates land on the spec's calendar.
    baseNow: opts.baseNow || null,
  };
  if (seed.isEmpty(ctx)) seed.seed(ctx);
  return ctx;
}

function send(res, page, headers) {
  res.writeHead(page.status || 200, { 'Content-Type': 'text/html; charset=utf-8', ...(headers || {}) });
  res.end(page.html);
}

function cookieHeader(value) {
  return value
    ? `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax`
    : `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function deniedPage(ctx, req) {
  return layout(ctx, { ...req, person: null }, {
    title: 'Not allowed',
    status: 403,
    body: `<div class="card"><h1 data-testid="ask-admin">${h(DENIED)}</h1>
      <p class="muted">Your email doesn't match an active person in ${h(m.getSettings(ctx).company_name)}.</p>
      <p><a href="/signin">Back to sign-in</a></p></div>`,
  });
}

function buildRouter() {
  const r = new Router();

  // ---------- sign-in ----------
  r.get('/signin', (ctx, req) => {
    if (!ctx.dev) {
      return layout(ctx, req, {
        title: 'Sign in',
        body: `<div class="card"><h1>Sign in</h1><p>No sign-in provider is configured for this deployment.
          Configure the platform's built-in auth or Google sign-in limited to <strong>@${h(ctx.emailDomain)}</strong>.</p></div>`,
      });
    }
    const people = m.listPeople(ctx);
    return layout(ctx, req, {
      title: 'Sign in',
      body: `<h1>Sign in</h1>
      <div class="card" data-testid="signin-email-card">
        <p class="muted">Development sign-in. Enter a company email (<strong>@${h(ctx.emailDomain)}</strong>); it must match an active person.</p>
        <form method="post" action="/dev/sign-in-as">
          <label for="email">Email</label>
          <input type="email" id="email" name="email" required data-testid="signin-email" placeholder="name@${h(ctx.emailDomain)}">
          <p><button type="submit" data-testid="signin-email-submit">Sign in</button></p>
        </form>
      </div>
      <div class="card"><h2 style="margin-top:0">Sign in as</h2>
        <div class="row">${people.map((p) => `<form method="post" action="/dev/sign-in-as">
          <input type="hidden" name="person_id" value="${h(p.id)}">
          <button type="submit" class="secondary" data-testid="signin-as-${h(p.name.split(' ')[0].toLowerCase())}">${h(p.name)}${p.active ? '' : ' (inactive)'}</button></form>`).join('')}
        </div></div>`,
    });
  });

  r.post('/signout', (ctx, req, res) => {
    redirect(res, '/signin', { 'Set-Cookie': cookieHeader(null) });
  });

  // ---------- development controls ----------
  r.post('/dev/sign-in-as', (ctx, req, res) => {
    let person;
    const email = req.form.get('email');
    if (email !== null && email !== undefined && !req.form.get('person_id')) {
      const e = m.normalizeEmail(email);
      if (e.endsWith('@' + ctx.emailDomain)) person = m.getPersonByEmail(ctx, e);
    } else {
      person = m.getPerson(ctx, req.form.get('person_id'));
    }
    if (!person || !person.active) {
      return send(res, deniedPage(ctx, req), { 'Set-Cookie': cookieHeader(null) });
    }
    m.logEvent(ctx, person.id, 'auth.signed_in', { person_id: person.id, method: 'dev' });
    return redirect(res, '/', { 'Set-Cookie': cookieHeader(person.id) });
  });

  r.post('/dev/clock', (ctx, req, res) => {
    const action = req.form.get('action') || 'forward';
    const before = clock.today(ctx);
    let offset = clock.getOffsetMs(ctx);
    if (action === 'real') offset = 0;
    else if (action === 'jump') {
      const date = req.form.get('date');
      if (!isYmd(date)) throw new HttpError(400, 'Pick a date to jump to.');
      offset += daysBetween(before, date) * clock.DAY_MS;
    } else {
      const days = parseInt(req.form.get('days'), 10);
      if (!Number.isFinite(days) || days < 1 || days > 3650) throw new HttpError(400, 'Days must be between 1 and 3650.');
      offset += days * clock.DAY_MS;
    }
    clock.setOffsetMs(ctx, offset);
    m.logEvent(ctx, req.person && req.person.id, 'dev.clock_moved', { from: before, to: clock.today(ctx), action });
    const back = req.form.get('back');
    redirect(res, back && back.startsWith('/') && !back.startsWith('//') ? back.replace(/[?&](msg|err)=[^&]*/g, '') || '/' : '/');
  });

  r.post('/dev/reset', (ctx, req, res) => {
    seed.resetToSeed(ctx);
    redirect(res, withMsg('/', 'Data reset to the seed.'));
  });

  // Development: run the daily job now (no secret needed; the route doesn't exist in production).
  r.post('/dev/run-job', async (ctx, req, res) => {
    const result = await job.runDailyJob(ctx, { actorId: req.person ? req.person.id : null });
    const back = req.form.get('back');
    const path = back && back.startsWith('/') && !back.startsWith('//') ? back.replace(/[?&](msg|err)=[^&]*/g, '') || '/' : '/';
    redirect(res, withMsg(path, job.summary(result)));
  });

  // Section 10: the daily job, for a scheduler to call at 08:00 company time. Protected by CRON_SECRET,
  // sent as "X-Cron-Secret: <secret>" or "Authorization: Bearer <secret>".
  const dailyJob = async (ctx, req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (!ctx.cronSecret) return json(503, { ok: false, error: 'CRON_SECRET is not configured.' });
    const auth = String(req.headers.authorization || '');
    const given = String(req.headers['x-cron-secret'] || (auth.startsWith('Bearer ') ? auth.slice(7) : ''));
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(String(ctx.cronSecret)).digest();
    if (!given || !crypto.timingSafeEqual(a, b)) return json(401, { ok: false, error: 'Missing or wrong CRON_SECRET.' });
    const result = await job.runDailyJob(ctx, { actorId: null });
    return json(200, { ok: true, date: result.date, emails: result.total, counts: result.counts, notification_ids: result.notificationIds });
  };
  r.get('/jobs/daily', dailyJob);
  r.post('/jobs/daily', dailyJob);

  r.get('/dev', (ctx, req) => layout(ctx, req, {
    title: 'Development',
    body: `<h1>Development controls</h1><div class="card">
      <p>The yellow bar on every page holds the development controls: <strong>Sign in as</strong>,
      the <strong>clock</strong> (move forward by days, jump to a date, back to real time), <strong>Run daily job now</strong>
      and <strong>Reset to seed data</strong>.</p>
      <p>App today: <strong data-testid="dev-today">${h(clock.today(ctx))}</strong> (time zone ${h(clock.timeZone(ctx))}).</p>
      <p><a href="/signin">Sign-in page</a></p></div>`,
  }));

  // ---------- uploaded images ----------
  r.get('/uploads/:file', (ctx, req, res) => {
    const file = req.params.file;
    if (!/^[a-z0-9_-]+\.(png|jpe?g|gif|webp)$/i.test(file)) throw new HttpError(404, 'Not found.');
    const full = path.join(ctx.uploadDir, file);
    if (!fs.existsSync(full)) throw new HttpError(404, 'Not found.');
    const ext = path.extname(file).slice(1).toLowerCase();
    const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext];
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(full).pipe(res);
  });

  require('./pages/training').register(r);
  require('./pages/editor').register(r);
  require('./pages/admin').register(r);
  require('./pages/history').register(r);
  require('./pages/outbox').register(r);
  require('./pages/team').register(r);
  require('./pages/search').register(r);
  require('./pages/reports').register(r);
  return r;
}

const PUBLIC = [/^\/signin\/?$/, /^\/signout\/?$/, /^\/dev\/sign-in-as\/?$/, /^\/dev\/reset\/?$/, /^\/dev\/clock\/?$/, /^\/dev\/run-job\/?$/, /^\/dev\/?$/,
  /^\/jobs\/daily\/?$/];

function errorPage(ctx, req, status, message) {
  return layout(ctx, req, {
    title: status === 404 ? 'Not found' : 'Error',
    status,
    body: `<div class="card"><h1 data-testid="error-${status}">${status === 403 ? 'Not allowed' : status === 404 ? 'Not found' : 'Something went wrong'}</h1>
      <p data-testid="error-message">${h(message)}</p><p><a href="/">Back to My training</a></p></div>`,
  });
}

function createHandler(ctx) {
  const router = buildRouter();
  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    req.pathname = url.pathname;
    req.query = url.searchParams;
    req.cookies = parseCookies(req.headers.cookie);
    req.person = null;
    try {
      const isDevRoute = req.pathname === '/dev' || req.pathname.startsWith('/dev/');
      if (isDevRoute && !ctx.dev) throw new HttpError(404, 'Not found.');

      const pid = req.cookies[COOKIE];
      const person = pid ? m.getPerson(ctx, pid) : null;
      if (person && person.active) req.person = person;

      const isPublic = PUBLIC.some((re) => re.test(req.pathname));
      if (!isPublic && !req.person) {
        if (pid) return send(res, deniedPage(ctx, req), { 'Set-Cookie': cookieHeader(null) });
        return redirect(res, '/signin');
      }

      const match = router.match(req.method, req.pathname);
      if (!match) throw new HttpError(404, 'Page not found.');
      if (match.methodNotAllowed) throw new HttpError(405, 'Method not allowed.');
      req.params = match.params;
      if (req.method === 'POST') {
        const { form, files } = await parseForm(req);
        req.form = form;
        req.files = files;
      }
      const result = await match.handler(ctx, req, res, match.params);
      // Safety net: anything a handler wrote to the outbox and did not send yet is sent now.
      if (req.method === 'POST') await outbox.flush(ctx);
      if (result && !res.headersSent) send(res, result);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      if (res.headersSent) { res.end(); return; }
      // Validation errors on a form go back to the form's page with the message.
      if (req.method === 'POST' && status === 400 && req.headers.referer) {
        try {
          const ref = new URL(req.headers.referer);
          if (ref.host === req.headers.host) {
            ref.searchParams.delete('msg');
            ref.searchParams.delete('err');
            return redirect(res, withMsg(ref.pathname + ref.search, e.message, 'err'));
          }
        } catch { /* fall through to the error page */ }
      }
      send(res, errorPage(ctx, req, status, status === 500 ? 'Unexpected error.' : e.message));
    }
  };
}

function createServer(opts) {
  const ctx = createContext(opts);
  const server = http.createServer(createHandler(ctx));
  server.ctx = ctx;
  return server;
}

module.exports = { createServer, createContext, createHandler, DENIED, COOKIE };
