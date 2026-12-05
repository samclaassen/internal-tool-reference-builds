'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('./db');
const repo = require('./repo');
const engine = require('./engine');
const perms = require('./permissions');
const V = require('./views');
const { seed } = require('./seed');
const photos = require('./photos');
const { parseMultipart, boundaryOf } = require('./multipart');
const { createOutbox, actionCreatedEmail, repeatFailureEmail } = require('./outbox');
const { createJobs, LAST_RUN_KEY } = require('./jobs');
const S = require('./schedules');
const reports = require('./reports');
const {
  Clock, zonedToUtc, localDateStr, localTimeStr, fmtDateTime, isValidTimeZone, addDays,
} = require('./clock');
const {
  HttpError, newId, randomToken, sha256, parseForm, one, many, str,
} = require('./util');

const SESSION_COOKIE = 'insp_session';
const SESSION_DAYS = 30;
const BODY_LIMIT = photos.MAX_PHOTO_BYTES + 512 * 1024;
const HARD_LIMIT = 60 * 1024 * 1024;
const NOT_ADDED = 'Ask an admin to add you.';

function createApp(opts = {}) {
  const production = opts.production ?? process.env.NODE_ENV === 'production';
  const dbPath = opts.dbPath || process.env.DB_PATH || './data/app.db';
  const photoDir = path.resolve(opts.photoDir || process.env.PHOTO_DIR || path.join(path.dirname(path.resolve(dbPath)), 'photos'));
  const companyDomain = String(opts.companyDomain || process.env.COMPANY_EMAIL_DOMAIN || 'northline.example').toLowerCase().replace(/^@/, '');
  const google = {
    clientId: opts.googleClientId ?? process.env.GOOGLE_CLIENT_ID,
    clientSecret: opts.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET,
    baseUrl: (opts.baseUrl ?? process.env.BASE_URL ?? '').replace(/\/$/, ''),
  };
  const googleConfigured = Boolean(google.clientId && google.clientSecret && google.baseUrl);

  fs.mkdirSync(photoDir, { recursive: true });
  const db = openDb(dbPath);
  const clock = new Clock(db, { production });
  if (!repo.getSettings(db)) seed(db, clock, photoDir);
  // Section 10 outbox. opts.emailProvider = { name, send({to, subject, body}) };
  // without one, every email is logged, not sent.
  const outbox = createOutbox({ db, clock, provider: opts.emailProvider || null, log: (m) => console.error(m) });
  outbox.deliverQueued();
  const linkTo = (p) => `${google.baseUrl || ''}${p}`;

  // ------------------------------------------------------------ helpers
  const tzOf = () => (repo.getSettings(db) || {}).time_zone || 'America/New_York';

  // R5: the hourly job. It is always available as an HTTP endpoint and a "Run
  // job now" button. The in-process hourly timer is on by default in
  // production and off in development (where the clock is moved by hand);
  // HOURLY_JOB=on|off or opts.hourlyJob overrides that.
  const jobs = createJobs({ db, clock, outbox, tzOf, linkTo, log: (m) => console.error(m) });
  const envTimer = process.env.HOURLY_JOB ? /^(on|1|true)$/i.test(process.env.HOURLY_JOB) : production;
  if (opts.hourlyJob ?? envTimer) jobs.startTimer();
  const jobToken = opts.jobToken ?? process.env.JOB_TOKEN ?? '';
  const ev = (ctx, type, data) => repo.addEvent(db, clock, ctx.user ? ctx.user.id : null, type, data);

  function parseCookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }
  function cookieHeader(name, value, maxAgeSec) {
    return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${production ? '; Secure' : ''}`;
  }

  // Sessions use real time (not the dev clock) so moving the clock never signs people out.
  function currentUser(req) {
    const token = parseCookies(req)[SESSION_COOKIE];
    if (!token) return null;
    const s = db.get('SELECT * FROM session WHERE token_hash = ?', sha256(token));
    if (!s || new Date(s.expires_at).getTime() < Date.now()) return null;
    const p = repo.person(db, s.person_id);
    if (!p || !p.active) return null;
    return p;
  }

  // The single sign-in gate used by Google sign-in and the dev switcher.
  function signInEmail(email) {
    const e = String(email || '').trim().toLowerCase();
    const domain = e.includes('@') ? e.split('@').pop() : '';
    if (!e || domain !== companyDomain) return { ok: false, detail: `Only @${companyDomain} accounts can sign in.` };
    const p = repo.personByEmail(db, e);
    if (!p || !p.active) return { ok: false, detail: `${e} is not an active person in this app.` };
    const token = randomToken();
    const now = new Date();
    db.run('INSERT INTO session (token_hash, person_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      sha256(token), p.id, now.toISOString(), new Date(now.getTime() + SESSION_DAYS * 86400000).toISOString());
    return { ok: true, person: p, token };
  }

  function send(res, status, body, headers = {}) {
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(body);
  }
  function sendJson(res, status, obj, headers = {}) {
    send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  }
  function redirect(ctx, url, headers = {}) {
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, redirect: url, ...(ctx.jsonExtra || {}) }, headers);
    ctx.res.writeHead(303, { Location: url, 'Cache-Control': 'no-store', ...headers });
    ctx.res.end();
  }
  function page(ctx, status, html) { send(ctx.res, status, html); }
  // Refusal: re-render a page with the error (HTML), or JSON {ok:false,error}.
  function refuse(ctx, status, message, renderHtml) {
    if (ctx.wantsJson) return sendJson(ctx.res, status, { ok: false, error: Array.isArray(message) ? message.join(' ') : message, errors: Array.isArray(message) ? message : undefined });
    return page(ctx, status, renderHtml ? renderHtml() : V.errorPage(ctx, status, message));
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let tooLarge = false;
      req.on('data', (c) => {
        size += c.length;
        if (size > HARD_LIMIT) { req.destroy(); return; }
        if (size > BODY_LIMIT) { tooLarge = true; chunks.length = 0; return; }
        chunks.push(c);
      });
      req.on('end', () => resolve({ buf: Buffer.concat(chunks), tooLarge }));
      req.on('error', reject);
    });
  }

  function devInfo(ctx) {
    if (production) return null;
    const tz = ctx.tz;
    const now = clock.now();
    const off = clock.offsetMs;
    let offsetLabel = '';
    if (Math.abs(off) >= 60000) {
      const mins = Math.round(off / 60000);
      const d = Math.trunc(mins / 1440);
      const hh = Math.trunc((mins % 1440) / 60);
      const mm = mins % 60;
      offsetLabel = `clock moved ${mins >= 0 ? '+' : '−'}${[d ? `${Math.abs(d)}d` : '', hh ? `${Math.abs(hh)}h` : '', mm ? `${Math.abs(mm)}m` : ''].filter(Boolean).join(' ')}`;
    }
    return {
      people: repo.people(db), tz, nowIso: now.toISOString(), nowLocal: fmtDateTime(now.toISOString(), tz),
      nowInput: `${localDateStr(now, tz)}T${localTimeStr(now, tz)}`, offsetLabel,
    };
  }

  const sitesList = () => repo.sites(db);
  const peopleById = () => Object.fromEntries(repo.people(db).map((p) => [p.id, p]));
  const siteName = (id) => { const s = repo.site(db, id); return s ? s.name : 'Removed site'; };

  function loadInspection(ctx, num) {
    const insp = repo.inspectionByNumber(db, num);
    if (!insp) throw new HttpError(404, `Inspection ${num} was not found.`);
    if (!perms.canSeeInspection(ctx.user, insp, sitesList())) {
      throw new HttpError(403, `You don't have access to inspection ${insp.number}.`);
    }
    const tpl = repo.templateVersion(db, insp.template_id, insp.template_version);
    if (!tpl) throw new HttpError(500, 'The template version for this inspection is missing.');
    return { insp, tpl };
  }

  function requireAdmin(ctx) {
    if (!perms.isAdmin(ctx.user)) throw new HttpError(403, 'Only admins can do this.');
  }

  // ------------------------------------------------------------ auth routes
  function getLogin(ctx) {
    if (ctx.user && !ctx.query.error) return redirect(ctx, '/');
    const err = ctx.query.error === 'not_added' ? NOT_ADDED : ctx.query.error ? String(ctx.query.error).slice(0, 200) : null;
    page(ctx, 200, V.loginPage(ctx, { error: err, detail: ctx.query.detail ? String(ctx.query.detail).slice(0, 200) : null, googleConfigured, domain: companyDomain }));
  }

  function postLogout(ctx) {
    const token = parseCookies(ctx.req)[SESSION_COOKIE];
    if (token) db.run('DELETE FROM session WHERE token_hash = ?', sha256(token));
    redirect(ctx, '/login', { 'Set-Cookie': cookieHeader(SESSION_COOKIE, '', 0) });
  }

  function finishSignIn(ctx, email) {
    const r = signInEmail(email);
    if (!r.ok) {
      ctx.user = null;
      if (ctx.wantsJson) return sendJson(ctx.res, 403, { ok: false, error: NOT_ADDED, detail: r.detail });
      return page(ctx, 403, V.loginPage(ctx, { error: NOT_ADDED, detail: r.detail, googleConfigured, domain: companyDomain }));
    }
    ctx.user = r.person;
    repo.addEvent(db, clock, r.person.id, 'person.signed_in', { email: r.person.email, via: ctx.signInVia || 'google' });
    ctx.jsonExtra = { person: { id: r.person.id, name: r.person.name, email: r.person.email, role: r.person.role } };
    return redirect(ctx, '/', { 'Set-Cookie': cookieHeader(SESSION_COOKIE, r.token, SESSION_DAYS * 86400) });
  }

  function getGoogleStart(ctx) {
    if (!googleConfigured) throw new HttpError(400, 'Google sign-in is not configured on this server.');
    const state = randomToken(16);
    const params = new URLSearchParams({
      client_id: google.clientId, redirect_uri: `${google.baseUrl}/auth/google/callback`, response_type: 'code',
      scope: 'openid email profile', state, hd: companyDomain, prompt: 'select_account',
    });
    ctx.res.writeHead(302, { Location: `https://accounts.google.com/o/oauth2/v2/auth?${params}`, 'Set-Cookie': cookieHeader('insp_oauth_state', state, 600) });
    ctx.res.end();
  }

  async function getGoogleCallback(ctx) {
    if (!googleConfigured) throw new HttpError(400, 'Google sign-in is not configured on this server.');
    const state = parseCookies(ctx.req).insp_oauth_state;
    if (!state || state !== ctx.query.state || !ctx.query.code) throw new HttpError(400, 'Sign-in expired. Try again.');
    const resp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: ctx.query.code, client_id: google.clientId, client_secret: google.clientSecret, redirect_uri: `${google.baseUrl}/auth/google/callback`, grant_type: 'authorization_code' }),
    });
    if (!resp.ok) throw new HttpError(400, 'Google sign-in failed. Try again.');
    const tok = await resp.json();
    // The ID token came straight from Google's token endpoint over TLS, so its claims can be read directly.
    let claims;
    try { claims = JSON.parse(Buffer.from(String(tok.id_token).split('.')[1], 'base64url').toString('utf8')); } catch { throw new HttpError(400, 'Google sign-in failed. Try again.'); }
    const okIss = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
    if (!okIss || claims.aud !== google.clientId || Number(claims.exp) * 1000 < Date.now() || claims.email_verified !== true) {
      throw new HttpError(400, 'Google sign-in failed. Try again.');
    }
    if (claims.hd !== companyDomain) {
      return page(ctx, 403, V.loginPage(ctx, { error: NOT_ADDED, detail: `Only @${companyDomain} accounts can sign in.`, googleConfigured, domain: companyDomain }));
    }
    ctx.signInVia = 'google';
    return finishSignIn(ctx, claims.email);
  }

  // ------------------------------------------------------------ dev routes
  function devGuard() { if (production) throw new HttpError(404, 'Not found.'); }

  function backUrl(ctx, fallback = '/') {
    const ref = ctx.req.headers.referer;
    if (!ref) return fallback;
    try {
      const u = new URL(ref);
      if (u.host !== ctx.req.headers.host) return fallback;
      if (u.pathname.startsWith('/dev/')) return fallback;
      return u.pathname + u.search;
    } catch { return fallback; }
  }

  function postDevLogin(ctx) {
    devGuard();
    ctx.signInVia = 'dev';
    return finishSignIn(ctx, str(ctx.body.email));
  }

  function clockState() {
    const tz = tzOf();
    const now = clock.now();
    return { ok: true, now: now.toISOString(), now_local: fmtDateTime(now.toISOString(), tz), time_zone: tz, today: localDateStr(now, tz), offset_ms: clock.offsetMs };
  }

  function parseClockSet(value, tz) {
    const v = String(value).trim();
    if (/(Z|[+-]\d\d:?\d\d)$/i.test(v) && /T/.test(v)) {
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::\d\d)?)?$/.exec(v);
    if (!m) return null;
    return zonedToUtc(+m[1], +m[2], +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0, tz);
  }

  function applyClock(ctx) {
    const b = ctx.body;
    const tz = tzOf();
    if (str(b.real) === '1' || str(b.real) === 'true') { clock.setOffset(0); return null; }
    if (str(b.set)) {
      const d = parseClockSet(str(b.set), tz);
      if (!d) return 'Use a date like 2026-10-15T21:01 (company time) or an ISO time with Z.';
      clock.setTo(d);
      return null;
    }
    let ms = 0;
    if (str(b.advance)) {
      const m = /^(-?\d+(?:\.\d+)?)\s*(m|min|minutes?|h|hours?|d|days?|w|weeks?)$/i.exec(str(b.advance));
      if (!m) return 'Use advance like 30m, 1h, 1d or 1w.';
      const unit = m[2][0].toLowerCase();
      ms = Number(m[1]) * { m: 60000, h: 3600000, d: 86400000, w: 604800000 }[unit];
    } else if (str(b.minutes) || str(b.hours) || str(b.days)) {
      ms = (Number(str(b.minutes)) || 0) * 60000 + (Number(str(b.hours)) || 0) * 3600000 + (Number(str(b.days)) || 0) * 86400000;
    } else {
      return 'Say how to move the clock: advance, minutes/hours/days, set or real.';
    }
    if (!Number.isFinite(ms)) return 'That is not a valid amount of time.';
    clock.advance(ms);
    return null;
  }

  function postDevClock(ctx) {
    devGuard();
    const before = clock.now().toISOString();
    const err = applyClock(ctx);
    if (err) return refuse(ctx, 400, err);
    repo.addEvent(db, clock, ctx.user ? ctx.user.id : null, 'dev.clock_changed', { from: before, to: clock.now().toISOString() });
    ctx.jsonExtra = clockState();
    return redirect(ctx, backUrl(ctx));
  }

  function getDevClock(ctx) { devGuard(); sendJson(ctx.res, 200, clockState()); }

  function resetToSeed() {
    db.run('DELETE FROM app_meta WHERE key = ?', LAST_RUN_KEY);
    db.dropData();
    photos.wipePhotos(photoDir);
    return seed(db, clock, photoDir);
  }

  function postDevReset(ctx) {
    devGuard();
    if (str(ctx.body.at)) {
      const d = parseClockSet(str(ctx.body.at), 'America/New_York');
      if (!d) return refuse(ctx, 400, 'Use at like 2026-10-15T09:00 (America/New_York) or an ISO time with Z.');
      clock.setTo(d);
    }
    const r = resetToSeed();
    repo.addEvent(db, clock, ctx.user ? ctx.user.id : null, 'dev.reset', { today: r.today });
    ctx.user = currentUser(ctx.req);
    ctx.jsonExtra = { ...clockState(), seeded_today: r.today };
    return redirect(ctx, ctx.user ? '/' : '/login');
  }

  // ------------------------------------------------------------ hourly job (R5)
  function jobResultJson(r) { return { ok: true, result: r }; }

  function renderJobResult(ctx, result) {
    if (ctx.wantsJson) return sendJson(ctx.res, 200, jobResultJson(result));
    return page(ctx, 200, V.jobResultPage(ctx, { result, peopleById: peopleById() }));
  }

  // POST /jobs/hourly: for a cron or an admin. A cron sends
  // "Authorization: Bearer <JOB_TOKEN>" (when JOB_TOKEN is set).
  function postJobHourly(ctx) {
    const auth = String(ctx.req.headers.authorization || '');
    const byToken = Boolean(jobToken) && auth === `Bearer ${jobToken}`;
    if (!byToken) {
      if (!ctx.user) throw new HttpError(401, 'Sign in first, or send the job token.');
      if (!perms.canRunJobs(ctx.user)) throw new HttpError(403, 'Only admins can run the hourly job.');
    }
    const result = jobs.runHourly({ trigger: byToken ? 'token' : 'admin', actorId: ctx.user ? ctx.user.id : null });
    return renderJobResult(ctx, result);
  }

  // Development control: "Run job now" in the dev bar (anyone, development only).
  function postDevJobHourly(ctx) {
    devGuard();
    const result = jobs.runHourly({ trigger: 'dev', actorId: ctx.user ? ctx.user.id : null });
    return renderJobResult(ctx, result);
  }

  // GET /jobs/hourly: the last run's result (admins; anyone in development).
  function getJobHourly(ctx) {
    if (production || !ctx.dev) { if (!perms.canRunJobs(ctx.user)) throw new HttpError(403, 'Only admins can see job runs.'); }
    const result = jobs.lastRun();
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, result });
    return page(ctx, 200, V.jobResultPage(ctx, { result, peopleById: peopleById(), last: true }));
  }

  // ------------------------------------------------------------ Today (section 9, screen 1)
  const TODAY_GROUPS = ['overdue', 'due_today', 'in_progress', 'upcoming'];
  function todayData(ctx) {
    const sites = sitesList();
    const people = peopleById();
    const tz = ctx.tz;
    const now = clock.now();
    const today = localDateStr(now, tz);
    const upcomingEnd = addDays(today, 7);
    const tplNames = {};
    for (const r of db.all('SELECT id, name, version FROM template')) tplNames[`${r.id}@${r.version}`] = r.name;
    const rows = [];
    for (const insp of repo.inspections(db)) {
      if (insp.status !== 'due' && insp.status !== 'in_progress') continue;
      if (!perms.canSeeInspection(ctx.user, insp, sites)) continue;
      let group = null;
      if (insp.due_at) {
        const d = localDateStr(new Date(insp.due_at), tz);
        if (d < today) group = 'overdue';
        else if (d === today) group = 'due_today';
        else if (d <= upcomingEnd) group = 'upcoming';
      } else if (insp.status === 'in_progress' && insp.inspector_id === ctx.user.id) {
        group = 'in_progress';
      }
      if (!group) continue;
      rows.push({
        insp, group,
        overdue: Boolean(insp.due_at && Date.parse(insp.due_at) < now.getTime()),
        missedAt: S.missedAt(insp),
        templateName: tplNames[`${insp.template_id}@${insp.template_version}`] || insp.template_id,
        siteName: (sites.find((s) => s.id === insp.site_id) || {}).name || 'Removed site',
        inspectorName: people[insp.inspector_id] ? people[insp.inspector_id].name : 'Unassigned',
        canStart: perms.canStartInspection(ctx.user, insp, sites),
        canContinue: perms.canEditInspection(ctx.user, insp, sites),
        canMarkClosed: perms.canMarkSiteClosed(ctx.user, insp, sites),
      });
    }
    rows.sort((a, b) => (TODAY_GROUPS.indexOf(a.group) - TODAY_GROUPS.indexOf(b.group))
      || String(a.insp.due_at || a.insp.started_at || '').localeCompare(String(b.insp.due_at || b.insp.started_at || ''))
      || a.siteName.localeCompare(b.siteName) || a.insp.number.localeCompare(b.insp.number));
    const names = Object.fromEntries(sites.map((x) => [x.id, x.name]));
    const mine = repo.actions(db).filter((a) => a.status === 'open' && a.assignee_id === ctx.user.id && perms.canSeeAction(ctx.user, a, sites));
    const actions = decorateActions(ctx, engine.sortActions(mine, today, (id) => names[id] || '~'));
    return {
      today, now, rows, actions,
      startTemplates: repo.publishedTemplates(db), startSites: sites.filter((s) => perms.canRunAtSite(ctx.user, s.id, sites)),
    };
  }

  function getToday(ctx) {
    const d = todayData(ctx);
    if (ctx.wantsJson) {
      return sendJson(ctx.res, 200, {
        ok: true, today: d.today, now: d.now.toISOString(),
        inspections: d.rows.map((r) => ({
          number: r.insp.number, group: r.group, template: r.templateName, version: r.insp.template_version, site: r.siteName, site_id: r.insp.site_id,
          inspector: r.inspectorName, inspector_id: r.insp.inspector_id, status: r.insp.status, due_at: r.insp.due_at, overdue: r.overdue, missed_at: r.missedAt,
          schedule_id: r.insp.schedule_id, can_start: r.canStart, can_continue: r.canContinue, can_mark_site_closed: r.canMarkClosed,
        })),
        actions: d.actions.map(actionJson),
      });
    }
    page(ctx, ctx.pageStatus || 200, V.todayPage(ctx, { ...d, error: ctx.pageError, notice: ctx.query.notice }));
  }

  // Section 13: the manager marks a scheduled inspection "site closed"; it
  // counts as neither completed nor missed.
  function postSiteClosed(ctx, num) {
    const { insp } = loadInspection(ctx, num);
    if (!insp.schedule_id) return refuse(ctx, 400, `${insp.number} wasn't created by a schedule, so it can't be marked site closed.`);
    if (insp.status !== 'due' && insp.status !== 'missed') {
      return refuse(ctx, 400, `${insp.number} is ${(V.STATUS_LABEL[insp.status] || insp.status).toLowerCase()}, so it can't be marked site closed.`);
    }
    if (!perms.canMarkSiteClosed(ctx.user, insp, sitesList())) return refuse(ctx, 403, `Only the site's manager or an admin can mark ${insp.number} site closed.`);
    db.tx(() => {
      const upd = db.run("UPDATE inspection SET status = 'site_closed' WHERE id = ? AND status IN ('due', 'missed')", insp.id);
      if (Number(upd.changes) !== 1) throw new HttpError(400, `${insp.number} has changed. Reload and try again.`);
      ev(ctx, 'inspection.site_closed', { inspection_id: insp.id, number: insp.number, previous_status: insp.status, schedule_id: insp.schedule_id, due_at: insp.due_at });
    });
    ctx.jsonExtra = { number: insp.number, status: 'site_closed' };
    const back = str(ctx.body.from) === 'today' ? '/' : `/inspections/${insp.number}`;
    redirect(ctx, `${back}?notice=${encodeURIComponent(`${insp.number} marked site closed.`)}`);
  }

  // ------------------------------------------------------------ schedules (section 7, screen 6)
  function scheduleChoices(current) {
    const templates = repo.publishedTemplates(db);
    if (current && current.template_id && !templates.some((t) => t.id === current.template_id)) {
      const t = db.get('SELECT id, name, MAX(version) AS version FROM template WHERE id = ?', current.template_id);
      if (t && t.id) templates.push({ ...t, unpublished: true });
    }
    return { templates, sites: sitesList(), people: repo.people(db).filter((p) => p.active || (current && p.id === current.assignee_id)) };
  }

  function scheduleRows() {
    const sites = sitesList();
    const people = peopleById();
    const now = clock.now();
    const tz = tzOf();
    return repo.schedules(db).map((sch) => {
      const tpl = repo.publishedVersion(db, sch.template_id) || repo.templateVersions(db, sch.template_id)[0];
      const site = sites.find((x) => x.id === sch.site_id);
      const assignee = people[sch.assignee_id];
      const next = sch.active ? S.nextOccurrence(sch, now, tz) : null;
      const last = repo.lastScheduledInspection(db, sch.id);
      const problems = [];
      if (!repo.publishedVersion(db, sch.template_id)) problems.push('Template not published: no inspections are created.');
      if (!site) problems.push('Site removed.');
      if (!assignee || !assignee.active) problems.push('Assignee inactive: inspections are created unassigned.');
      else if (site && !perms.canRunAtSite(assignee, sch.site_id, sites)) problems.push(`${assignee.name} doesn't work at ${site.name}: inspections are created unassigned.`);
      return {
        ...sch, template_name: tpl ? tpl.name : sch.template_id, site_name: site ? site.name : 'Removed site',
        assignee_name: assignee ? assignee.name : 'Unassigned', description: S.describe(sch), next, last, problems,
        sort: `${site ? site.name : '~'}|${tpl ? tpl.name : ''}`,
      };
    }).sort((a, b) => a.sort.localeCompare(b.sort) || a.id.localeCompare(b.id));
  }

  function schedulesPageHtml(ctx, extra = {}) {
    return V.schedulesPage(ctx, { rows: scheduleRows(), choices: scheduleChoices(null), lastRun: jobs.lastRun(), timerOn: jobs.timerRunning(), ...extra });
  }

  function getSchedules(ctx) {
    if (!perms.canManageSchedules(ctx.user)) throw new HttpError(403, 'Only admins can manage schedules.');
    if (ctx.wantsJson) {
      return sendJson(ctx.res, 200, {
        ok: true,
        schedules: scheduleRows().map(({ sort: _s, last, next, ...r }) => ({ ...r, next_due_at: next ? next.due_at : null, next_created_at: next ? next.create_at : null, last_inspection: last ? last.number : null })),
        last_run: jobs.lastRun(),
      });
    }
    page(ctx, 200, schedulesPageHtml(ctx, { notice: ctx.query.notice }));
  }

  function validateSchedule(ctx) {
    const { input, errors } = S.readScheduleInput(ctx.body);
    const sites = sitesList();
    if (!repo.publishedVersion(db, input.template_id)) errors.unshift('Choose a published template.');
    const site = sites.find((x) => x.id === input.site_id);
    if (!site) errors.unshift('Choose a site.');
    const assignee = input.assignee_id ? repo.person(db, input.assignee_id) : null;
    if (!assignee || !assignee.active) errors.push('Choose an active person to assign it to.');
    else if (site && !perms.canRunAtSite(assignee, site.id, sites)) errors.push(`${assignee.name} doesn't work at ${site.name}. Choose someone who can run inspections there.`);
    return { input, errors };
  }

  function postSchedule(ctx) {
    if (!perms.canManageSchedules(ctx.user)) throw new HttpError(403, 'Only admins can manage schedules.');
    const { input, errors } = validateSchedule(ctx);
    if (errors.length) return refuse(ctx, 400, errors, () => schedulesPageHtml(ctx, { error: errors, keep: input }));
    const id = newId('sch');
    db.tx(() => {
      db.run('INSERT INTO schedule (id, template_id, site_id, every, weekday, day_of_month, due_time, assignee_id, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, input.template_id, input.site_id, input.every, input.weekday, input.day_of_month, input.due_time, input.assignee_id, input.active ? 1 : 0);
      ev(ctx, 'schedule.created', { schedule_id: id, ...input });
    });
    ctx.jsonExtra = { schedule_id: id };
    redirect(ctx, `/schedules?notice=${encodeURIComponent('Schedule added. The hourly job creates its inspections.')}`);
  }

  function getScheduleEdit(ctx, id) {
    if (!perms.canManageSchedules(ctx.user)) throw new HttpError(403, 'Only admins can manage schedules.');
    const sch = repo.schedule(db, id);
    if (!sch) throw new HttpError(404, 'Schedule not found.');
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, schedule: sch });
    page(ctx, 200, V.scheduleEditPage(ctx, { sch, choices: scheduleChoices(sch) }));
  }

  function postScheduleUpdate(ctx, id) {
    if (!perms.canManageSchedules(ctx.user)) throw new HttpError(403, 'Only admins can manage schedules.');
    const sch = repo.schedule(db, id);
    if (!sch) throw new HttpError(404, 'Schedule not found.');
    const { input, errors } = validateSchedule(ctx);
    if (errors.length) return refuse(ctx, 400, errors, () => V.scheduleEditPage(ctx, { sch: { ...sch, ...input }, choices: scheduleChoices(sch), error: errors }));
    let reassigned = 0;
    db.tx(() => {
      db.run('UPDATE schedule SET template_id = ?, site_id = ?, every = ?, weekday = ?, day_of_month = ?, due_time = ?, assignee_id = ?, active = ? WHERE id = ?',
        input.template_id, input.site_id, input.every, input.weekday, input.day_of_month, input.due_time, input.assignee_id, input.active ? 1 : 0, id);
      // Inspections this schedule already created but nobody has started follow the new assignee.
      if (input.assignee_id !== sch.assignee_id) {
        reassigned = Number(db.run("UPDATE inspection SET inspector_id = ? WHERE schedule_id = ? AND status = 'due'", input.assignee_id, id).changes);
      }
      ev(ctx, 'schedule.updated', { schedule_id: id, before: sch, after: input, due_inspections_reassigned: reassigned });
    });
    redirect(ctx, `/schedules?notice=${encodeURIComponent(`Schedule saved.${reassigned ? ` ${reassigned} due inspection(s) reassigned.` : ''}`)}`);
  }

  // ------------------------------------------------------------ inspections
  function getInspections(ctx) {
    const sites = sitesList();
    const people = peopleById();
    const visibleSites = perms.visibleSiteIds(ctx.user, sites);
    const filters = { site: str(ctx.query.site), status: str(ctx.query.status) };
    const tplNames = {};
    for (const r of db.all('SELECT id, name, version FROM template')) tplNames[`${r.id}@${r.version}`] = r.name;
    let list = repo.inspections(db).filter((i) => perms.canSeeInspection(ctx.user, i, sites));
    if (filters.site) list = list.filter((i) => i.site_id === filters.site);
    if (filters.status) list = list.filter((i) => i.status === filters.status);
    const rows = list.slice(0, 300).map((insp) => ({
      insp,
      templateName: tplNames[`${insp.template_id}@${insp.template_version}`] || insp.template_id,
      siteName: (sites.find((s) => s.id === insp.site_id) || {}).name || 'Removed site',
      inspectorName: people[insp.inspector_id] ? people[insp.inspector_id].name : '—',
      canStart: perms.canStartInspection(ctx.user, insp, sites),
    }));
    if (ctx.wantsJson) {
      return sendJson(ctx.res, 200, { ok: true, inspections: rows.map((r) => ({ number: r.insp.number, template: r.templateName, version: r.insp.template_version, site: r.siteName, site_id: r.insp.site_id, inspector: r.inspectorName, status: r.insp.status, due_at: r.insp.due_at, completed_at: r.insp.completed_at, score_percent: r.insp.score_percent })) });
    }
    const startSites = sites.filter((s) => perms.canRunAtSite(ctx.user, s.id, sites));
    page(ctx, ctx.pageStatus || 200, V.inspectionsPage(ctx, {
      rows, startTemplates: repo.publishedTemplates(db), startSites, filters,
      sites: sites.filter((s) => visibleSites.has(s.id)), error: ctx.pageError, notice: ctx.query.notice,
    }));
  }

  function postStartInspection(ctx) {
    const sites = sitesList();
    const siteId = str(ctx.body.site_id);
    const templateId = str(ctx.body.template_id);
    const site = sites.find((s) => s.id === siteId);
    const fail = (status, msg) => {
      if (ctx.wantsJson) return refuse(ctx, status, msg);
      ctx.pageError = msg; ctx.pageStatus = status; ctx.query = {};
      return str(ctx.body.from) === 'today' ? getToday(ctx) : getInspections(ctx);
    };
    if (!site) return fail(400, 'Choose a site.');
    if (!perms.canRunAtSite(ctx.user, siteId, sites)) return fail(403, `You can't start inspections at ${site.name}.`);
    const tpl = repo.publishedVersion(db, templateId);
    if (!tpl) return fail(400, 'Choose a published template.');
    const now = clock.now().toISOString();
    const id = newId('ins');
    const number = db.tx(() => {
      const num = repo.nextNumber(db, 'inspection', 'I');
      db.run(`INSERT INTO inspection (id, number, template_id, template_version, site_id, inspector_id, schedule_id, due_at, started_at, completed_at, status, score_percent, signature)
              VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, 'in_progress', NULL, NULL)`, id, num, tpl.id, tpl.version, siteId, ctx.user.id, now);
      ev(ctx, 'inspection.started', { inspection_id: id, number: num, template_id: tpl.id, template_version: tpl.version, site_id: siteId, by_hand: true });
      return num;
    });
    ctx.jsonExtra = { number };
    redirect(ctx, `/inspections/${number}`);
  }

  function postStartScheduled(ctx, num) {
    const { insp } = loadInspection(ctx, num);
    if (insp.status !== 'due') return refuse(ctx, 400, `${insp.number} is ${insp.status.replace('_', ' ')}, so it can't be started.`);
    if (!perms.canStartInspection(ctx.user, insp, sitesList())) return refuse(ctx, 403, `You can't start ${insp.number}.`);
    const tpl = repo.publishedVersion(db, insp.template_id);
    if (!tpl) return refuse(ctx, 400, 'This template is no longer published.');
    db.tx(() => {
      db.run("UPDATE inspection SET status = 'in_progress', started_at = ?, inspector_id = ?, template_version = ? WHERE id = ? AND status = 'due'",
        clock.now().toISOString(), ctx.user.id, tpl.version, insp.id);
      ev(ctx, 'inspection.started', { inspection_id: insp.id, number: insp.number, template_version: tpl.version, schedule_id: insp.schedule_id });
    });
    ctx.jsonExtra = { number: insp.number };
    redirect(ctx, `/inspections/${insp.number}`);
  }

  function screenData(ctx, insp, tpl, extra = {}) {
    const answers = repo.answersMap(db, insp.id);
    const people = peopleById();
    const stats = engine.scoreInspection(tpl.sections, answers, { signature: insp.signature });
    const rep = repeatInfo(insp);
    return {
      insp, tpl, answers, stats, siteName: siteName(insp.site_id), repeatIds: rep.ids, previous: rep.previous,
      inspectorName: people[insp.inspector_id] ? people[insp.inspector_id].name : '—',
      editable: perms.canEditInspection(ctx.user, insp, sitesList()),
      sectionIndex: Number.parseInt(str(ctx.query.s ?? ctx.body.s), 10) || 0,
      ...extra,
    };
  }

  function renderScreen(ctx, insp, tpl, extra) {
    const d = screenData(ctx, insp, tpl, extra);
    return V.inspectionScreen(ctx, d);
  }

  function getInspection(ctx, num) {
    const { insp, tpl } = loadInspection(ctx, num);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, inspectionJson(ctx, insp, tpl));
    if (insp.status === 'completed') return redirect(ctx, `/inspections/${insp.number}/report`);
    if (insp.status === 'due' || insp.status === 'missed' || insp.status === 'site_closed') {
      const people = peopleById();
      const sites = sitesList();
      return page(ctx, 200, V.scheduledPage(ctx, {
        insp, tpl, siteName: siteName(insp.site_id), inspectorName: people[insp.inspector_id] ? people[insp.inspector_id].name : 'Unassigned',
        canStart: perms.canStartInspection(ctx.user, insp, sites), canMarkClosed: perms.canMarkSiteClosed(ctx.user, insp, sites),
        missedAt: S.missedAt(insp), notice: ctx.query.notice,
      }));
    }
    page(ctx, 200, renderScreen(ctx, insp, tpl, {}));
  }

  function inspectionJson(ctx, insp, tpl) {
    const answers = repo.answersMap(db, insp.id);
    const stats = engine.scoreInspection(tpl.sections, answers, { signature: insp.signature });
    const rep = repeatInfo(insp);
    return {
      ok: true,
      inspection: { ...insp, signature: insp.signature ? { name: insp.signature.name, signed_at: insp.signature.signed_at } : null },
      template: { id: tpl.id, name: tpl.name, version: tpl.version, sections: tpl.sections },
      answers: Object.values(answers),
      failed_question_ids: engine.orderFailed(tpl.sections, stats.failed).map((q) => q.id),
      failed_count: stats.failedCount,
      score_so_far: stats.percent,
      repeat_failure_question_ids: rep.ids,
      previous_inspection: rep.previous ? rep.previous.number : null,
      actions: repo.actionsForInspection(db, insp.id).map((a) => ({ ...a, overdue: engine.isOverdue(a, localDateStr(clock.now(), tzOf())), repeat_failure: rep.ids.includes(a.question_id) })),
    };
  }

  // Shared guard for changes to an inspection's answers.
  function editableInspection(ctx, num) {
    const { insp, tpl } = loadInspection(ctx, num);
    if (insp.status === 'completed') throw new HttpError(400, `${insp.number} is completed. Completed inspections are read-only.`);
    if (insp.status === 'missed') throw new HttpError(400, `${insp.number} was missed (not completed within 12 hours of its due time), so it can't be changed.`);
    if (insp.status === 'site_closed') throw new HttpError(400, `${insp.number} was marked site closed, so it can't be changed.`);
    if (insp.status !== 'in_progress') throw new HttpError(400, `${insp.number} hasn't been started.`);
    if (!perms.canEditInspection(ctx.user, insp, sitesList())) throw new HttpError(403, 'Only the inspector who started this inspection can change its answers.');
    return { insp, tpl };
  }

  function answerRedirect(insp, ctx, qid) {
    const s = Number.parseInt(str(ctx.body.s), 10) || 0;
    return `/inspections/${insp.number}?s=${s}#q-${qid}`;
  }

  function postAnswer(ctx, num) {
    const { insp, tpl } = editableInspection(ctx, num);
    const qid = str(ctx.body.question_id);
    const q = engine.findQuestion(tpl.sections, qid);
    const fail = (status, msg) => refuse(ctx, status, msg, () => renderScreen(ctx, insp, tpl, { error: msg }));
    if (ctx.bodyTooLarge) return fail(400, 'Photos can be up to 10 MB.');
    if (!q) return fail(400, 'That question is not part of this inspection.');
    const existing = repo.answersMap(db, insp.id)[qid];
    const a = existing ? { ...existing } : { inspection_id: insp.id, question_id: qid, value: null, not_applicable: false, failed: false, note: null, photos: [] };
    const op = str(ctx.body.op) || 'answer';
    let evType;
    let evData = { inspection_id: insp.id, number: insp.number, question_id: qid };
    if (op === 'note') {
      const note = str(ctx.body.note).trim();
      if (note.length > 2000) return fail(400, 'Notes can be up to 2,000 characters.');
      a.note = note || null;
      evType = 'answer.note_saved';
    } else if (op === 'photo') {
      const file = ctx.files.find((f) => f.field === 'photo');
      const r = photos.savePhoto(photoDir, insp.id, file, { by: ctx.user.id, at: clock.now().toISOString() });
      if (!r.ok) return fail(400, r.error);
      a.photos = [...(a.photos || []), r.meta];
      evType = 'answer.photo_added';
      evData = { ...evData, photo_id: r.meta.id, size: r.meta.size };
    } else if (op === 'remove_photo') {
      const pid = str(ctx.body.photo_id);
      if (!(a.photos || []).some((p) => p.id === pid)) return fail(400, 'That photo is not on this question.');
      a.photos = a.photos.filter((p) => p.id !== pid);
      photos.deletePhotoFile(photoDir, insp.id, pid);
      evType = 'answer.photo_removed';
      evData = { ...evData, photo_id: pid };
    } else {
      const choice = str(ctx.body.choice) || 'answer';
      if (choice === 'na') {
        if (!engine.naAllowed(q)) return fail(400, `“${q.text}” can't be marked not applicable.`);
        a.not_applicable = true;
        a.value = null;
        evType = 'answer.marked_not_applicable';
      } else if (choice === 'clear') {
        a.not_applicable = false;
        a.value = null;
        evType = 'answer.cleared';
      } else {
        const rawValue = choice === 'answer' ? str(ctx.body.value) : choice;
        const pv = engine.parseValue(q, rawValue);
        if (!pv.ok) return fail(400, pv.error);
        a.value = pv.value;
        a.not_applicable = false;
        evType = 'answer.saved';
        evData = { ...evData, value: pv.value };
      }
    }
    a.failed = !a.not_applicable && engine.isFailedValue(q, a.value);
    db.tx(() => {
      repo.upsertAnswer(db, a);
      ev(ctx, evType, { ...evData, failed: a.failed });
    });
    ctx.jsonExtra = { failed: a.failed };
    redirect(ctx, answerRedirect(insp, ctx, qid));
  }

  function postSignature(ctx, num) {
    const { insp, tpl } = editableInspection(ctx, num);
    const sigQ = engine.questionsOf(tpl.sections).find((q) => q.kind === 'signature');
    const fail = (status, msg) => refuse(ctx, status, msg, () => renderScreen(ctx, insp, tpl, { error: msg }));
    if (!sigQ) return fail(400, 'This template does not ask for a signature.');
    if (str(ctx.body.op) === 'clear') {
      db.tx(() => {
        db.run('UPDATE inspection SET signature = NULL WHERE id = ?', insp.id);
        repo.upsertAnswer(db, { inspection_id: insp.id, question_id: sigQ.id, value: null, not_applicable: false, failed: false, note: null, photos: [] });
        ev(ctx, 'inspection.signature_removed', { inspection_id: insp.id, number: insp.number });
      });
      return redirect(ctx, answerRedirect(insp, ctx, sigQ.id));
    }
    const name = str(ctx.body.name).trim();
    if (!name) return fail(400, 'Type your name to sign.');
    if (name.length > 120) return fail(400, 'That name is too long.');
    let image = str(ctx.body.image).trim() || null;
    if (image && (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(image) || image.length > 400000)) return fail(400, 'The drawn signature could not be read. Clear it and sign again.');
    const signature = { name, image, signed_at: clock.now().toISOString(), by: ctx.user.id };
    db.tx(() => {
      db.run('UPDATE inspection SET signature = ? WHERE id = ?', JSON.stringify(signature), insp.id);
      repo.upsertAnswer(db, { inspection_id: insp.id, question_id: sigQ.id, value: 'signed', not_applicable: false, failed: false, note: null, photos: [] });
      ev(ctx, 'inspection.signed', { inspection_id: insp.id, number: insp.number, name });
    });
    redirect(ctx, answerRedirect(insp, ctx, sigQ.id));
  }

  // R2 + R3: completion rules and scoring on the server. Section 6 and R7:
  // completing creates one action per failed answer and flags repeat failures,
  // and their emails (section 10) are written to the outbox in the same change.
  function postComplete(ctx, num) {
    const { insp, tpl } = editableInspection(ctx, num);
    const answers = repo.answersMap(db, insp.id);
    const errors = engine.completionErrors(tpl.sections, answers, { signature: insp.signature });
    if (errors.length) {
      if (ctx.wantsJson) return sendJson(ctx.res, 400, { ok: false, error: errors.map((e) => e.message).join(' '), errors });
      const firstSection = errors[0].sectionIndex;
      ctx.query.s = String(firstSection);
      ctx.body.s = String(firstSection);
      return page(ctx, 400, renderScreen(ctx, insp, tpl, { errors, sectionIndex: firstSection }));
    }
    const stats = engine.scoreInspection(tpl.sections, answers, { signature: insp.signature });
    const nowDate = clock.now();
    const now = nowDate.toISOString();
    const tz = tzOf();
    const settings = repo.getSettings(db);
    const site = repo.site(db, insp.site_id);
    const siteLabel = site ? site.name : 'Removed site';
    const created = [];
    let repeats = [];
    let previous = null;
    const queued = [];
    db.tx(() => {
      for (const q of engine.questionsOf(tpl.sections)) {
        const a = answers[q.id];
        if (a) repo.upsertAnswer(db, { ...a, failed: !a.not_applicable && engine.isFailedValue(q, a.value) });
      }
      const upd = db.run("UPDATE inspection SET status = 'completed', completed_at = ?, score_percent = ? WHERE id = ? AND status = 'in_progress'", now, stats.percent, insp.id);
      if (Number(upd.changes) !== 1) throw new HttpError(400, `${insp.number} is already completed.`);
      const done = { ...insp, status: 'completed', completed_at: now };
      previous = repo.previousCompletedInspection(db, done);
      repeats = engine.repeatFailureIds(stats.failed, previous ? repo.failedQuestionIds(db, previous.id) : []);
      ev(ctx, 'inspection.completed', {
        inspection_id: insp.id, number: insp.number, score_percent: stats.percent, failed_question_ids: stats.failed,
        repeat_failure_question_ids: repeats, previous_inspection: previous ? previous.number : null, schedule_id: insp.schedule_id,
      });

      // Section 6: one action per failed answer, assigned to the site manager.
      const planned = engine.actionsForFailures(tpl.sections, stats.failed, {
        completedOn: localDateStr(nowDate, tz), dueDaysHigh: settings.action_due_days_high, dueDaysNormal: settings.action_due_days_normal,
      });
      const manager = site ? repo.person(db, site.manager_id) : null;
      for (const pa of planned) {
        const action = {
          id: newId('act'), number: repo.nextNumber(db, 'action', 'A'), inspection_id: insp.id, question_id: pa.question_id,
          site_id: insp.site_id, title: pa.title, priority: pa.priority, assignee_id: manager ? manager.id : null, due_on: pa.due_on, status: 'open',
        };
        db.run(`INSERT INTO action (id, number, inspection_id, question_id, site_id, title, priority, assignee_id, due_on, status, done_note, done_photos, done_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, '[]', NULL)`,
        action.id, action.number, action.inspection_id, action.question_id, action.site_id, action.title, action.priority, action.assignee_id, action.due_on);
        const repeat = repeats.includes(pa.question_id);
        ev(ctx, 'action.created', { action_id: action.id, number: action.number, inspection_id: insp.id, inspection: insp.number, question_id: pa.question_id, site_id: insp.site_id, title: action.title, priority: action.priority, assignee_id: action.assignee_id, due_on: action.due_on, repeat_failure: repeat });
        created.push({ ...action, repeat });
        // Section 10: "Action created" to the assignee.
        if (manager && manager.active) {
          const q = engine.findQuestion(tpl.sections, pa.question_id);
          const msg = actionCreatedEmail({
            action, siteName: siteLabel, inspection: insp, templateName: tpl.name, answerText: V.answerText(q, answers[q.id], insp.signature),
            note: answers[q.id] && answers[q.id].note, repeat, previousNumber: previous && previous.number, link: linkTo(`/actions/${action.number}`),
          });
          queued.push(outbox.queue(ctx.user.id, { ...msg, to_email: manager.email, data: { action_id: action.id, action: action.number } }));
        }
      }

      // Section 10 / R7: "Repeat failure" to every active admin.
      if (repeats.length) {
        const admins = repo.people(db).filter((p) => p.active && p.role === 'admin');
        for (const qid of repeats) {
          const q = engine.findQuestion(tpl.sections, qid);
          const ac = created.find((c) => c.question_id === qid);
          for (const admin of admins) {
            const msg = repeatFailureEmail({
              siteName: siteLabel, questionText: q.text, inspection: insp, templateName: tpl.name, previous, actionNumber: ac && ac.number,
              completedAt: now, tz, link: linkTo(`/inspections/${insp.number}/report`),
            });
            queued.push(outbox.queue(ctx.user.id, { ...msg, to_email: admin.email, data: { inspection: insp.number, question_id: qid, previous_inspection: previous && previous.number } }));
          }
        }
      }
    });
    // Sent after the change is saved; a failed email never undoes it.
    try { outbox.deliver(queued); } catch (e) { console.error(e); }
    ctx.jsonExtra = {
      number: insp.number, score_percent: stats.percent, failed_question_ids: stats.failed, repeat_failure_question_ids: repeats,
      actions: created.map((a) => ({ number: a.number, title: a.title, priority: a.priority, assignee_id: a.assignee_id, due_on: a.due_on, repeat_failure: a.repeat })),
    };
    const notice = created.length
      ? `Completed. ${created.length} corrective action${created.length > 1 ? 's' : ''} created (${created.map((a) => a.number).join(', ')})${repeats.length ? `; ${repeats.length} repeat failure${repeats.length > 1 ? 's' : ''}` : ''}.`
      : 'Completed. No failed answers, so no actions were needed.';
    redirect(ctx, `/inspections/${insp.number}/report?notice=${encodeURIComponent(notice)}`);
  }

  // R7 for one inspection: { previous, ids } (ids = repeat-failure question ids).
  function repeatInfo(insp) {
    const previous = repo.previousCompletedInspection(db, insp);
    const ids = engine.repeatFailureIds(repo.failedQuestionIds(db, insp.id), previous ? repo.failedQuestionIds(db, previous.id) : []);
    return { previous, ids };
  }

  function getReport(ctx, num) {
    const { insp, tpl } = loadInspection(ctx, num);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, inspectionJson(ctx, insp, tpl));
    const answers = repo.answersMap(db, insp.id);
    const stats = engine.scoreInspection(tpl.sections, answers, { signature: insp.signature });
    const actionsByQ = {};
    const sites = sitesList();
    const today = localDateStr(clock.now(), tzOf());
    for (const a of repo.actionsForInspection(db, insp.id)) {
      (actionsByQ[a.question_id] ||= []).push({ ...a, canOpen: perms.canSeeAction(ctx.user, a, sites), overdue: engine.isOverdue(a, today) });
    }
    const people = peopleById();
    const rep = repeatInfo(insp);
    page(ctx, 200, V.reportPage(ctx, {
      insp, tpl, answers, stats, actionsByQ, peopleById: people, siteName: siteName(insp.site_id), repeatIds: rep.ids, previous: rep.previous,
      notice: ctx.query.notice,
      inspectorName: people[insp.inspector_id] ? people[insp.inspector_id].name : '—',
    }));
  }

  // R6: photos are served only to people who can see the inspection.
  function getPhoto(ctx, num, photoId) {
    const { insp } = loadInspection(ctx, num);
    let meta = null;
    for (const a of Object.values(repo.answersMap(db, insp.id))) meta = meta || (a.photos || []).find((p) => p.id === photoId);
    if (!meta) for (const ac of repo.actionsForInspection(db, insp.id)) meta = meta || (ac.done_photos || []).find((p) => p.id === photoId);
    if (!meta) throw new HttpError(404, 'Photo not found.');
    const file = photos.photoFile(photoDir, insp.id, photoId);
    if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Photo not found.');
    sendPhoto(ctx, meta, fs.readFileSync(file));
  }

  function sendPhoto(ctx, meta, data) {
    ctx.res.writeHead(200, {
      'Content-Type': meta.type || 'application/octet-stream', 'Content-Length': data.length,
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `inline; filename="${String(meta.name || 'photo').replace(/"/g, '')}"`,
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    ctx.res.end(data);
  }

  // ------------------------------------------------------------ templates (R1)
  function templateStatus(versions) {
    if (versions.some((v) => v.status === 'published')) return 'published';
    if (versions.every((v) => v.status === 'draft')) return 'draft';
    return 'archived';
  }

  function getTemplates(ctx) {
    requireAdmin(ctx);
    const items = repo.templateIds(db).map((id) => {
      const versions = repo.templateVersions(db, id);
      const current = versions.find((v) => v.status === 'published') || null;
      const draft = versions.find((v) => v.status === 'draft') || null;
      return { id, name: (current || draft || versions[0]).name, current, draft, status: templateStatus(versions) };
    }).sort((a, b) => a.name.localeCompare(b.name));
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, templates: items.map((t) => ({ id: t.id, name: t.name, status: t.status, current_version: t.current ? t.current.version : null, draft_version: t.draft ? t.draft.version : null })) });
    page(ctx, 200, V.templatesPage(ctx, { items, notice: ctx.query.notice }));
  }

  function templatePageData(id) {
    const versions = repo.templateVersions(db, id);
    if (!versions.length) throw new HttpError(404, 'Template not found.');
    const counts = {};
    for (const r of db.all('SELECT template_version AS v, COUNT(*) AS n FROM inspection WHERE template_id = ? GROUP BY template_version', id)) counts[r.v] = r.n;
    for (const v of versions) v.inspectionCount = counts[v.version] || 0;
    return {
      id, versions, current: versions.find((v) => v.status === 'published') || null,
      draft: versions.find((v) => v.status === 'draft') || null, status: templateStatus(versions),
    };
  }

  function getTemplate(ctx, id) {
    requireAdmin(ctx);
    const d = templatePageData(id);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, id, status: d.status, current_version: d.current ? d.current.version : null, versions: d.versions });
    page(ctx, 200, V.templatePage(ctx, { ...d, notice: ctx.query.notice }));
  }

  function getTemplateVersion(ctx, id, v) {
    requireAdmin(ctx);
    const tpl = repo.templateVersion(db, id, v);
    if (!tpl) throw new HttpError(404, 'Template version not found.');
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, template: tpl });
    page(ctx, 200, V.templateVersionPage(ctx, { tpl }));
  }

  function postNewTemplate(ctx) {
    requireAdmin(ctx);
    const name = str(ctx.body.name).trim();
    if (!name) return refuse(ctx, 400, 'Give the template a name.');
    const id = newId('t');
    db.tx(() => {
      db.run("INSERT INTO template (id, name, version, status, sections) VALUES (?, ?, 1, 'draft', ?)", id, name, JSON.stringify([{ title: 'Section 1', questions: [newQuestion()] }]));
      ev(ctx, 'template.created', { template_id: id, name });
    });
    ctx.jsonExtra = { template_id: id };
    redirect(ctx, `/templates/${id}/draft`);
  }

  function newQuestion() {
    return { id: newId('q'), text: '', kind: 'yes_no', weight: 1, min: null, max: null, photo_required_on_fail: false, high_priority: false };
  }

  function postEditTemplate(ctx, id) {
    requireAdmin(ctx);
    const versions = repo.templateVersions(db, id);
    if (!versions.length) throw new HttpError(404, 'Template not found.');
    const draft = versions.find((v) => v.status === 'draft');
    if (!draft) {
      const base = versions.find((v) => v.status === 'published') || versions[0];
      const next = versions[0].version + 1;
      db.tx(() => {
        db.run("INSERT INTO template (id, name, version, status, sections) VALUES (?, ?, ?, 'draft', ?)", id, base.name, next, JSON.stringify(base.sections));
        ev(ctx, 'template.draft_created', { template_id: id, version: next, from_version: base.version });
      });
    }
    redirect(ctx, `/templates/${id}/draft`);
  }

  function getDraft(ctx, id) {
    requireAdmin(ctx);
    const draft = repo.draftVersion(db, id);
    if (!draft) return redirect(ctx, `/templates/${id}`);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, draft });
    page(ctx, 200, V.templateEditor(ctx, { id, draft, notice: ctx.query.notice }));
  }

  // Reads the editor form (or a JSON body with name + sections).
  function readEditor(body, draft) {
    if (body.sections_json !== undefined || Array.isArray(body.sections)) {
      let sections = body.sections;
      if (body.sections_json !== undefined) { try { sections = JSON.parse(str(body.sections_json)); } catch { sections = null; } }
      if (!Array.isArray(sections)) return null;
      return {
        name: str(body.name || draft.name).trim(),
        sections: sections.map((s) => ({ title: String((s && s.title) || ''), questions: ((s && s.questions) || []).map((q) => engine.normalizeQuestion(q || {})) })),
      };
    }
    const sections = [];
    const sc = Math.min(Number.parseInt(str(body.sections_count), 10) || 0, 100);
    for (let i = 0; i < sc; i++) {
      if (body[`s${i}_title`] === undefined) continue;
      const qc = Math.min(Number.parseInt(str(body[`s${i}_count`]), 10) || 0, 500);
      const qs = [];
      for (let j = 0; j < qc; j++) {
        const p = `s${i}_q${j}_`;
        if (body[`${p}text`] === undefined) continue;
        qs.push(engine.normalizeQuestion({
          id: str(body[`${p}id`]), text: str(body[`${p}text`]), kind: str(body[`${p}kind`]), weight: str(body[`${p}weight`]),
          min: str(body[`${p}min`]), max: str(body[`${p}max`]), photo_required_on_fail: Boolean(str(body[`${p}photo`])), high_priority: Boolean(str(body[`${p}high`])),
        }));
      }
      sections.push({ title: str(body[`s${i}_title`]), questions: qs });
    }
    return { name: str(body.name).trim(), sections };
  }

  function fixQuestionIds(sections) {
    const seen = new Set();
    for (const s of sections) {
      for (const q of s.questions) {
        if (!q.id || !/^[A-Za-z0-9_-]{1,60}$/.test(q.id) || seen.has(q.id)) q.id = newId('q');
        seen.add(q.id);
      }
    }
    return sections;
  }

  function publishDraft(ctx, id, draft) {
    const errors = engine.templateErrors(draft.name, draft.sections);
    if (errors.length) return errors;
    db.tx(() => {
      const prev = repo.publishedVersion(db, id);
      db.run("UPDATE template SET status = 'archived' WHERE id = ? AND status = 'published'", id);
      db.run("UPDATE template SET status = 'published' WHERE id = ? AND version = ?", id, draft.version);
      ev(ctx, 'template.published', { template_id: id, version: draft.version, previous_version: prev ? prev.version : null });
    });
    return [];
  }

  function postDraft(ctx, id) {
    requireAdmin(ctx);
    const draft = repo.draftVersion(db, id);
    if (!draft) return refuse(ctx, 400, 'There is no draft to save. Choose Edit first.');
    const parsed = readEditor(ctx.body, draft);
    if (!parsed) return refuse(ctx, 400, 'The template could not be read.');
    let { name, sections } = parsed;
    const op = str(ctx.body.op) || 'save';
    let m;
    if (op === 'add_section') sections.push({ title: `Section ${sections.length + 1}`, questions: [newQuestion()] });
    else if ((m = /^add_question:(\d+)$/.exec(op)) && sections[+m[1]]) sections[+m[1]].questions.push(newQuestion());
    else if ((m = /^remove_question:(\d+):(\d+)$/.exec(op)) && sections[+m[1]]) sections[+m[1]].questions.splice(+m[2], 1);
    else if ((m = /^remove_section:(\d+)$/.exec(op))) sections.splice(+m[1], 1);
    sections = fixQuestionIds(sections);
    const updated = { ...draft, name: name || draft.name, sections };
    db.tx(() => {
      db.run('UPDATE template SET name = ?, sections = ? WHERE id = ? AND version = ? AND status = ?', updated.name, JSON.stringify(sections), id, draft.version, 'draft');
      ev(ctx, 'template.draft_saved', { template_id: id, version: draft.version, op });
    });
    if (op === 'publish') {
      if (!name) return refuse(ctx, 400, ['Give the template a name.'], () => V.templateEditor(ctx, { id, draft: updated, errors: ['Give the template a name.'] }));
      const errors = publishDraft(ctx, id, updated);
      if (errors.length) return refuse(ctx, 400, errors, () => V.templateEditor(ctx, { id, draft: updated, errors }));
      ctx.jsonExtra = { version: draft.version };
      return redirect(ctx, `/templates/${id}?notice=${encodeURIComponent(`Published version ${draft.version}.`)}`);
    }
    redirect(ctx, `/templates/${id}/draft${op === 'save' ? `?notice=${encodeURIComponent('Draft saved.')}` : ''}`);
  }

  function postPublish(ctx, id) {
    requireAdmin(ctx);
    const draft = repo.draftVersion(db, id);
    if (!draft) return refuse(ctx, 400, 'There is no draft to publish.');
    const errors = publishDraft(ctx, id, draft);
    if (errors.length) return refuse(ctx, 400, errors, () => V.templateEditor(ctx, { id, draft, errors }));
    ctx.jsonExtra = { version: draft.version };
    redirect(ctx, `/templates/${id}?notice=${encodeURIComponent(`Published version ${draft.version}.`)}`);
  }

  function postDiscard(ctx, id) {
    requireAdmin(ctx);
    const draft = repo.draftVersion(db, id);
    if (!draft) return redirect(ctx, `/templates/${id}`);
    const versions = repo.templateVersions(db, id);
    db.tx(() => {
      db.run("DELETE FROM template WHERE id = ? AND version = ? AND status = 'draft'", id, draft.version);
      ev(ctx, 'template.draft_discarded', { template_id: id, version: draft.version });
    });
    redirect(ctx, versions.length > 1 ? `/templates/${id}` : '/templates');
  }

  function postArchive(ctx, id) {
    requireAdmin(ctx);
    const cur = repo.publishedVersion(db, id);
    if (!cur) return refuse(ctx, 400, 'This template has no published version.');
    db.tx(() => {
      db.run("UPDATE template SET status = 'archived' WHERE id = ? AND status = 'published'", id);
      ev(ctx, 'template.archived', { template_id: id, version: cur.version });
    });
    redirect(ctx, `/templates/${id}?notice=${encodeURIComponent('Template archived. New inspections can no longer use it.')}`);
  }

  function postRestore(ctx, id) {
    requireAdmin(ctx);
    if (repo.publishedVersion(db, id)) return refuse(ctx, 400, 'This template is already published.');
    const latest = db.get("SELECT version FROM template WHERE id = ? AND status = 'archived' ORDER BY version DESC LIMIT 1", id);
    if (!latest) return refuse(ctx, 400, 'Nothing to restore.');
    db.tx(() => {
      db.run("UPDATE template SET status = 'published' WHERE id = ? AND version = ?", id, latest.version);
      ev(ctx, 'template.restored', { template_id: id, version: latest.version });
    });
    redirect(ctx, `/templates/${id}`);
  }

  // ------------------------------------------------------------ actions (section 9 screen 4, R4, R7)
  function loadAction(ctx, num) {
    const action = repo.actionByNumber(db, num);
    if (!action) throw new HttpError(404, `Action ${num} was not found.`);
    if (!perms.canSeeAction(ctx.user, action, sitesList())) throw new HttpError(403, `You don't have access to action ${action.number}.`);
    return action;
  }

  // Adds what the screens show: overdue/due today, repeat failure, names, links.
  function decorateActions(ctx, list) {
    const sites = sitesList();
    const people = peopleById();
    const today = localDateStr(clock.now(), tzOf());
    const repeatCache = new Map();
    const inspCache = new Map();
    const inspOf = (id) => { if (!inspCache.has(id)) inspCache.set(id, id ? repo.inspectionById(db, id) : null); return inspCache.get(id); };
    const repeatsOf = (insp) => {
      if (!insp) return [];
      if (!repeatCache.has(insp.id)) repeatCache.set(insp.id, repeatInfo(insp));
      return repeatCache.get(insp.id);
    };
    return list.map((a) => {
      const insp = inspOf(a.inspection_id);
      const r = repeatsOf(insp);
      return {
        ...a,
        overdue: engine.isOverdue(a, today),
        due_today: engine.isDueToday(a, today),
        repeat_failure: Boolean(r.ids && r.ids.includes(a.question_id)),
        previous_inspection: r.previous ? r.previous.number : null,
        site_name: (sites.find((x) => x.id === a.site_id) || {}).name || 'Removed site',
        assignee_name: people[a.assignee_id] ? people[a.assignee_id].name : 'Unassigned',
        inspection_number: insp ? insp.number : null,
        can_see_inspection: Boolean(insp && perms.canSeeInspection(ctx.user, insp, sites)),
        can_close: a.status === 'open' && perms.canCloseAction(ctx.user, a, sites),
        can_assign: a.status === 'open' && perms.canAssignAction(ctx.user, a, sites),
      };
    });
  }

  function actionJson(a) {
    const { can_see_inspection: _c, ...rest } = a;
    return rest;
  }

  function actionsPageHtml(ctx, extra = {}) {
    const sites = sitesList();
    const visible = perms.visibleSiteIds(ctx.user, sites);
    const filters = { site: str(ctx.query.site), status: str(ctx.query.status), mine: str(ctx.query.mine) };
    const today = localDateStr(clock.now(), tzOf());
    let list = repo.actions(db).filter((a) => perms.canSeeAction(ctx.user, a, sites));
    if (filters.site) list = list.filter((a) => a.site_id === filters.site);
    if (filters.mine) list = list.filter((a) => a.assignee_id === ctx.user.id);
    if (filters.status === 'open') list = list.filter((a) => a.status === 'open');
    else if (filters.status === 'overdue') list = list.filter((a) => engine.isOverdue(a, today));
    else if (filters.status === 'done') list = list.filter((a) => a.status === 'done');
    const names = Object.fromEntries(sites.map((x) => [x.id, x.name]));
    const sorted = engine.sortActions(list, today, (id) => names[id] || '~');
    const rows = decorateActions(ctx, sorted);
    return { rows, html: () => V.actionsPage(ctx, { rows, filters, sites: sites.filter((x) => visible.has(x.id)), today, notice: ctx.query.notice, ...extra }) };
  }

  function getActions(ctx) {
    const { rows, html } = actionsPageHtml(ctx);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, today: localDateStr(clock.now(), tzOf()), actions: rows.map(actionJson) });
    page(ctx, 200, html());
  }

  function assigneeChoices(action) {
    const sites = sitesList();
    return repo.people(db).filter((p) => perms.canBeAssignedAt(p, action.site_id, sites));
  }

  function actionPageHtml(ctx, action, extra = {}) {
    const [a] = decorateActions(ctx, [action]);
    const insp = action.inspection_id ? repo.inspectionById(db, action.inspection_id) : null;
    let source = null;
    if (insp && a.can_see_inspection) {
      const tpl = repo.templateVersion(db, insp.template_id, insp.template_version);
      const q = tpl ? engine.findQuestion(tpl.sections, action.question_id) : null;
      const ans = repo.answersMap(db, insp.id)[action.question_id];
      source = { insp, tpl, q, ans, answerText: q ? V.answerText(q, ans, insp.signature) : '' };
    }
    const history = repo.eventsFor(db, 'action_id', action.id);
    const closedEv = history.slice().reverse().find((e) => e.type === 'action.closed');
    return V.actionPage(ctx, {
      a, source, history, peopleById: peopleById(), closedBy: closedEv ? closedEv.actor : null,
      assignees: a.can_assign ? assigneeChoices(action) : [], notice: ctx.query.notice, ...extra,
    });
  }

  function getAction(ctx, num) {
    const action = loadAction(ctx, num);
    if (ctx.wantsJson) {
      const [a] = decorateActions(ctx, [action]);
      return sendJson(ctx.res, 200, { ok: true, action: actionJson(a) });
    }
    page(ctx, 200, actionPageHtml(ctx, action));
  }

  // Where a refused close/assign shows its error: the list (from=list) or the action page.
  function actionRefusal(ctx, action, status, errors) {
    const list = Array.isArray(errors) ? errors : [errors];
    const keep = { note: str(ctx.body.note) };
    if (str(ctx.body.from) === 'list') {
      ctx.query = {};
      return refuse(ctx, status, list, () => actionsPageHtml(ctx, { error: list, errorFor: { [action.number]: list }, keep: { [action.number]: keep } }).html());
    }
    return refuse(ctx, status, list, () => actionPageHtml(ctx, action, { error: list, keep }));
  }

  // R4: closing needs a note, and a photo for high-priority actions.
  function postCloseAction(ctx, num) {
    const action = loadAction(ctx, num);
    if (!perms.canCloseAction(ctx.user, action, sitesList())) {
      return actionRefusal(ctx, action, 403, `You can't close ${action.number}. Only admins and ${siteName(action.site_id)}'s manager can close its actions.`);
    }
    if (action.status !== 'open') return actionRefusal(ctx, action, 400, `${action.number} is already closed.`);
    if (ctx.bodyTooLarge) return actionRefusal(ctx, action, 400, 'Photos can be up to 10 MB.');
    const note = str(ctx.body.note).trim();
    const files = (ctx.files || []).filter((f) => f.field === 'photo' && f.data && f.data.length);
    const errors = engine.closeErrors(action, { note, photoCount: files.length });
    if (note.length > 2000) errors.push('Notes can be up to 2,000 characters.');
    if (files.length > 5) errors.push('Add up to 5 photos.');
    for (const f of files) {
      if (f.data.length > photos.MAX_PHOTO_BYTES) errors.push(`${f.filename}: photos can be up to 10 MB.`);
      else if (!photos.sniffImageType(f.data)) errors.push(`${f.filename} is not a photo (JPEG, PNG, GIF, WebP or HEIC).`);
    }
    if (errors.length) return actionRefusal(ctx, action, 400, errors);
    const at = clock.now().toISOString();
    const folder = action.inspection_id || action.id;
    const saved = [];
    for (const f of files) {
      const r = photos.savePhoto(photoDir, folder, f, { by: ctx.user.id, at });
      if (!r.ok) { for (const m of saved) photos.deletePhotoFile(photoDir, folder, m.id); return actionRefusal(ctx, action, 400, r.error); }
      saved.push(r.meta);
    }
    const res = db.tx(() => {
      const u = db.run("UPDATE action SET status = 'done', done_note = ?, done_photos = ?, done_at = ? WHERE id = ? AND status = 'open'",
        note, JSON.stringify(saved), at, action.id);
      if (Number(u.changes) !== 1) return false;
      ev(ctx, 'action.closed', { action_id: action.id, number: action.number, site_id: action.site_id, note, photo_ids: saved.map((m) => m.id), due_on: action.due_on, was_overdue: engine.isOverdue(action, localDateStr(clock.now(), tzOf())) });
      return true;
    });
    if (!res) {
      for (const m of saved) photos.deletePhotoFile(photoDir, folder, m.id);
      return actionRefusal(ctx, action, 400, `${action.number} is already closed.`);
    }
    ctx.jsonExtra = { number: action.number, status: 'done', done_at: at };
    const msg = `Closed ${action.number} ${action.title}.`;
    redirect(ctx, str(ctx.body.from) === 'list' ? `/actions?notice=${encodeURIComponent(msg)}` : `/actions/${action.number}?notice=${encodeURIComponent(msg)}`);
  }

  // Managers (of the site) and admins assign actions to people who work at the site.
  function postAssignAction(ctx, num) {
    const action = loadAction(ctx, num);
    const sites = sitesList();
    if (!perms.canAssignAction(ctx.user, action, sites)) return actionRefusal(ctx, action, 403, `You can't reassign ${action.number}.`);
    if (action.status !== 'open') return actionRefusal(ctx, action, 400, `${action.number} is closed, so it can't be reassigned.`);
    const to = repo.person(db, str(ctx.body.assignee_id));
    if (!to || !perms.canBeAssignedAt(to, action.site_id, sites)) return actionRefusal(ctx, action, 400, `Choose an active person who works at ${siteName(action.site_id)}.`);
    if (to.id !== action.assignee_id) {
      db.tx(() => {
        db.run("UPDATE action SET assignee_id = ? WHERE id = ? AND status = 'open'", to.id, action.id);
        ev(ctx, 'action.assigned', { action_id: action.id, number: action.number, from: action.assignee_id, to: to.id });
      });
    }
    ctx.jsonExtra = { number: action.number, assignee_id: to.id };
    redirect(ctx, `/actions/${action.number}?notice=${encodeURIComponent(`Assigned ${action.number} to ${to.name}.`)}`);
  }

  // Photos of the fix: served to people who can see the action.
  function getActionPhoto(ctx, num, photoId) {
    const action = loadAction(ctx, num);
    const meta = (action.done_photos || []).find((p) => p.id === photoId);
    if (!meta) throw new HttpError(404, 'Photo not found.');
    const file = photos.photoFile(photoDir, action.inspection_id || action.id, photoId);
    if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Photo not found.');
    sendPhoto(ctx, meta, fs.readFileSync(file));
  }

  // ------------------------------------------------------------ outbox (admin)
  function getOutbox(ctx) {
    if (!perms.canSeeOutbox(ctx.user)) throw new HttpError(403, 'Only admins can see the outbox.');
    const filters = { kind: str(ctx.query.kind), status: str(ctx.query.status), to: str(ctx.query.to) };
    const list = repo.notifications(db, filters);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, provider: outbox.providerName, notifications: list });
    page(ctx, 200, V.outboxPage(ctx, { list: list.slice(0, 500), total: list.length, filters, provider: outbox.providerName }));
  }

  // ------------------------------------------------------------ sites (section 9, screen 5)
  const activeManagers = () => repo.people(db).filter((p) => p.active && p.role === 'manager');

  // Everything the site reports and exports read, loaded once per request.
  function reportInputs() {
    const failedByInspection = new Map();
    for (const r of db.all('SELECT inspection_id, question_id FROM answer WHERE failed = 1')) {
      if (!failedByInspection.has(r.inspection_id)) failedByInspection.set(r.inspection_id, []);
      failedByInspection.get(r.inspection_id).push(r.question_id);
    }
    return {
      inspections: repo.inspections(db), actions: repo.actions(db), failedByInspection,
      templates: db.all('SELECT * FROM template').map(repo.templateRow),
    };
  }

  // The Sites report for the viewer: their sites (R6), and only the
  // inspections and actions they can see.
  function sitesReportFor(ctx) {
    const sites = sitesList();
    const visible = perms.visibleSiteIds(ctx.user, sites);
    const inputs = reportInputs();
    return reports.sitesReport({
      ...inputs,
      sites: sites.filter((s) => visible.has(s.id)),
      today: localDateStr(clock.now(), tzOf()), tz: tzOf(),
      canSeeInspection: (i) => perms.canSeeInspection(ctx.user, i, sites),
      canSeeAction: (a) => perms.canSeeAction(ctx.user, a, sites),
    });
  }

  function sitesPageHtml(ctx, extra = {}) {
    return V.sitesPage(ctx, {
      report: sitesReportFor(ctx), peopleById: peopleById(), managers: activeManagers(),
      canManage: perms.canManageSites(ctx.user), canExport: perms.canExport(ctx.user), ...extra,
    });
  }

  function getSites(ctx) {
    if (ctx.wantsJson) {
      const rep = sitesReportFor(ctx);
      return sendJson(ctx.res, 200, {
        ok: true, today: rep.today, months: rep.months, templates: rep.templates,
        sites: rep.sites.map((r) => ({
          ...r.site, open_actions: r.open_actions, overdue_actions: r.overdue_actions,
          latest: r.latest,
          trend: Object.fromEntries(r.template_ids.map((tid) => [tid, Object.fromEntries(rep.months.map((m) => {
            const c = r.trend[tid] && r.trend[tid][m];
            return [m, c ? { score: c.score, completed: c.completed, missed: c.missed } : null];
          }))])),
          change: r.change,
          repeat_failures: r.repeat_failures.map(({ occurrences, ...g }) => ({ ...g, occurrences: occurrences.map(({ completed_at: _c, ...x }) => x) })),
        })),
      });
    }
    page(ctx, 200, sitesPageHtml(ctx, { notice: ctx.query.notice }));
  }

  // ------------------------------------------------------------ CSV export (section 12)
  const DATE_RE = /^(\d{4})-(\d\d)-(\d\d)$/;
  const validDate = (v) => {
    const m = DATE_RE.exec(v);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  };

  // Reads and checks ?site=&from=&to=. Throws 403 for inspectors and for a
  // site the person can't see; returns { errors } for bad dates.
  function exportFilters(ctx, { defaults = false } = {}) {
    if (!perms.canExport(ctx.user)) throw new HttpError(403, 'Only admins and managers can export.');
    const sites = sitesList();
    const visible = perms.visibleSiteIds(ctx.user, sites);
    const today = localDateStr(clock.now(), tzOf());
    const month = reports.monthRange(today);
    const has = (k) => Object.prototype.hasOwnProperty.call(ctx.query, k);
    const f = {
      site: str(ctx.query.site).trim(),
      from: has('from') || !defaults ? str(ctx.query.from).trim() : month.from,
      to: has('to') || !defaults ? str(ctx.query.to).trim() : month.to,
    };
    if (f.site && !visible.has(f.site)) {
      throw new HttpError(sites.some((s) => s.id === f.site) ? 403 : 404, sites.some((s) => s.id === f.site) ? `You can't export data for ${siteName(f.site)}.` : 'That site was not found.');
    }
    const errors = [];
    if (f.from && !validDate(f.from)) errors.push('Enter the start date as YYYY-MM-DD.');
    if (f.to && !validDate(f.to)) errors.push('Enter the end date as YYYY-MM-DD.');
    if (!errors.length && f.from && f.to && f.from > f.to) errors.push('The start date is after the end date.');
    return { f, errors, sites: sites.filter((s) => visible.has(s.id)), today };
  }

  function exportData(ctx, kind, f, today, inputs = reportInputs()) {
    const sites = sitesList();
    const people = peopleById();
    const common = {
      ...inputs, tz: tzOf(), today, from: f.from, to: f.to, siteId: f.site || null,
      siteName, personName: (id) => (people[id] ? people[id].name : ''),
      canSeeInspection: (i) => perms.canSeeInspection(ctx.user, i, sites),
      canSeeAction: (a) => perms.canSeeAction(ctx.user, a, sites),
    };
    return kind === 'inspections' ? reports.inspectionExport(common) : reports.actionExport(common);
  }

  function exportPageHtml(ctx, { f, sites, error, today }) {
    let counts = null;
    if (!error) {
      const inputs = reportInputs();
      counts = { inspections: exportData(ctx, 'inspections', f, today, inputs).rows.length, actions: exportData(ctx, 'actions', f, today, inputs).rows.length };
    }
    return V.exportPage(ctx, { f, sites, error, counts, inspectionColumns: reports.INSPECTION_COLUMNS, actionColumns: reports.ACTION_COLUMNS });
  }

  function getExport(ctx) {
    const { f, errors, sites, today } = exportFilters(ctx, { defaults: true });
    if (errors.length) return refuse(ctx, 400, errors, () => exportPageHtml(ctx, { f, sites, error: errors, today }));
    if (ctx.wantsJson) {
      const inputs = reportInputs();
      return sendJson(ctx.res, 200, { ok: true, filters: f, inspections: exportData(ctx, 'inspections', f, today, inputs).rows.length, actions: exportData(ctx, 'actions', f, today, inputs).rows.length });
    }
    page(ctx, 200, exportPageHtml(ctx, { f, sites, today }));
  }

  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'site';

  // GET /export/inspections.csv and /export/actions.csv: a real CSV download.
  function getExportCsv(ctx, kind) {
    const { f, errors, sites, today } = exportFilters(ctx);
    if (errors.length) return refuse(ctx, 400, errors, () => exportPageHtml(ctx, { f, sites, error: errors, today }));
    const data = exportData(ctx, kind, f, today);
    const csv = reports.toCsv(data.header, data.rows);
    const filename = `${kind}_${f.site ? slug(siteName(f.site)) : 'all-sites'}_${f.from || 'start'}_to_${f.to || today}.csv`;
    repo.addEvent(db, clock, ctx.user.id, 'export.downloaded', { kind, site_id: f.site || null, from: f.from || null, to: f.to || null, rows: data.rows.length });
    const body = Buffer.from(csv, 'utf8');
    ctx.res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    ctx.res.end(ctx.req.method === 'HEAD' ? undefined : body);
  }

  function validateSiteInput(ctx, currentId) {
    const name = str(ctx.body.name).trim();
    const address = str(ctx.body.address).trim();
    const managerId = str(ctx.body.manager_id);
    if (!name) return { error: 'Give the site a name.' };
    if (sitesList().some((s) => s.id !== currentId && s.name.toLowerCase() === name.toLowerCase())) return { error: `There is already a site called ${name}.` };
    const mgr = repo.person(db, managerId);
    if (!mgr || !mgr.active || mgr.role !== 'manager') return { error: 'Choose an active manager for the site.' };
    return { name, address, mgr };
  }

  function addSiteToManager(mgr, siteId) {
    if (!mgr.site_ids.includes(siteId)) db.run('UPDATE person SET site_ids = ? WHERE id = ?', JSON.stringify([...mgr.site_ids, siteId]), mgr.id);
  }

  function postSite(ctx) {
    requireAdmin(ctx);
    const v = validateSiteInput(ctx, null);
    if (v.error) return refuse(ctx, 400, v.error, () => sitesPageHtml(ctx, { error: v.error }));
    const id = newId('s');
    db.tx(() => {
      db.run('INSERT INTO site (id, name, address, manager_id) VALUES (?, ?, ?, ?)', id, v.name, v.address, v.mgr.id);
      addSiteToManager(v.mgr, id);
      ev(ctx, 'site.created', { site_id: id, name: v.name, manager_id: v.mgr.id });
    });
    ctx.jsonExtra = { site_id: id };
    redirect(ctx, `/sites?notice=${encodeURIComponent(`Added ${v.name}.`)}`);
  }

  function getSiteEdit(ctx, id) {
    requireAdmin(ctx);
    const site = repo.site(db, id);
    if (!site) throw new HttpError(404, 'Site not found.');
    page(ctx, 200, V.siteEditPage(ctx, { site, managers: activeManagers() }));
  }

  function postSiteUpdate(ctx, id) {
    requireAdmin(ctx);
    const site = repo.site(db, id);
    if (!site) throw new HttpError(404, 'Site not found.');
    const v = validateSiteInput(ctx, id);
    if (v.error) return refuse(ctx, 400, v.error, () => V.siteEditPage(ctx, { site: { ...site, name: str(ctx.body.name), address: str(ctx.body.address) }, managers: activeManagers(), error: v.error }));
    let reassigned = 0;
    db.tx(() => {
      db.run('UPDATE site SET name = ?, address = ?, manager_id = ? WHERE id = ?', v.name, v.address, v.mgr.id, id);
      if (site.manager_id !== v.mgr.id) {
        // Edge case: open actions follow the site manager.
        reassigned = Number(db.run("UPDATE action SET assignee_id = ? WHERE site_id = ? AND status = 'open' AND (assignee_id = ? OR assignee_id IS NULL)", v.mgr.id, id, site.manager_id).changes);
        addSiteToManager(v.mgr, id);
        const old = repo.person(db, site.manager_id);
        if (old && old.role === 'manager') db.run('UPDATE person SET site_ids = ? WHERE id = ?', JSON.stringify(old.site_ids.filter((x) => x !== id)), old.id);
      }
      ev(ctx, 'site.updated', { site_id: id, name: v.name, address: v.address, manager_id: v.mgr.id, previous_manager_id: site.manager_id, actions_reassigned: reassigned });
    });
    redirect(ctx, `/sites?notice=${encodeURIComponent(`Saved ${v.name}.${reassigned ? ` ${reassigned} open action(s) reassigned to ${v.mgr.name}.` : ''}`)}`);
  }

  // R8: a site can't be removed while it has open actions.
  function postSiteRemove(ctx, id) {
    requireAdmin(ctx);
    const site = repo.site(db, id);
    if (!site) throw new HttpError(404, 'Site not found.');
    const open = repo.openActionsAtSite(db, id).length;
    if (open) {
      const msg = `${site.name} has ${open} open action${open > 1 ? 's' : ''}. Close ${open > 1 ? 'them' : 'it'} before removing the site.`;
      return refuse(ctx, 400, msg, () => V.siteEditPage(ctx, { site, managers: activeManagers(), error: msg }));
    }
    db.tx(() => {
      db.run('DELETE FROM site WHERE id = ?', id);
      for (const p of repo.people(db)) if (p.site_ids.includes(id)) db.run('UPDATE person SET site_ids = ? WHERE id = ?', JSON.stringify(p.site_ids.filter((x) => x !== id)), p.id);
      db.run('UPDATE schedule SET active = 0 WHERE site_id = ?', id);
      ev(ctx, 'site.removed', { site_id: id, name: site.name });
    });
    redirect(ctx, `/sites?notice=${encodeURIComponent(`Removed ${site.name}.`)}`);
  }

  // ------------------------------------------------------------ people
  function peoplePageHtml(ctx, extra = {}) {
    const sites = sitesList();
    return V.peoplePage(ctx, { people: repo.people(db), sites, sitesById: Object.fromEntries(sites.map((s) => [s.id, s])), ...extra });
  }

  function getPeople(ctx) {
    requireAdmin(ctx);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, people: repo.people(db) });
    page(ctx, 200, peoplePageHtml(ctx, { notice: ctx.query.notice }));
  }

  function readPersonInput(ctx) {
    const sites = sitesList();
    return {
      name: str(ctx.body.name).trim(),
      email: str(ctx.body.email).trim().toLowerCase(),
      role: str(ctx.body.role),
      site_ids: [...new Set(many(ctx.body.site_ids).map(String))].filter((id) => sites.some((s) => s.id === id)),
      active: ['1', 'true', 'on'].includes(str(ctx.body.active)),
    };
  }

  function personErrors(input, existing) {
    const errors = [];
    if (!input.name) errors.push('Enter a name.');
    if (!/^[^@\s]+@[^@\s]+$/.test(input.email)) errors.push('Enter a valid email address.');
    else if (input.email.split('@').pop() !== companyDomain) errors.push(`Email must be an @${companyDomain} address.`);
    if (!['admin', 'manager', 'inspector'].includes(input.role)) errors.push('Choose a role.');
    const other = repo.personByEmail(db, input.email);
    if (other && (!existing || other.id !== existing.id)) errors.push(`${input.email} is already used by ${other.name}.`);
    if (existing) {
      // R8: deactivating (or demoting) a manager needs another manager for their sites first.
      const managed = sitesList().filter((s) => s.manager_id === existing.id);
      if (managed.length && (!input.active || input.role !== 'manager')) {
        errors.push(`${existing.name} manages ${managed.map((s) => s.name).join(', ')}. Assign another manager to ${managed.length > 1 ? 'those sites' : 'that site'} first.`);
      }
      const activeAdmins = repo.people(db).filter((p) => p.active && p.role === 'admin');
      if (existing.role === 'admin' && existing.active && (!input.active || input.role !== 'admin') && activeAdmins.length <= 1) {
        errors.push('There must be at least one active admin.');
      }
    }
    return errors;
  }

  function postPerson(ctx) {
    requireAdmin(ctx);
    const input = readPersonInput(ctx);
    const errors = personErrors(input, null);
    if (errors.length) return refuse(ctx, 400, errors, () => peoplePageHtml(ctx, { error: errors }));
    const id = newId('p');
    db.tx(() => {
      db.run('INSERT INTO person (id, name, email, role, site_ids, active) VALUES (?, ?, ?, ?, ?, ?)', id, input.name, input.email, input.role, JSON.stringify(input.site_ids), input.active);
      ev(ctx, 'person.created', { person_id: id, ...input });
    });
    ctx.jsonExtra = { person_id: id };
    redirect(ctx, `/people?notice=${encodeURIComponent(`Added ${input.name}.`)}`);
  }

  function getPersonEdit(ctx, id) {
    requireAdmin(ctx);
    const p = repo.person(db, id);
    if (!p) throw new HttpError(404, 'Person not found.');
    page(ctx, 200, V.personEditPage(ctx, { p, sites: sitesList() }));
  }

  function postPersonUpdate(ctx, id) {
    requireAdmin(ctx);
    const existing = repo.person(db, id);
    if (!existing) throw new HttpError(404, 'Person not found.');
    const input = readPersonInput(ctx);
    const errors = personErrors(input, existing);
    if (id === ctx.user.id && !input.active) errors.push("You can't deactivate yourself.");
    if (errors.length) return refuse(ctx, 400, errors, () => V.personEditPage(ctx, { p: { ...existing, ...input }, sites: sitesList(), error: errors }));
    // Managers always keep the sites they manage in their site list.
    if (input.role === 'manager') for (const s of sitesList()) if (s.manager_id === id && !input.site_ids.includes(s.id)) input.site_ids.push(s.id);
    db.tx(() => {
      db.run('UPDATE person SET name = ?, email = ?, role = ?, site_ids = ?, active = ? WHERE id = ?', input.name, input.email, input.role, JSON.stringify(input.site_ids), input.active, id);
      if (!input.active) db.run('DELETE FROM session WHERE person_id = ?', id);
      ev(ctx, 'person.updated', { person_id: id, before: { name: existing.name, email: existing.email, role: existing.role, site_ids: existing.site_ids, active: existing.active }, after: input });
    });
    redirect(ctx, `/people?notice=${encodeURIComponent(`Saved ${input.name}.`)}`);
  }

  // ------------------------------------------------------------ settings
  function getSettingsPage(ctx) {
    requireAdmin(ctx);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, settings: repo.getSettings(db) });
    page(ctx, 200, V.settingsPage(ctx, { s: repo.getSettings(db), notice: ctx.query.notice }));
  }

  function postSettings(ctx) {
    requireAdmin(ctx);
    const input = {
      company_name: str(ctx.body.company_name).trim(),
      time_zone: str(ctx.body.time_zone).trim(),
      action_due_days_high: Number(str(ctx.body.action_due_days_high)),
      action_due_days_normal: Number(str(ctx.body.action_due_days_normal)),
    };
    const errors = [];
    if (!input.company_name) errors.push('Enter the company name.');
    if (!isValidTimeZone(input.time_zone)) errors.push('Enter a valid time zone, such as America/New_York.');
    for (const k of ['action_due_days_high', 'action_due_days_normal']) if (!Number.isInteger(input[k]) || input[k] < 0 || input[k] > 365) errors.push('Days must be whole numbers from 0 to 365.');
    if (errors.length) return refuse(ctx, 400, [...new Set(errors)], () => V.settingsPage(ctx, { s: { ...repo.getSettings(db), ...input }, error: [...new Set(errors)] }));
    const before = repo.getSettings(db);
    db.tx(() => {
      db.run('UPDATE settings SET company_name = ?, time_zone = ?, action_due_days_high = ?, action_due_days_normal = ? WHERE id = 1', input.company_name, input.time_zone, input.action_due_days_high, input.action_due_days_normal);
      ev(ctx, 'settings.updated', { before, after: input });
    });
    redirect(ctx, `/settings?notice=${encodeURIComponent('Settings saved.')}`);
  }

  // ------------------------------------------------------------ router
  const routes = [
    ['GET', /^\/login$/, getLogin, false],
    ['POST', /^\/logout$/, postLogout, false],
    ['GET', /^\/auth\/google$/, getGoogleStart, false],
    ['GET', /^\/auth\/google\/callback$/, getGoogleCallback, false],
    ['POST', /^\/dev\/login$/, postDevLogin, false],
    ['GET', /^\/dev\/clock$/, getDevClock, false],
    ['POST', /^\/dev\/clock$/, postDevClock, false],
    ['POST', /^\/dev\/reset$/, postDevReset, false],
    ['POST', /^\/dev\/jobs\/hourly$/, postDevJobHourly, false],
    ['GET', /^\/healthz$/, (ctx) => sendJson(ctx.res, 200, { ok: true }), false],
    ['POST', /^\/jobs\/hourly$/, postJobHourly, false],
    ['GET', /^\/jobs\/hourly$/, getJobHourly, true],
    ['GET', /^\/$/, getToday, true],
    ['GET', /^\/today$/, getToday, true],
    ['GET', /^\/inspections$/, getInspections, true],
    ['POST', /^\/inspections$/, postStartInspection, true],
    ['GET', /^\/inspections\/([^/]+)$/, getInspection, true],
    ['POST', /^\/inspections\/([^/]+)\/start$/, postStartScheduled, true],
    ['POST', /^\/inspections\/([^/]+)\/answer$/, postAnswer, true],
    ['POST', /^\/inspections\/([^/]+)\/signature$/, postSignature, true],
    ['POST', /^\/inspections\/([^/]+)\/complete$/, postComplete, true],
    ['POST', /^\/inspections\/([^/]+)\/site-closed$/, postSiteClosed, true],
    ['GET', /^\/inspections\/([^/]+)\/report$/, getReport, true],
    ['GET', /^\/photos\/([^/]+)\/([^/]+)$/, getPhoto, true],
    ['GET', /^\/actions$/, getActions, true],
    ['GET', /^\/actions\/([^/]+)$/, getAction, true],
    ['POST', /^\/actions\/([^/]+)\/close$/, postCloseAction, true],
    ['POST', /^\/actions\/([^/]+)\/assign$/, postAssignAction, true],
    ['GET', /^\/actions\/([^/]+)\/photos\/([^/]+)$/, getActionPhoto, true],
    ['GET', /^\/outbox$/, getOutbox, true],
    ['GET', /^\/templates$/, getTemplates, true],
    ['POST', /^\/templates$/, postNewTemplate, true],
    ['GET', /^\/templates\/([^/]+)$/, getTemplate, true],
    ['GET', /^\/templates\/([^/]+)\/v\/(\d+)$/, getTemplateVersion, true],
    ['POST', /^\/templates\/([^/]+)\/edit$/, postEditTemplate, true],
    ['GET', /^\/templates\/([^/]+)\/draft$/, getDraft, true],
    ['POST', /^\/templates\/([^/]+)\/draft$/, postDraft, true],
    ['POST', /^\/templates\/([^/]+)\/publish$/, postPublish, true],
    ['POST', /^\/templates\/([^/]+)\/discard$/, postDiscard, true],
    ['POST', /^\/templates\/([^/]+)\/archive$/, postArchive, true],
    ['POST', /^\/templates\/([^/]+)\/restore$/, postRestore, true],
    ['GET', /^\/export$/, getExport, true],
    ['GET', /^\/export\/inspections\.csv$/, (ctx) => getExportCsv(ctx, 'inspections'), true],
    ['GET', /^\/export\/actions\.csv$/, (ctx) => getExportCsv(ctx, 'actions'), true],
    ['GET', /^\/sites$/, getSites, true],
    ['POST', /^\/sites$/, postSite, true],
    ['GET', /^\/sites\/([^/]+)\/edit$/, getSiteEdit, true],
    ['POST', /^\/sites\/([^/]+)$/, postSiteUpdate, true],
    ['POST', /^\/sites\/([^/]+)\/remove$/, postSiteRemove, true],
    ['GET', /^\/people$/, getPeople, true],
    ['POST', /^\/people$/, postPerson, true],
    ['GET', /^\/people\/([^/]+)\/edit$/, getPersonEdit, true],
    ['POST', /^\/people\/([^/]+)$/, postPersonUpdate, true],
    ['GET', /^\/schedules$/, getSchedules, true],
    ['POST', /^\/schedules$/, postSchedule, true],
    ['GET', /^\/schedules\/([^/]+)\/edit$/, getScheduleEdit, true],
    ['POST', /^\/schedules\/([^/]+)$/, postScheduleUpdate, true],
    ['GET', /^\/settings$/, getSettingsPage, true],
    ['POST', /^\/settings$/, postSettings, true],
  ];

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const accept = String(req.headers.accept || '');
    const ctx = {
      req, res, url, path: url.pathname, query: Object.fromEntries(url.searchParams), body: Object.create(null), files: [],
      isFetch: req.headers['x-requested-with'] === 'fetch',
    };
    ctx.wantsJson = ctx.isFetch || (accept.includes('application/json') && !accept.includes('text/html'));
    ctx.user = currentUser(req);
    ctx.settings = repo.getSettings(db);
    ctx.tz = tzOf();
    ctx.dev = devInfo(ctx);
    try {
      if (req.method === 'POST') {
        // Cross-site form posts are refused (CSRF); scripts without an Origin header are fine.
        const origin = req.headers.origin;
        if (origin && origin !== 'null') {
          let host = null;
          try { host = new URL(origin).host; } catch { /* bad origin */ }
          if (host !== req.headers.host) throw new HttpError(403, 'Cross-site request refused.');
        }
        const { buf, tooLarge } = await readBody(req);
        ctx.bodyTooLarge = tooLarge;
        const ct = String(req.headers['content-type'] || '');
        if (ct.startsWith('multipart/form-data')) {
          const b = boundaryOf(ct);
          if (b && !tooLarge) { const r = parseMultipart(buf, b); ctx.body = r.fields; ctx.files = r.files; }
          if (tooLarge) {
            // Keep the small text fields readable even when the photo was too big.
            ctx.body = Object.fromEntries(Object.entries(ctx.query));
          }
        } else if (ct.startsWith('application/json')) {
          try { ctx.body = JSON.parse(buf.toString('utf8') || '{}'); } catch { throw new HttpError(400, 'Invalid JSON body.'); }
        } else {
          ctx.body = parseForm(buf.toString('utf8'));
        }
        if (tooLarge && !ct.startsWith('multipart/form-data')) throw new HttpError(400, 'Request too large.');
      }
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      let matched = null;
      let pathMatched = false;
      for (const [m, re, fn, auth] of routes) {
        const mm = re.exec(url.pathname);
        if (!mm) continue;
        pathMatched = true;
        if (m !== method) continue;
        matched = { fn, auth, args: mm.slice(1).map(decodeURIComponent) };
        break;
      }
      if (!matched) throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'Method not allowed.' : 'Page not found.');
      if (matched.auth && !ctx.user) {
        if (method === 'GET' && !ctx.wantsJson) { res.writeHead(303, { Location: '/login' }); return res.end(); }
        throw new HttpError(401, 'Sign in first.');
      }
      await matched.fn(ctx, ...matched.args);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (!(e instanceof HttpError)) console.error(e);
      const message = e instanceof HttpError ? e.message : 'Something went wrong.';
      if (res.headersSent) { res.end(); return; }
      if (ctx.wantsJson) return sendJson(res, status, { ok: false, error: message });
      // POST refusals on an inspection re-render the inspection screen with the message.
      const im = /^\/inspections\/([^/]+)\/(answer|signature|complete)$/.exec(url.pathname);
      if (req.method === 'POST' && im && ctx.user && (status === 400 || status === 403)) {
        const insp = repo.inspectionByNumber(db, decodeURIComponent(im[1]));
        if (insp && perms.canSeeInspection(ctx.user, insp, sitesList())) {
          const tpl = repo.templateVersion(db, insp.template_id, insp.template_version);
          if (insp.status === 'completed') {
            return send(res, status, V.errorPage(ctx, status, message));
          }
          return send(res, status, renderScreen(ctx, insp, tpl, { error: message }));
        }
      }
      send(res, status, V.errorPage(ctx, status, message));
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error(e);
      try { if (!res.headersSent) res.writeHead(500); res.end('Server error'); } catch { /* ignore */ }
    });
  });

  return {
    server, db, clock, photoDir, resetToSeed, outbox, jobs,
    close: () => new Promise((r) => { jobs.stopTimer(); server.close(() => { db.close(); r(); }); }),
  };
}

module.exports = { createApp };
