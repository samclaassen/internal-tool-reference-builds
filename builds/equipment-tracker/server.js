'use strict';
// Equipment Tracker. Phase 1: sign-in, Items, Item, add/edit items, Admin: Types, Admin: Settings, seed and dev controls.
// Phase 2: the section 6 actions, People, My equipment, the found-item message, Labels with QR codes, emails and Admin: Outbox.
// Phase 3: warranty reminders (R7, R8), the scheduled job (section 11), asset checks (R10) and answering them on My equipment.
// Phase 4: CSV import with a preview (R12) and CSV exports of items and assignments (section 12).
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');

const { openDatabase, hasSchema, createSchema, dropSchema, transaction, getMeta, setMeta } = require('./lib/db');
const { createClock } = require('./lib/clock');
const { loadSeed } = require('./lib/seed');
const repo = require('./lib/repo');
const views = require('./lib/views');
const { ASK_IT, resolveSignIn, signValue, verifySigned, parseCookies } = require('./lib/auth');
const { validateItemInput, validateTypeName, validateSettingsInput } = require('./lib/validate');
const { computeTotals } = require('./lib/totals');
const { filterItems } = require('./lib/filter');
const { formatTag } = require('./lib/tags');
const { dateInTimeZone } = require('./lib/dates');
const actions = require('./lib/actions');
const outbox = require('./lib/outbox');
const { actionByPath } = require('./lib/lifecycle');
const checks = require('./lib/checks');
const job = require('./lib/job');
const importer = require('./lib/importer');
const exporter = require('./lib/exporter');
const { parseMultipart } = require('./lib/multipart');

const SESSION_COOKIE = 'et_session';
const FLASH_COOKIE = 'et_flash';
const MAX_BODY = 100 * 1024;
// The CSV upload (1 MB file) and the confirm form (the same CSV, base64-encoded) need more room.
const MAX_IMPORT_BODY = 3 * 1024 * 1024;

