// HTTP app: routing, sign-in, admin screens and development tools (Phase 1), project screens
// (Phase 2), the outbox, scheduled job and people changes (Phase 3), and the public client
// progress page at /p/<token> (Phase 4).

import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { openDb } from './db.js';
import { createClock } from './clock.js';
import { loadSeed } from './seed.js';
import { layout } from './html.js';
import * as pages from './pages.js';
import * as svc from './services.js';
import { createProjectRoutes } from './projectRoutes.js';
import { createOutbox, mailerFromEnv } from './outbox.js';
import { describeRun, runJob } from './job.js';
import * as people from './people.js';
import { AppError, text, wholeNumber } from './validate.js';
import { isValidDate } from './dates.js';
import { companyName, publicView } from './clientLink.js';
import { notActivePage, publicProgressPage } from './phase4Pages.js';
import {
  SESSION_COOKIE, STATE_COOKIE, clearSessionCookie, cookieHeader, googleAuthUrl, googleConfig, googleExchange,
  loadSecret, newState, parseCookies, readSessionValue, sessionCookie,
} from './auth.js';

const MAX_BODY = 1024 * 1024;

export function createApp(options = {}) {
  const dataDir = options.dataDir ?? path.resolve('data');
  const dev = options.dev ?? process.env.NODE_ENV !== 'production';
  const dbFile = options.dbFile ?? process.env.DB_PATH ?? path.join(dataDir, 'app.db');
  const db = options.db ?? openDb(dbFile);
  const clock = options.clock
    ?? createClock({ file: dbFile === ':memory:' ? null : path.join(dataDir, 'dev-clock.json'), allowMove: dev });
  const secret = options.secret ?? loadSecret(dbFile === ':memory:' ? null : path.join(dataDir, '.session-secret'));
  const google = options.google === undefined ? googleConfig() : options.google;
  const secureCookies = options.secureCookies ?? !dev;
  // Section 11: notifications are delivered from the outbox after the action commits.
  // createApp leaves this off so embedding code and tests decide; server.js turns it on.
  const deliverAfterCommit = options.deliverAfterCommit ?? false;
  const cronSecret = options.cronSecret !== undefined ? options.cronSecret : (process.env.CRON_SECRET || null);
  // Phase 4: the base of the client link URL shown on the project page. APP_BASE_URL wins;
  // otherwise it comes from the request (X-Forwarded-Proto, then http) and the Host header.
  const baseUrl = (options.baseUrl ?? process.env.APP_BASE_URL ?? '').replace(/\/+$/, '') || null;
  const outbox = options.outbox ?? createOutbox({ db, clock, mailer: options.mailer !== undefined ? options.mailer : mailerFromEnv() });

  svc.ensureSettings(db);
  // First run: in development, load the seed so there is someone to sign in as.
  // In production, BOOTSTRAP_ADMIN_EMAIL creates the first admin on an empty database.
  const peopleCount = Number(db.prepare('SELECT COUNT(*) AS n FROM person').get().n);
  if (peopleCount === 0) {
    if (dev && options.autoSeed !== false) loadSeed(db, clock);
    else if (!dev && process.env.BOOTSTRAP_ADMIN_EMAIL) {
      svc.createPerson(db, { name: process.env.BOOTSTRAP_ADMIN_NAME || 'Admin', email: process.env.BOOTSTRAP_ADMIN_EMAIL, is_admin: '1' });
    }
  }

  // ---------------------------------------------------------------- helpers

  function send(res, status, body, headers = {}) {
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'same-origin',
      ...headers,
    });
    res.end(body);
  }

  function redirect(res, location, headers = {}) {
    res.writeHead(303, { location, 'cache-control': 'no-store', ...headers });
    res.end();
  }

  function withMsg(url, msg) {
    return `${url}${url.includes('?') ? '&' : '?'}msg=${encodeURIComponent(msg)}`;
  }

  function page(ctx, res, status, title, body) {
    send(res, status, layout(ctx, { title, body }));
  }

  async function readBody(req) {
    if (req.method !== 'POST') return {};
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw new AppError('Request too large.', 413);
      chunks.push(c);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    const type = String(req.headers['content-type'] || '');
    if (type.includes('application/json')) {
      try {
        const obj = JSON.parse(raw || '{}');
        return obj && typeof obj === 'object' ? obj : {};
      } catch {
        throw new AppError('Invalid JSON.', 400);
      }
    }
    const out = {};
    // Duplicate keys: the last value wins (hidden "0" + checkbox "1" pattern).
    for (const [k, v] of new URLSearchParams(raw)) out[k] = v;
    return out;
  }

  function currentUser(req) {
    const cookies = parseCookies(req.headers.cookie);
    const session = readSessionValue(secret, cookies[SESSION_COOKIE]);
    if (!session) return { session: null, user: null };
    return { session, user: svc.findActivePersonByEmail(db, session.email) };
  }

  function baseCtx(req, url, user) {
    return {
      user,
      dev,
      clock,
      settings: svc.getSettings(db),
      activePeople: svc.listPeople(db, { activeOnly: true }),
      path: url.pathname,
      origin: baseUrl || `${String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim()}://${req.headers.host}`,
    };
  }

  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin || origin === 'null') return !origin; // a "null" origin is refused
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }

  function redirectUri(req) {
    const base = google && google.baseUrl ? google.baseUrl : `http://${req.headers.host}`;
    return `${base}/auth/google/callback`;
  }

  const projectRoutes = createProjectRoutes({ db, clock, page, redirect, send, withMsg });

  function sendJson(res, status, obj) {
    send(res, status, JSON.stringify(obj, null, 2), { 'content-type': 'application/json; charset=utf-8' });
  }

  /** CRON_SECRET in "Authorization: Bearer <secret>" or "X-Cron-Secret: <secret>", compared in constant time. */
  function cronAuthorized(req) {
    if (!cronSecret) return false;
    const auth = String(req.headers.authorization || '');
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : String(req.headers['x-cron-secret'] || '');
    const a = Buffer.from(given);
    const b = Buffer.from(cronSecret);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Section 13: GET or POST /api/cron/tick. In development an optional "now" (ISO time) may be passed. */
  async function cronTick(req, res, url) {
    if (!cronSecret) return sendJson(res, 503, { error: 'CRON_SECRET is not set, so the job cannot be called.' });
    if (!cronAuthorized(req)) return sendJson(res, 401, { error: 'Missing or wrong CRON_SECRET.' });
    const body = await readBody(req);
    const rawNow = text(url.searchParams.get('now') ?? body.now);
    let now = null;
    if (rawNow) {
      if (!dev) return sendJson(res, 400, { error: '"now" is only accepted in development.' });
      const d = new Date(rawNow);
      if (Number.isNaN(d.getTime())) return sendJson(res, 400, { error: '"now" must be an ISO date and time, such as 2026-10-13T12:00:00Z.' });
      now = d;
    }
    const result = await runJob(db, clock, outbox, { now });
    return sendJson(res, 200, { ok: true, ...result, summary: describeRun(result) });
  }

  // ---------------------------------------------------------------- routes

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method === 'HEAD' ? 'GET' : req.method;

    if (p === '/healthz') {
      send(res, 200, 'ok', { 'content-type': 'text/plain; charset=utf-8' });
      return;
    }

    // Client progress page (section 12): public, read-only, no sign-in. Same headers for every
    // outcome, and the same page and status for unknown, revoked, cancelled and expired links.
    if (p === '/p' || p.startsWith('/p/')) {
      const headers = {
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex',
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      };
      if (method !== 'GET') return send(res, 405, 'Method not allowed', { ...headers, 'content-type': 'text/plain; charset=utf-8', allow: 'GET, HEAD' });
      const token = p.startsWith('/p/') ? p.slice(3) : '';
      const view = token.includes('/') ? null : publicView(db, clock, token, { recordView: req.method === 'GET' });
      if (!view) return send(res, 404, notActivePage(companyName(db)), headers);
      return send(res, 200, publicProgressPage(view), headers);
    }

    // Scheduled job: authorised by CRON_SECRET, not by a session, so it comes before sign-in.
    if (p === '/api/cron/tick') {
      if (method !== 'GET' && method !== 'POST') return sendJson(res, 405, { error: 'Use GET or POST.' });
      return cronTick(req, res, url);
    }

    if (method === 'POST' && !sameOrigin(req)) {
      send(res, 403, 'Cross-site request refused.', { 'content-type': 'text/plain; charset=utf-8' });
      return;
    }
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
      send(res, 405, 'Method not allowed', { 'content-type': 'text/plain; charset=utf-8', allow: 'GET, POST' });
      return;
    }

    const body = await readBody(req);
    const { session, user } = currentUser(req);
    const ctx = baseCtx(req, url, user);

    // ---------------- sign-in (no session required)
    if (p === '/signin' && method === 'GET') {
      if (user) return redirect(res, '/');
      return page(ctx, res, 200, 'Sign in', pages.signInPage({
        dev, google: !!google, domain: google?.domain, activePeople: ctx.activePeople, error: url.searchParams.get('error'),
      }));
    }
    if (p === '/signout' && method === 'POST') {
      return redirect(res, '/signin', { 'set-cookie': clearSessionCookie(secureCookies) });
    }
    if (p === '/auth/google' && method === 'GET') {
      if (!google) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      const state = newState();
      return redirect(res, googleAuthUrl(google, redirectUri(req), state), {
        'set-cookie': cookieHeader(STATE_COOKIE, state, { maxAge: 600, secure: secureCookies }),
      });
    }
    if (p === '/auth/google/callback' && method === 'GET') {
      if (!google) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      const cookies = parseCookies(req.headers.cookie);
      const state = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      const clearState = cookieHeader(STATE_COOKIE, '', { maxAge: 0, secure: secureCookies });
      if (!state || !code || cookies[STATE_COOKIE] !== state) {
        return redirect(res, `/signin?error=${encodeURIComponent('Sign-in expired. Try again.')}`, { 'set-cookie': clearState });
      }
      try {
        const email = await googleExchange(google, redirectUri(req), code);
        return redirect(res, '/', { 'set-cookie': [clearState, sessionCookie(secret, email, secureCookies)] });
      } catch (e) {
        return redirect(res, `/signin?error=${encodeURIComponent(e.message)}`, { 'set-cookie': clearState });
      }
    }

    // ---------------- development sign-in
    if (p === '/dev/signin-as' && method === 'POST') {
      if (!dev) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      const person = svc.getPerson(db, text(body.person_id));
      if (!person || !person.active) {
        return redirect(res, `/signin?error=${encodeURIComponent('Only active people can be signed in as.')}`);
      }
      const back = user ? (safeBack(req) || '/') : '/';
      return redirect(res, back, { 'set-cookie': sessionCookie(secret, person.email, secureCookies) });
    }
    if (p === '/dev/signin-email' && method === 'POST') {
      if (!dev) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      const email = text(body.email);
      if (!email) return redirect(res, `/signin?error=${encodeURIComponent('Enter an email.')}`);
      return redirect(res, '/', { 'set-cookie': sessionCookie(secret, email, secureCookies) });
    }

    // ---------------- everything below requires an active Person
    if (!session) {
      if (method === 'GET') return redirect(res, '/signin');
      return send(res, 401, 'Sign in first.', { 'content-type': 'text/plain; charset=utf-8' });
    }
    if (!user) {
      return page(ctx, res, 403, 'Ask an admin to add you', pages.notAddedPage({ email: session.email }));
    }

    // ---------------- Phase 2: Board, projects, tasks (permissions checked in projectService.js)
    if (projectRoutes.handle(ctx, req, res, url, p, method, body)) return;

    // ---------------- admin area: checked on the server for every request
    const isAdminRoute = p === '/admin' || p.startsWith('/admin/') || p === '/dev/clock' || p === '/dev/reseed';
    if (isAdminRoute && !user.is_admin) {
      return page(ctx, res, 403, 'Admins only', pages.adminsOnlyPage());
    }
    if (isAdminRoute) return adminRoutes(req, res, ctx, url, p, method, body);

    return page(ctx, res, 404, 'Not found', pages.notFoundPage());
  }

  function safeBack(req) {
    const ref = req.headers.referer;
    if (!ref) return null;
    try {
      const u = new URL(ref);
      if (u.host !== req.headers.host) return null;
      if (u.pathname.startsWith('/signin')) return '/';
      return u.pathname + u.search;
    } catch {
      return null;
    }
  }

  function adminRoutes(req, res, ctx, url, p, method, body) {
    const user = ctx.user;
    const msg = url.searchParams.get('msg');
    let m;

    if (p === '/admin' && method === 'GET') return redirect(res, '/admin/people');

    // ------------- People
    const peopleList = (error = null, status = 200) => {
      const everyone = svc.listPeople(db);
      const workload = new Map(everyone.map((x) => [x.id, svc.personWorkload(db, x.id)]));
      return page(ctx, res, status, 'People', pages.peopleListPage({ people: everyone, workload, user, msg, error, activePeople: ctx.activePeople }));
    };
    if (p === '/admin/people' && method === 'GET') return peopleList();
    if (p === '/admin/people/new' && method === 'GET') {
      return page(ctx, res, 200, 'Add person', pages.personFormPage({ isNew: true }));
    }
    if (p === '/admin/people' && method === 'POST') {
      try {
        const person = svc.createPerson(db, body);
        return redirect(res, withMsg('/admin/people', `Added ${person.name}.`));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return page(ctx, res, e.status, 'Add person', pages.personFormPage({ isNew: true, values: body, error: e.message }));
      }
    }
    if ((m = p.match(/^\/admin\/people\/([^/]+)\/edit$/)) && method === 'GET') {
      const person = svc.getPerson(db, m[1]);
      if (!person) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      return page(ctx, res, 200, `Edit ${person.name}`, pages.personFormPage({ person }));
    }
    if ((m = p.match(/^\/admin\/people\/([^/]+)$/)) && method === 'POST') {
      const person = svc.getPerson(db, m[1]);
      if (!person) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      try {
        const updated = svc.updatePerson(db, user, person.id, body);
        return redirect(res, withMsg('/admin/people', `Saved ${updated.name}.`));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return page(ctx, res, e.status, `Edit ${person.name}`, pages.personFormPage({ person, values: body, error: e.message }));
      }
    }
    if ((m = p.match(/^\/admin\/people\/([^/]+)\/(deactivate|activate)$/)) && method === 'POST') {
      try {
        const updated = people.setActive(db, user, m[1], m[2] === 'activate');
        return redirect(res, withMsg('/admin/people', `${updated.name} is now ${updated.active ? 'active' : 'inactive'}.`));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return peopleList(e.message, e.status);
      }
    }

    if ((m = p.match(/^\/admin\/people\/([^/]+)\/reassign$/)) && method === 'POST') {
      try {
        const r = people.reassignAll(db, clock, user, m[1], body);
        const what = [r.tasks ? `${r.tasks} open ${r.tasks === 1 ? 'task' : 'tasks'}` : null, r.projects ? `${r.projects} ${r.projects === 1 ? 'project' : 'projects'}` : null].filter(Boolean).join(' and ');
        return redirect(res, withMsg('/admin/people', `Moved ${what} from ${r.from.name} to ${r.to.name}.`));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return peopleList(e.message, e.status);
      }
    }

    // ------------- Outbox (section 10, screen 10)
    if (p === '/admin/outbox' && method === 'GET') {
      const all = url.searchParams.get('all') === '1';
      const limit = all ? -1 : 200;
      const rows = db.prepare(
        `SELECT n.*, p.name AS person_name, p.email AS person_email FROM notification n JOIN person p ON p.id = n.person_id
         ORDER BY n.created_at DESC, n.rowid DESC LIMIT ?`,
      ).all(limit).map((r) => ({ ...r }));
      const total = Number(db.prepare('SELECT COUNT(*) AS n FROM notification').get().n);
      return page(ctx, res, 200, 'Outbox', pages.outboxPage({
        rows, total, all, dev, provider: outbox.provider, settings: ctx.settings, msg, cronConfigured: !!cronSecret,
      }));
    }
    if (p === '/admin/outbox/run' && method === 'POST') {
      if (!dev) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      return runJob(db, clock, outbox).then((result) => redirect(res, withMsg('/admin/outbox', describeRun(result))));
    }
    if ((m = p.match(/^\/admin\/outbox\/([^/]+)$/)) && method === 'GET') {
      const row = db.prepare(
        `SELECT n.*, p.name AS person_name, p.email AS person_email, pr.client_name, pr.name AS project_name
         FROM notification n JOIN person p ON p.id = n.person_id LEFT JOIN project pr ON pr.id = n.project_id WHERE n.id = ?`,
      ).get(m[1]);
      if (!row) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      return page(ctx, res, 200, row.subject, pages.outboxDetailPage({ n: { ...row }, settings: ctx.settings }));
    }

    // ------------- Templates
    if (p === '/admin/templates' && method === 'GET') {
      const allPeople = new Map(svc.listPeople(db).map((x) => [x.id, x]));
      const templates = svc.listTemplates(db).map((t) => {
        const tasks = svc.templateTasks(db, t.id);
        const inactiveOwners = tasks.filter((tt) => tt.default_owner_id && allPeople.get(tt.default_owner_id) && !allPeople.get(tt.default_owner_id).active)
          .map((tt) => ({ title: tt.title, name: allPeople.get(tt.default_owner_id).name }));
        return { template: t, status: svc.templateStatus(t, tasks), inactiveOwners };
      });
      return page(ctx, res, 200, 'Templates', pages.templateListPage({ templates, msg }));
    }
    if (p === '/admin/templates/new' && method === 'GET') {
      return page(ctx, res, 200, 'New template', pages.newTemplatePage({}));
    }
    if (p === '/admin/templates' && method === 'POST') {
      try {
        const t = svc.createTemplate(db, clock, body);
        return redirect(res, withMsg(`/admin/templates/${t.id}`, `Created ${t.name}. Add tasks to each stage.`));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return page(ctx, res, e.status, 'New template', pages.newTemplatePage({ values: body, error: e.message }));
      }
    }

    const editor = (template, { error = null, errorStage = null, values = null, status = 200 } = {}) => {
      const tasks = svc.templateTasks(db, template.id);
      const today = clock.today(ctx.settings.time_zone);
      return page(ctx, res, status, template.name, pages.templateEditorPage({
        template,
        status: svc.templateStatus(template, tasks),
        tasks,
        example: svc.templateExample(db, template.id, today),
        today,
        activePeople: ctx.activePeople,
        allPeople: svc.listPeople(db),
        msg,
        error,
        errorStage,
        values,
      }));
    };

    if ((m = p.match(/^\/admin\/templates\/([^/]+)$/))) {
      const template = svc.getTemplate(db, m[1]);
      if (!template) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      if (method === 'GET') return editor(template);
      try {
        const t = svc.updateTemplate(db, clock, template.id, body);
        return redirect(res, withMsg(`/admin/templates/${t.id}`, 'Template saved.'));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return editor(template, { error: e.message, values: { ...body, _form: 'details' }, status: e.status });
      }
    }
    if ((m = p.match(/^\/admin\/templates\/([^/]+)\/(deactivate|activate)$/)) && method === 'POST') {
      try {
        const t = svc.setTemplateActive(db, clock, m[1], m[2] === 'activate');
        return redirect(res, withMsg('/admin/templates', `${t.name} is now ${t.active ? 'active' : 'inactive'}.`));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return page(ctx, res, e.status, 'Not found', pages.notFoundPage());
      }
    }
    if ((m = p.match(/^\/admin\/templates\/([^/]+)\/tasks$/)) && method === 'POST') {
      const template = svc.getTemplate(db, m[1]);
      if (!template) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      try {
        const t = svc.addTemplateTask(db, clock, template.id, body);
        return redirect(res, withMsg(`/admin/templates/${template.id}#stage-${t.stage}`, `Added "${t.title}".`));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        const stage = svc.TASK_STAGES.includes(text(body.stage)) ? text(body.stage) : null;
        return editor(template, { error: e.message, errorStage: stage, values: { ...body, _form: 'add' }, status: e.status });
      }
    }
    if ((m = p.match(/^\/admin\/templates\/([^/]+)\/tasks\/([^/]+)(\/edit|\/remove|\/move)?$/))) {
      const template = svc.getTemplate(db, m[1]);
      const task = template ? svc.getTemplateTask(db, template.id, m[2]) : null;
      if (!template || !task) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      const sub = m[3] || '';
      const editPage = (values, error, status = 200) => page(ctx, res, status, 'Edit task', pages.templateTaskEditPage({
        template, task, values, error, activePeople: ctx.activePeople, allPeople: svc.listPeople(db),
      }));
      if (sub === '/edit' && method === 'GET') return editPage(null, null);
      if (method !== 'POST') return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      try {
        if (sub === '') {
          const t = svc.updateTemplateTask(db, clock, template.id, task.id, body);
          return redirect(res, withMsg(`/admin/templates/${template.id}#stage-${t.stage}`, `Saved "${t.title}".`));
        }
        if (sub === '/remove') {
          svc.removeTemplateTask(db, clock, template.id, task.id);
          return redirect(res, withMsg(`/admin/templates/${template.id}#stage-${task.stage}`, `Removed "${task.title}".`));
        }
        if (sub === '/move') {
          svc.moveTemplateTask(db, clock, template.id, task.id, text(body.direction));
          return redirect(res, `/admin/templates/${template.id}#stage-${task.stage}`);
        }
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        if (sub === '') return editPage(body, e.message, e.status);
        return editor(template, { error: e.message, status: e.status });
      }
      return page(ctx, res, 404, 'Not found', pages.notFoundPage());
    }

    // ------------- Settings
    const settingsPage = (values = null, error = null, status = 200) => page(ctx, res, status, 'Settings', pages.settingsPage({
      settings: ctx.settings, values, error, msg, dev, clock, today: clock.today(ctx.settings.time_zone),
    }));
    if (p === '/admin/settings' && method === 'GET') return settingsPage();
    if (p === '/admin/settings' && method === 'POST') {
      try {
        svc.updateSettings(db, body);
        return redirect(res, withMsg('/admin/settings', 'Settings saved.'));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return settingsPage(body, e.message, e.status);
      }
    }

    // ------------- Development: clock and seed (admin screen, dev only)
    if (p === '/dev/clock' && method === 'POST') {
      if (!dev) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      const tz = ctx.settings.time_zone;
      const action = text(body.action);
      try {
        if (action === 'forward-day') clock.moveDays(1, tz);
        else if (action === 'back-day') clock.moveDays(-1, tz);
        else if (action === 'forward-hour') clock.moveHours(1);
        else if (action === 'back-hour') clock.moveHours(-1);
        else if (action === 'reset') clock.reset();
        else if (action === 'days') {
          const n = wholeNumber(body.days);
          if (n === null) throw new AppError('Days must be a whole number.');
          clock.moveDays(n, tz);
        } else if (action === 'set') {
          const date = text(body.date);
          const tm = /^(\d{2}):(\d{2})$/.exec(text(body.time));
          if (!isValidDate(date) || !tm || Number(tm[1]) > 23 || Number(tm[2]) > 59) {
            throw new AppError('Enter a real date and a time (HH:MM).');
          }
          clock.setTo(date, Number(tm[1]), Number(tm[2]), tz);
        } else throw new AppError('Unknown clock action.');
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return settingsPage(null, e.message, e.status);
      }
      return redirect(res, safeBack(req) || '/admin/settings#dev');
    }
    if (p === '/dev/reseed' && method === 'POST') {
      if (!dev) return page(ctx, res, 404, 'Not found', pages.notFoundPage());
      const summary = loadSeed(db, clock);
      // The signed-in admin may not exist in the new seed; keep them signed in only if their email does.
      return redirect(res, withMsg('/admin/settings', `Seed data reloaded for ${summary.today}: ${summary.people} people, ${summary.templates} templates, ${summary.projects} projects, ${summary.tasks} tasks.`));
    }

    return page(ctx, res, 404, 'Not found', pages.notFoundPage());
  }

  const server = http.createServer((req, res) => {
    handle(req, res).then(() => {
      // Section 11: send what the action queued, after its transaction has committed.
      if (deliverAfterCommit && req.method === 'POST') outbox.kick();
    }).catch((e) => {
      if (e instanceof AppError) {
        send(res, e.status, e.message, { 'content-type': 'text/plain; charset=utf-8' });
        return;
      }
      console.error(e);
      if (!res.headersSent) send(res, 500, 'Something went wrong.', { 'content-type': 'text/plain; charset=utf-8' });
      else res.end();
    });
  });

  return {
    server,
    db,
    clock,
    dev,
    outbox,
    close: () => new Promise((r) => server.close(() => { outbox.idle().finally(() => { db.close(); r(); }); })),
  };
}