function createApp(options = {}) {
  const dev = options.dev ?? process.env.NODE_ENV !== 'production';
  const dbPath = options.dbPath ?? path.join(__dirname, 'data', 'app.db');
  const allowedDomain = options.allowedDomain ?? process.env.ALLOWED_EMAIL_DOMAIN ?? 'fernway.example';
  const authEmailHeader = (options.authEmailHeader ?? process.env.AUTH_EMAIL_HEADER ?? '').toLowerCase();
  const baseUrl = (options.baseUrl ?? process.env.BASE_URL ?? '').replace(/\/+$/, '');
  // No email provider ships with this app: without a sender, outbox emails are marked "logged" (section 10).
  const emailSender = options.emailSender ?? null;
  // Section 11: the scheduled job endpoint is protected by this secret (header X-Cron-Secret or Authorization: Bearer).
  const cronSecret = options.cronSecret ?? process.env.CRON_SECRET ?? '';
  const emailLog = options.emailLog !== undefined ? options.emailLog : (process.env.NODE_TEST_CONTEXT ? null : (line) => console.log(line));

  const db = openDatabase(dbPath);
  const clock = createClock(db, { dev });

  let secret = process.env.SESSION_SECRET || getMeta(db, 'session_secret');
  if (!secret) { secret = crypto.randomBytes(32).toString('hex'); setMeta(db, 'session_secret', secret); }

  function seedFresh() {
    transaction(db, () => {
      createSchema(db);
      // Seed time zone is America/New_York (section 14); the clock is at real time whenever this runs.
      loadSeed(db, dateInTimeZone(clock.now().getTime(), 'America/New_York'));
    });
  }

  if (!hasSchema(db)) {
    clock.resetToRealTime();
    seedFresh();
  }

  // Development reset: real time again, all data back to the seed (dates relative to the real today).
  function resetToSeed() {
    clock.resetToRealTime();
    job.clearLastJobRun(db);
    dropSchema(db);
    seedFresh();
  }

  // ---------- http helpers ----------

  function send(res, status, body, headers = {}) {
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'",
      ...headers,
    });
    res.end(String(body));
  }

  function redirect(res, location, cookies = []) {
    res.writeHead(303, { Location: location, 'Set-Cookie': cookies, 'Cache-Control': 'no-store' });
    res.end();
  }

  const cookie = (name, value, maxAge) => `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${maxAge != null ? `; Max-Age=${maxAge}` : ''}${dev ? '' : '; Secure'}`;
  const flashCookie = (text) => cookie(FLASH_COOKIE, text, 60);
  const sessionCookie = (personId) => cookie(SESSION_COOKIE, signValue(`${personId}|${Date.now()}`, secret), 60 * 60 * 24 * 30);
  const clearSession = () => cookie(SESSION_COOKIE, '', 0);

  // Form posts: application/x-www-form-urlencoded, or multipart/form-data (the CSV upload). Returns { fields, files }.
  function readBody(req, limit = MAX_BODY) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { reject(Object.assign(new Error('Request too large'), { status: 413 })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        const buf = Buffer.concat(chunks);
        const type = String(req.headers['content-type'] || '');
        if (/^multipart\/form-data/i.test(type)) {
          try { resolve(parseMultipart(buf, type)); } catch (err) { reject(err); }
          return;
        }
        const params = new URLSearchParams(buf.toString('utf8'));
        const fields = {};
        for (const [k, v] of params) fields[k] = v;
        resolve({ fields, files: {} });
      });
      req.on('error', reject);
    });
  }

  // Absolute origin for item URLs (QR codes, emails).
  const originOf = (req) => baseUrl || `${dev ? 'http' : 'https'}://${req.headers.host || 'localhost'}`;

  // Delivery runs after the action committed; it never throws (a notification failure never blocks the action).
  async function deliverQuietly(ids) {
    if (!ids || !ids.length) return;
    try { await outbox.deliver(db, ids, { sender: emailSender, now: () => clock.nowIso(), log: emailLog }); } catch (err) { if (emailLog) emailLog(`[outbox] ${err.message}`); }
  }

  // Section 11: run the scheduled job once (cron endpoint or the development "Run job now" control).
  const runJobNow = (origin, trigger) => job.runJob(db, { clock, origin, sender: emailSender, log: emailLog, trigger });

  function cronAuthorized(req) {
    const given = req.headers['x-cron-secret'] || (/^Bearer\s+(.+)$/i.exec(req.headers.authorization || '') || [])[1] || '';
    const a = Buffer.from(String(given));
    const b = Buffer.from(cronSecret);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  const safeBack = (p) => (typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/dev/') ? p : '/');

  // ---------- request ----------

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const method = req.method;
    const cookies = parseCookies(req.headers.cookie);
    const setCookies = [];

    // Same-origin check for form posts (cookies are also SameSite=Lax).
    if (method === 'POST' && req.headers.origin) {
      const host = req.headers.host;
      let originHost = null;
      try { originHost = new URL(req.headers.origin).host; } catch { /* ignore */ }
      if (originHost !== host) return send(res, 403, 'Cross-site request refused.', { 'Content-Type': 'text/plain; charset=utf-8' });
    }

    const settings = repo.getSettings(db);
    const tz = settings.time_zone;
    const ctx = {
      dev, settings, path: pathname + url.search, today: clock.today(tz), clockOffsetDays: clock.offsetDays(),
      people: dev ? repo.listPeople(db) : [], me: null, flash: null, lastJobRun: job.lastJobRun(db),
    };
    if (cookies[FLASH_COOKIE]) { ctx.flash = cookies[FLASH_COOKIE]; setCookies.push(cookie(FLASH_COOKIE, '', 0)); }

    const page = (status, body) => send(res, status, body, setCookies.length ? { 'Set-Cookie': setCookies } : {});
    const go = (location, flash) => redirect(res, location, flash ? [...setCookies, flashCookie(flash)] : setCookies);
    const posted = method === 'POST' ? await readBody(req, pathname.startsWith('/import/') ? MAX_IMPORT_BODY : MAX_BODY) : { fields: {}, files: {} };
    const body = posted.fields;

    // ----- development controls -----
    if (pathname.startsWith('/dev/')) {
      if (!dev || method !== 'POST') return page(404, views.notFoundPage(ctx));
      if (pathname === '/dev/sign-in-as') {
        const person = repo.getPerson(db, body.person_id || '');
        if (!person) return go('/signin');
        return redirect(res, person.active ? safeBack(body.back) : '/', [sessionCookie(person.id)]);
      }
      if (pathname === '/dev/sign-in-email') {
        const result = resolveSignIn(body.email, (e) => repo.findPersonByEmail(db, e), allowedDomain);
        if (!result.ok) return page(403, views.signInPage(ctx, { error: result.message, email: body.email || '' }));
        return redirect(res, '/', [sessionCookie(result.person.id)]);
      }
      if (pathname === '/dev/clock') {
        const days = Number(body.days);
        if (!Number.isInteger(days) || days < 1 || days > 3650) return go(safeBack(body.back), 'Enter a whole number of days from 1 to 3650.');
        clock.moveForwardDays(days);
        return go(safeBack(body.back), `Clock moved forward ${days} day${days === 1 ? '' : 's'}.`);
      }
      if (pathname === '/dev/run-job') {
        const summary = await runJobNow(originOf(req), 'dev');
        return go(safeBack(body.back), summary.text);
      }
      if (pathname === '/dev/reset') {
        resetToSeed();
        return go('/', 'Reset to seed data. The clock is back to the real time.');
      }
      return page(404, views.notFoundPage(ctx));
    }

    // Section 11: the hourly job, called by a scheduler with the CRON_SECRET.
    if (pathname === '/cron/hourly') {
      const json = (status, obj) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
      if (method !== 'POST' && method !== 'GET') return json(405, { error: 'Use POST or GET.' });
      if (!cronSecret) return json(503, { error: 'CRON_SECRET is not configured.' });
      if (!cronAuthorized(req)) return json(401, { error: 'Missing or wrong cron secret.' });
      return json(200, await runJobNow(originOf(req), 'cron'));
    }

    if (pathname === '/health') return send(res, 200, 'ok', { 'Content-Type': 'text/plain; charset=utf-8' });

    // ----- who is signed in -----
    let signedInEmail = null;
    if (!dev && authEmailHeader) {
      // Production: an authenticating proxy (e.g. Google sign-in limited to the company domain) passes the email.
      signedInEmail = req.headers[authEmailHeader] || null;
      if (signedInEmail) {
        const result = resolveSignIn(signedInEmail, (e) => repo.findPersonByEmail(db, e), allowedDomain);
        if (!result.ok) return page(403, views.askItPage(ctx, signedInEmail));
        ctx.me = result.person;
      }
    } else {
      const value = verifySigned(cookies[SESSION_COOKIE], secret);
      if (value) {
        const person = repo.getPerson(db, value.split('|')[0]);
        if (person) {
          if (!person.active) {
            if (pathname !== '/signout') return page(403, views.askItPage(ctx, person.email));
          } else ctx.me = person;
        }
      }
    }

    if (pathname === '/signin' && method === 'GET') {
      if (ctx.me) return go('/');
      return page(200, views.signInPage(ctx));
    }
    if (pathname === '/signout' && method === 'POST') {
      return redirect(res, '/signin', [clearSession()]);
    }

    // R5 / section 4: an item's QR link opened by someone who is not signed in shows only the found-item message.
    if (!ctx.me && method === 'GET' && /^\/items\/[^/]+$/.test(pathname) && pathname !== '/items/new') {
      return page(200, views.foundItemPage(ctx));
    }

    if (!ctx.me) {
      if (method === 'GET') return go('/signin');
      return page(401, views.signInPage(ctx, { error: 'Please sign in first.' }));
    }
    const me = ctx.me;
    const isAdmin = !!me.is_it_admin;
    const denied = () => page(403, views.deniedPage(ctx));
    const at = clock.nowIso();

    const myEquipment = (status = 200, extra = {}) => page(status, views.myEquipmentPage(ctx, {
      held: repo.listHeldItems(db, me.id), past: repo.listPersonAssignments(db, me.id, { pastOnly: true }),
      myCheck: checks.myOpenCheck(db, me.id), ...extra,
    }));

    if (pathname === '/' && method === 'GET') {
      if (isAdmin) return go('/items');
      return myEquipment();
    }
    if (pathname === '/my' && method === 'GET') return myEquipment();

    // R10: answering the open asset check from My equipment (the person the question is addressed to only).
    const answerMatch = /^\/my\/check\/([^/]+)$/.exec(pathname);
    if (answerMatch && method === 'POST') {
      let responseId;
      try { responseId = decodeURIComponent(answerMatch[1]); } catch { return page(404, views.notFoundPage(ctx)); }
      try {
        const result = checks.answerCheck(db, responseId, body, { actor: me, at, settings, origin: originOf(req) });
        await deliverQuietly(result.notificationIds);
        return go('/my', result.message);
      } catch (err) {
        if (!(err instanceof repo.UserError)) throw err;
        return myEquipment(err.status, { errors: err.messages, answerValues: { responseId, note: body.note || '' } });
      }
    }

    // ----- Asset checks (screen 6, R10) -----
    const renderChecks = (status, extra = {}) => {
      const open = checks.getOpenCheck(db);
      const openResponses = open ? checks.listResponses(db, open.id) : [];
      return page(status, views.checksPage(ctx, {
        open, openResponses, openProgress: checks.progressByPerson(openResponses), openCounts: checks.countAnswers(openResponses),
        reminderDate: open ? checks.reminderDateOf(open, tz) : null, preview: checks.previewStart(db),
        past: checks.listChecks(db).filter((c) => c.closed_at), ...extra,
      }));
    };
    if (pathname === '/checks' && method === 'GET') {
      if (!isAdmin) return denied();
      return renderChecks(200);
    }
    if (pathname === '/checks' && method === 'POST') {
      if (!isAdmin) return denied();
      try {
        const result = checks.startCheck(db, { actor: me, at, settings, origin: originOf(req) });
        await deliverQuietly(result.notificationIds);
        return go('/checks', result.message);
      } catch (err) {
        if (!(err instanceof repo.UserError)) throw err;
        return renderChecks(err.status, { errors: err.messages });
      }
    }
    const checkMatch = /^\/checks\/([^/]+)(?:\/(close))?$/.exec(pathname);
    if (checkMatch) {
      if (!isAdmin) return denied();
      let checkId;
      try { checkId = decodeURIComponent(checkMatch[1]); } catch { return page(404, views.notFoundPage(ctx)); }
      const check = checks.getCheck(db, checkId);
      if (!check) return page(404, views.notFoundPage(ctx, 'No such asset check.'));
      if (!checkMatch[2] && method === 'GET') {
        const responses = checks.listResponses(db, check.id);
        return page(200, views.checkDetailPage(ctx, { check, responses, counts: checks.countAnswers(responses) }));
      }
      if (checkMatch[2] && method === 'POST') {
        try {
          const result = checks.closeCheck(db, check.id, { actor: me, at });
          return go(`/checks/${encodeURIComponent(check.id)}`, result.message);
        } catch (err) {
          if (!(err instanceof repo.UserError)) throw err;
          return renderChecks(err.status, { errors: err.messages });
        }
      }
      return page(404, views.notFoundPage(ctx));
    }

    // ----- Items -----
    if (pathname === '/items' && method === 'GET') {
      if (!isAdmin) return denied();
      const all = repo.listItems(db);
      const query = {
        q: url.searchParams.get('q') || '', type: url.searchParams.get('type') || '',
        status: url.searchParams.get('status') || '', warranty: url.searchParams.get('warranty') || '',
        location: url.searchParams.get('location') || '',
      };
      const rows = filterItems(all, query, ctx.today, settings.warranty_notice_days);
      const totals = computeTotals(all, ctx.today, settings.warranty_notice_days);
      return page(200, views.itemsPage(ctx, { rows, allCount: all.length, totals, query, types: repo.listTypes(db), locations: repo.listLocations(db) }));
    }

    const nextTag = () => formatTag(settings.tag_prefix, settings.next_tag_number);

    if (pathname === '/items/new' && method === 'GET') {
      if (!isAdmin) return denied();
      ctx.nextTag = nextTag();
      const form = { type_id: '', make: '', model: '', serial_number: '', purchase_date: '', cost: '', supplier: '', warranty_end: '', location: '', notes: '' };
      return page(200, views.itemFormPage(ctx, { mode: 'new', form, types: repo.listTypes(db), locations: repo.listLocations(db) }));
    }

    if (pathname === '/items' && method === 'POST') {
      if (!isAdmin) return denied();
      const types = repo.listTypes(db);
      const { values, errors } = validateItemInput(body, { types });
      const form = { ...body };
      const rerender = (errs, status = 400) => {
        ctx.nextTag = nextTag();
        return page(status, views.itemFormPage(ctx, { mode: 'new', form, types, locations: repo.listLocations(db), errors: errs }));
      };
      if (errors.length) return rerender(errors);
      try {
        const item = repo.createItem(db, values, { actorId: me.id, at });
        return go(views.itemPath(item.tag), `Added ${item.tag}.`);
      } catch (err) {
        if (err instanceof repo.UserError) return rerender(err.messages, err.status);
        throw err;
      }
    }

    const itemMatch = /^\/items\/([^/]+)(?:\/([a-z-]+))?$/.exec(pathname);
    if (itemMatch) {
      let tag;
      try { tag = decodeURIComponent(itemMatch[1]); } catch { return page(404, views.notFoundPage(ctx)); }
      const sub = itemMatch[2] || '';
      const item = repo.getItemByTag(db, tag);
      const origin = originOf(req);
      const itemUrl = (it) => origin + views.itemPath(it.tag);
      const types = repo.listTypes(db);
      const renderItem = (status, extra = {}) => {
        const it = repo.getItemByTag(db, tag);
        if (!isAdmin) {
          return page(status, views.itemHolderPage(ctx, {
            item: it, myAssignments: repo.listAssignments(db, it.id).filter((a) => a.person_id === me.id), ...extra,
          }));
        }
        return page(status, views.itemPage(ctx, {
          item: it, types, assignments: repo.listAssignments(db, it.id), events: repo.listItemEvents(db, it.id),
          itemUrl: itemUrl(it), people: repo.listPeople(db), ...extra,
        }));
      };

      // Item page (screen 2). R5: IT admins and the holder; anyone else sees only the found-item message.
      if (!sub && method === 'GET') {
        if (!isAdmin) {
          if (!item || item.status !== 'assigned' || item.holder_id !== me.id) return page(200, views.foundItemPage(ctx));
          return renderItem(200);
        }
        if (!item) return page(404, views.notFoundPage(ctx, `No item with the tag ${tag}.`));
        return renderItem(200);
      }

      // Section 6 actions.
      const action = method === 'POST' ? actionByPath(sub) : null;
      if (action) {
        if (action !== 'report_problem' && !isAdmin) return denied();
        if (!item) return page(404, isAdmin ? views.notFoundPage(ctx, `No item with the tag ${tag}.`) : views.foundItemPage(ctx));
        const fromMy = action === 'report_problem' && body.back === '/my';
        const expectedVersion = /^\d+$/.test(body.version || '') ? Number(body.version) : NaN;
        try {
          const result = actions.performAction(db, action, tag, body, { actor: me, at, settings, origin, expectedVersion });
          await deliverQuietly(result.notificationIds);
          return go(fromMy ? '/my' : views.itemPath(tag), result.message);
        } catch (err) {
          if (!(err instanceof repo.UserError)) throw err;
          if (err.status === 403) {
            if (action !== 'report_problem') return denied();
            if (fromMy) return myEquipment(403, { errors: err.messages });
            if (isAdmin) return renderItem(403, { errors: err.messages, actionValues: { action, values: body } });
            return page(403, views.foundItemPage(ctx));
          }
          if (fromMy) return myEquipment(err.status, { errors: err.messages, reportValues: { tag, note: body.note || '' } });
          if (!isAdmin && !(item.status === 'assigned' && item.holder_id === me.id)) return page(err.status, views.foundItemPage(ctx));
          return renderItem(err.status, { errors: err.messages, stale: err.stale, actionValues: { action, values: body } });
        }
      }

      if (!isAdmin) return denied();
      if (!item) return page(404, views.notFoundPage(ctx, `No item with the tag ${tag}.`));

      // Label (screen 3)
      if (sub === 'label' && method === 'GET') {
        return page(200, views.labelsPage(ctx, { items: [item], urlFor: itemUrl }));
      }

      if (sub === 'edit' && method === 'GET') {
        const form = { ...views.itemToForm(item), version: item.version };
        return page(200, views.itemFormPage(ctx, { mode: 'edit', item, form, types, locations: repo.listLocations(db) }));
      }
      if (sub === 'edit' && method === 'POST') {
        const form = { ...body };
        const rerender = (errs, status = 400, stale = false) => page(status, views.itemFormPage(ctx, { mode: 'edit', item, form, types, locations: repo.listLocations(db), errors: errs, stale }));
        const expectedVersion = /^\d+$/.test(body.version || '') ? Number(body.version) : NaN;
        // R11 first: a stale page is refused whatever else is wrong with it.
        if (expectedVersion !== item.version) return rerender([`${item.tag} changed. Reload to see the latest version.`], 409, true);
        const { values, errors } = validateItemInput(body, { types, currentTypeId: item.type_id });
        if (errors.length) return rerender(errors);
        try {
          const result = repo.updateItem(db, item.tag, values, { expectedVersion, actorId: me.id, at, correctionNote: body.correction_note });
          return go(views.itemPath(item.tag), result.changed ? `Saved ${item.tag}.` : 'No changes to save.');
        } catch (err) {
          if (err instanceof repo.UserError) return rerender(err.messages, err.status, err.stale);
          throw err;
        }
      }
      return page(404, views.notFoundPage(ctx));
    }

    // ----- Labels for a selection (screen 3) -----
    if (pathname === '/labels' && method === 'GET') {
      if (!isAdmin) return denied();
      const tags = [...new Set(url.searchParams.getAll('tag').flatMap((t) => t.split(',')).map((t) => t.trim()).filter(Boolean))].slice(0, 500);
      const found = [];
      const missing = [];
      for (const t of tags) { const it = repo.getItemByTag(db, t); if (it) found.push(it); else missing.push(t); }
      const origin = originOf(req);
      return page(200, views.labelsPage(ctx, { items: found, missing, urlFor: (it) => origin + views.itemPath(it.tag) }));
    }

    // ----- People (screen 4) -----
    if (pathname === '/people' && method === 'GET') {
      if (!isAdmin) return denied();
      return page(200, views.peoplePage(ctx, { people: repo.listPeopleWithHoldings(db) }));
    }
    if (pathname === '/people' && method === 'POST') {
      if (!isAdmin) return denied();
      const { values, errors } = actions.validatePersonInput(body, { allowedDomain });
      const rerender = (errs, status = 400) => page(status, views.peoplePage(ctx, { people: repo.listPeopleWithHoldings(db), errors: errs, form: body }));
      if (errors.length) return rerender(errors);
      try {
        const person = actions.addPerson(db, values);
        return go('/people', `Added ${person.name}.`);
      } catch (err) {
        if (err instanceof repo.UserError) return rerender(err.messages, err.status);
        throw err;
      }
    }
    const personMatch = /^\/people\/([^/]+)(?:\/(deactivate|activate))?$/.exec(pathname);
    if (personMatch) {
      if (!isAdmin) return denied();
      let id;
      try { id = decodeURIComponent(personMatch[1]); } catch { return page(404, views.notFoundPage(ctx)); }
      const person = repo.getPerson(db, id);
      if (!person) return page(404, views.notFoundPage(ctx, 'No such person.'));
      const renderPerson = (status, extra = {}) => page(status, views.personPage(ctx, {
        person: repo.getPerson(db, id), held: repo.listHeldItems(db, id), assignments: repo.listPersonAssignments(db, id), ...extra,
      }));
      if (!personMatch[2] && method === 'GET') return renderPerson(200);
      if (personMatch[2] && method === 'POST') {
        const back = body.back === '/people' ? '/people' : `/people/${encodeURIComponent(id)}`;
        try {
          const result = actions.setPersonActive(db, id, personMatch[2] === 'activate', { actor: me });
          return go(back, result.message);
        } catch (err) {
          if (!(err instanceof repo.UserError)) throw err;
          if (back === '/people') return page(err.status, views.peoplePage(ctx, { people: repo.listPeopleWithHoldings(db), errors: err.messages }));
          return renderPerson(err.status, { errors: err.messages });
        }
      }
      return page(404, views.notFoundPage(ctx));
    }

    // ----- Import and export (screen 7, R12, section 12) -----
    const csvDownload = (filename, text) => send(res, 200, text, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      ...(setCookies.length ? { 'Set-Cookie': setCookies } : {}),
    });
    if (pathname === '/import' && method === 'GET') {
      if (!isAdmin) return denied();
      return page(200, views.importPage(ctx, {}));
    }
    if (pathname === '/import/template.csv' && method === 'GET') {
      if (!isAdmin) return denied();
      return csvDownload('equipment-import-template.csv', exporter.templateCsv());
    }
    if (pathname === '/import/preview' && method === 'POST') {
      if (!isAdmin) return denied();
      const file = posted.files.csv_file;
      const pasted = body.csv_text || '';
      // A browser sends an empty file part (filename="") when no file was chosen.
      const chosen = !!(file && (file.filename || file.data.length));
      const refuse = (message) => page(400, views.importPage(ctx, { errors: [message], csvText: pasted }));
      if (chosen && pasted.trim()) return refuse('Choose a file or paste the CSV text, not both. Clear the text box to use the file.');
      if (!chosen && !pasted.trim()) return refuse('Choose a CSV file or paste the CSV text, then choose Preview.');
      let text = pasted;
      let sourceName = 'the pasted text';
      if (chosen) {
        const decoded = importer.decodeUpload(file.data);
        if (decoded.error) return refuse(decoded.error);
        text = decoded.text;
        sourceName = `the file ${file.filename || 'upload.csv'}`;
      }
      const preview = importer.buildPreview(db, text);
      return page(preview.fileErrors.length ? 400 : 200, views.importPage(ctx, {
        preview, csvText: chosen ? '' : pasted, csvB64: Buffer.from(text, 'utf8').toString('base64'), sourceName,
      }));
    }
    if (pathname === '/import/confirm' && method === 'POST') {
      if (!isAdmin) return denied();
      const csvB64 = body.csv_b64 || '';
      const text = Buffer.from(csvB64, 'base64').toString('utf8');
      const sourceName = String(body.source || '').slice(0, 200);
      try {
        const result = importer.importCsv(db, text, { actor: me, at, expectReady: String(body.expect_ready ?? ''), sourceName });
        return go(`/import/batches/${encodeURIComponent(result.batchId)}`, result.message);
      } catch (err) {
        if (!(err instanceof repo.UserError)) throw err;
        return page(err.status, views.importPage(ctx, { errors: err.messages, preview: err.preview || null, csvB64, sourceName }));
      }
    }
    const batchMatch = /^\/import\/batches\/([^/]+)$/.exec(pathname);
    if (batchMatch && method === 'GET') {
      if (!isAdmin) return denied();
      let batchId;
      try { batchId = decodeURIComponent(batchMatch[1]); } catch { return page(404, views.notFoundPage(ctx)); }
      const batch = importer.getImportBatch(db, batchId);
      if (!batch) return page(404, views.notFoundPage(ctx, 'No such import.'));
      return page(200, views.importBatchPage(ctx, { batch }));
    }
    if (pathname === '/export/items.csv' && method === 'GET') {
      if (!isAdmin) return denied();
      return csvDownload(`items-${ctx.today}.csv`, exporter.itemsCsv(db, { today: ctx.today, noticeDays: settings.warranty_notice_days }));
    }
    if (pathname === '/export/assignments.csv' && method === 'GET') {
      if (!isAdmin) return denied();
      return csvDownload(`assignments-${ctx.today}.csv`, exporter.assignmentsCsv(db));
    }

    // ----- Admin: Outbox -----
    if (pathname === '/admin/outbox' && method === 'GET') {
      if (!isAdmin) return denied();
      return page(200, views.outboxPage(ctx, { notifications: outbox.listNotifications(db), providerConfigured: !!emailSender }));
    }

    // ----- Admin: Types -----
    if (pathname === '/admin/types' && method === 'GET') {
      if (!isAdmin) return denied();
      return page(200, views.typesPage(ctx, { types: repo.listTypes(db) }));
    }
    if (pathname === '/admin/types' && method === 'POST') {
      if (!isAdmin) return denied();
      const types = repo.listTypes(db);
      const { name, errors } = validateTypeName(body.name, types);
      if (errors.length) return page(400, views.typesPage(ctx, { types, errors, newName: body.name || '' }));
      repo.addType(db, name);
      return go('/admin/types', `Added the type ${name}.`);
    }
    const typeMatch = /^\/admin\/types\/([^/]+)\/(rename|activate|deactivate)$/.exec(pathname);
    if (typeMatch && method === 'POST') {
      if (!isAdmin) return denied();
      const id = decodeURIComponent(typeMatch[1]);
      const types = repo.listTypes(db);
      const type = types.find((t) => t.id === id);
      if (!type) return page(404, views.notFoundPage(ctx, 'No such type.'));
      if (typeMatch[2] === 'rename') {
        const { name, errors } = validateTypeName(body.name, types, id);
        if (errors.length) return page(400, views.typesPage(ctx, { types, errors }));
        repo.renameType(db, id, name);
        return go('/admin/types', name === type.name ? 'No changes to save.' : `Renamed ${type.name} to ${name}.`);
      }
      const active = typeMatch[2] === 'activate';
      repo.setTypeActive(db, id, active);
      return go('/admin/types', `${type.name} is now ${active ? 'active' : 'inactive'}.`);
    }

    // ----- Admin: Settings -----
    const timeZones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
    if (pathname === '/admin/settings' && method === 'GET') {
      if (!isAdmin) return denied();
      return page(200, views.settingsPage(ctx, { form: { ...settings }, nextTag: nextTag(), timeZones }));
    }
    if (pathname === '/admin/settings' && method === 'POST') {
      if (!isAdmin) return denied();
      const { values, errors } = validateSettingsInput(body);
      if (errors.length) {
        return page(400, views.settingsPage(ctx, { form: { ...body, next_tag_number: settings.next_tag_number }, errors, nextTag: nextTag(), timeZones }));
      }
      repo.updateSettings(db, values);
      return go('/admin/settings', 'Settings saved.');
    }

    return page(404, views.notFoundPage(ctx));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) {
        const status = err.status || 500;
        send(res, status, status === 500 ? 'Something went wrong.' : err.message, { 'Content-Type': 'text/plain; charset=utf-8' });
      } else res.end();
      if (!err.status) console.error(err);
    });
  });

  return { server, db, clock, resetToSeed, dev };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3101);
  const app = createApp();
  app.server.listen(port, () => {
    console.log(`Equipment Tracker on http://localhost:${port} (${app.dev ? 'development' : 'production'} mode)`);
  });
  const stop = () => { app.server.close(); app.db.close(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

module.exports = { createApp };
