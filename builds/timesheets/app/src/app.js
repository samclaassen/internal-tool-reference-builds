'use strict';
// HTTP app: routing, sign-in, admin pages and development controls.
const http = require('node:http');
const crypto = require('node:crypto');
const { openDb, isEmpty } = require('./db');
const { createClock } = require('./clock');
const { resetToSeed } = require('./seed');
const auth = require('./auth');
const A = require('./admin');
const V = require('./views');
const W = require('./weekview');
const T = require('./timesheet');
const AP = require('./approval');
const AV = require('./approvalview');
const R = require('./reports');
const L = require('./activity');
const RV = require('./reportsview');
const J = require('./job');
const { createMailer, webhookSender, getNotification } = require('./outbox');
const { zonedToUtcMs, isDateString, dateInZone, timeInZone, addDays, mondayOf } = require('./time');

const MAX_BODY = 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new A.UserError('Request too large.', 413)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function parseBody(req) {
  if (req.method !== 'POST') return {};
  const text = await readBody(req);
  const type = String(req.headers['content-type'] || '').toLowerCase();
  if (type.includes('application/json')) {
    if (!text.trim()) return {};
    let data;
    try { data = JSON.parse(text); } catch { throw new A.UserError('Request body is not valid JSON.'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new A.UserError('Request body must be a JSON object.');
    const out = {};
    for (const [k, v] of Object.entries(data)) out[k] = Array.isArray(v) ? v.map(String) : (v === null ? '' : String(v));
    return out;
  }
  const out = Object.create(null);
  for (const [k, v] of new URLSearchParams(text)) {
    if (k in out) out[k] = [].concat(out[k], v); else out[k] = v;
  }
  return out;
}

function safeReturn(v) {
  const s = String(A.one(v) || '');
  return s.startsWith('/') && !s.startsWith('//') && !s.includes('\\') ? s : '/';
}
function withNotice(path, notice) {
  return path + (path.includes('?') ? '&' : '?') + 'notice=' + notice;
}

function createApp(options = {}) {
  const env = options.env ?? process.env.NODE_ENV ?? 'development';
  const dev = env !== 'production';
  const cfg = {
    dev,
    companyDomain: (options.companyDomain ?? process.env.COMPANY_EMAIL_DOMAIN ?? 'fernway.example').toLowerCase(),
    trustedEmailHeader: options.trustedEmailHeader ?? process.env.TRUSTED_EMAIL_HEADER ?? '',
    sessionSecret: options.sessionSecret ?? process.env.SESSION_SECRET ?? (dev ? 'development-only-session-secret' : crypto.randomBytes(32).toString('hex')),
    // Section 11: the scheduled job endpoint needs this secret in a header. Development defaults it.
    cronSecret: options.cronSecret ?? process.env.CRON_SECRET ?? (dev ? 'dev-cron-secret' : ''),
  };
  const db = options.db ?? openDb(options.dbPath ?? process.env.DATABASE_PATH ?? 'data/timesheets.db');
  const clock = createClock(db, { dev });
  const emailWebhook = options.emailWebhookUrl ?? process.env.EMAIL_WEBHOOK_URL ?? '';
  const mailer = createMailer(db, clock, {
    send: options.sendEmail ?? (emailWebhook ? webhookSender(emailWebhook) : null),
    log: options.logEmails ?? !process.env.NODE_TEST_CONTEXT,
  });

  if (isEmpty(db)) {
    if (dev) {
      resetToSeed(db, clock);
    } else {
      db.prepare('INSERT INTO settings (id, company_name) VALUES (?, ?)').run('settings', process.env.COMPANY_NAME || 'Timesheets');
      if (process.env.ADMIN_EMAIL) {
        A.createPerson(db, clock, null, { name: process.env.ADMIN_NAME || process.env.ADMIN_EMAIL, email: process.env.ADMIN_EMAIL, is_admin: '1' });
      }
    }
  }

  // ---------- response helpers ----------
  function send(ctx, status, body, type = 'text/html; charset=utf-8', headers = {}) {
    ctx.res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      ...ctx.extraHeaders,
      ...headers,
    });
    ctx.res.end(body);
  }
  const page = (ctx, status, htmlText) => send(ctx, status, htmlText);
  const json = (ctx, status, data) => send(ctx, status, JSON.stringify(data), 'application/json; charset=utf-8');
  function redirect(ctx, location, data = {}) {
    if (ctx.wantsJson) return json(ctx, 200, { ok: true, ...data });
    send(ctx, 303, '', 'text/plain', { Location: location });
  }
  function fail(ctx, status, message, renderPage) {
    if (ctx.wantsJson) return json(ctx, status, { error: message });
    page(ctx, status, renderPage ? renderPage() : V.messagePage(ctx, status === 404 ? 'Not found' : 'Error', message));
  }
  function notFound(ctx) {
    if (ctx.wantsJson) return json(ctx, 404, { error: 'Not found' });
    page(ctx, 404, V.notFoundPage(ctx));
  }
  function devState(ctx) {
    const tz = ctx.settings.time_zone;
    const ms = clock.nowMs();
    return { now: new Date(ms).toISOString(), team_date: dateInZone(ms, tz), team_time: timeInZone(ms, tz), time_zone: tz,
      offset_ms: clock.getOffsetMs(), user: ctx.user ? { id: ctx.user.id, name: ctx.user.name, email: ctx.user.email } : null };
  }

  /** Run an admin action: redirect on success, re-render the form page with the message on a rule failure. */
  function action(ctx, run, success, rerender) {
    let result;
    try {
      result = run();
    } catch (e) {
      if (!(e instanceof A.UserError)) throw e;
      if (e.status === 404) return notFound(ctx);
      return fail(ctx, e.status, e.message, () => rerender(e.message));
    }
    const [location, data] = success(result);
    return redirect(ctx, location, data);
  }


  // ---------- My week helpers ----------
  function showWeek(ctx, person, date, mode, extra = {}) {
    const monday = mondayOf(date);
    const day = extra.day ?? ctx.url.searchParams.get('day') ?? '';
    if (ctx.wantsJson) {
      const week = T.getWeek(db, person.id, monday);
      let entries = week ? T.weekEntries(db, week.id) : [];
      if (mode === 'owner') entries = entries.filter((e) => e.owner_id === ctx.user.id);
      return json(ctx, extra.statusCode || 200, {
        ...(extra.error ? { error: extra.error } : {}),
        person: { id: person.id, name: person.name }, week_start: monday,
        week: week || { status: 'draft', week_start: monday, person_id: person.id },
        entries: entries.map((e) => ({ id: e.id, project_id: e.project_id, project: A.projectLabel(e), date: e.date, minutes: e.minutes, note: e.note })),
        total_minutes: entries.reduce((a, e) => a + e.minutes, 0),
      });
    }
    page(ctx, extra.statusCode || 200, W.weekPage(ctx, { person, monday, mode, day, error: extra.error, values: extra.values, form: extra.form }));
  }

  /** Which week to re-render after a failed entry edit/delete. */
  function entryContext(ctx, id, keepValues) {
    const e = T.getEntry(db, id);
    if (!e || e.person_id !== ctx.user.id) return { monday: null };
    return { monday: mondayOf(e.date), day: e.date, form: keepValues ? e.id : undefined };
  }

  /** Run a timesheet action; deliver queued emails; redirect, or re-render My week with the message. */
  async function weekAction(ctx, run, success, where) {
    let result;
    try {
      result = run();
    } catch (e) {
      if (!(e instanceof A.UserError)) throw e;
      if (e.status === 404) return notFound(ctx);
      if (ctx.wantsJson) return json(ctx, e.status, { error: e.message });
      const w = where();
      const monday = w.monday || mondayOf(T.today(db, clock));
      return page(ctx, e.status, W.weekPage(ctx, { person: ctx.user, monday, mode: 'self', day: w.day || '',
        error: e.message, values: ctx.body, form: w.form }));
    }
    await mailer.flush(); // a notification failure never blocks the action
    const [location, data] = success(result);
    return redirect(ctx, location, data);
  }

  // ---------- routes ----------
  const routes = [];
  const route = (method, pattern, handler, opts = {}) => routes.push({ method, pattern, handler, ...opts });

  route('GET', /^\/$/, (ctx) => showWeek(ctx, ctx.user, T.today(db, clock), 'self'));
  route('GET', /^\/week\/([\w-]+)$/, (ctx, date) => {
    if (!isDateString(date)) return notFound(ctx);
    const monday = mondayOf(date);
    if (monday !== date) return redirect(ctx, `/week/${monday}${ctx.url.search}`);
    showWeek(ctx, ctx.user, monday, 'self');
  });
  route('GET', /^\/people\/([\w-]+)\/week\/([\w-]+)$/, (ctx, personId, date) => {
    const person = A.getPerson(db, personId);
    if (!person || !isDateString(date)) return notFound(ctx);
    const monday = mondayOf(date);
    if (person.id === ctx.user.id) return redirect(ctx, `/week/${monday}${ctx.url.search}`);
    if (monday !== date) return redirect(ctx, `/people/${person.id}/week/${monday}${ctx.url.search}`);
    // R7: members see their own weeks; managers their direct reports'; project owners entries on their projects;
    // admins everything; and a week's approver can open that week.
    const mode = AP.weekAccess(db, ctx.user, T.getWeek(db, person.id, monday), person);
    if (!mode) return notFound(ctx);
    showWeek(ctx, person, monday, mode);
  });

  // ---------- Approvals (section 9, screen 2; section 7 approve / reject / withdraw approval) ----------
  route('GET', /^\/approvals$/, (ctx) => {
    if (ctx.wantsJson) {
      return json(ctx, 200, {
        waiting: AP.waitingFor(db, ctx.user.id).map((w) => ({ id: w.id, person_id: w.person_id, person: w.person_name, week_start: w.week_start,
          version: w.version, submitted_at: w.submitted_at, total_minutes: w.totals.minutes, billable_minutes: w.totals.billable_minutes })),
      });
    }
    page(ctx, 200, AV.approvalsPage(ctx));
  });

  const weekUrl = (ctx, week) => (week.person_id === ctx.user.id ? `/week/${week.week_start}` : `/people/${week.person_id}/week/${week.week_start}`);

  /** Run an approval action; deliver queued emails; redirect, or re-render the page it came from with the message. */
  async function decisionAction(ctx, weekId, run, notice) {
    let result;
    try {
      result = run();
    } catch (e) {
      if (!(e instanceof A.UserError)) throw e;
      if (e.status === 404) return notFound(ctx);
      if (ctx.wantsJson) return json(ctx, e.status, { error: e.message });
      if (A.one(ctx.body.from) === 'approvals') return page(ctx, e.status, AV.approvalsPage(ctx, { error: e.message, values: ctx.body }));
      const week = T.getWeekById(db, String(weekId));
      const person = week && A.getPerson(db, week.person_id);
      const mode = week && AP.weekAccess(db, ctx.user, week, person);
      if (!mode) return notFound(ctx);
      return page(ctx, e.status, W.weekPage(ctx, { person, monday: week.week_start, mode, day: '', error: e.message,
        values: { ...ctx.body, week_id: week.id }, form: 'decide' }));
    }
    await mailer.flush(); // a notification failure never blocks the action
    const w = result.week;
    const location = A.one(ctx.body.from) === 'approvals' ? `/approvals?notice=${notice}` : `${weekUrl(ctx, w)}?notice=${notice}`;
    return redirect(ctx, location, { week: w, ...(result.warnings ? { budget_warnings: result.warnings } : {}) });
  }
  route('POST', /^\/weeks\/([\w-]+)\/approve$/, (ctx, id) => decisionAction(ctx, id,
    () => AP.approveWeek(db, clock, ctx.user, id, ctx.body), 'approved'));
  route('POST', /^\/weeks\/([\w-]+)\/reject$/, (ctx, id) => decisionAction(ctx, id,
    () => AP.rejectWeek(db, clock, ctx.user, id, ctx.body), 'rejected'));
  route('POST', /^\/weeks\/([\w-]+)\/withdraw-approval$/, (ctx, id) => decisionAction(ctx, id,
    () => AP.withdrawApproval(db, clock, ctx.user, id, ctx.body), 'approval_withdrawn'));

  // ---------- Projects (section 9, screen 3) ----------
  route('GET', /^\/projects$/, (ctx) => {
    if (ctx.wantsJson) {
      const P = require('./projects');
      return json(ctx, 200, { projects: P.projectSummaries(db, AV.visibleProjectIds(db, ctx.user)).map((s) => ({
        id: s.project.id, name: s.project.name, client: s.project.client_name, owner: s.project.owner_name,
        billable: !!s.project.billable, rate_cents: s.project.rate_cents, budget_minutes: s.project.budget_minutes,
        used_minutes: s.used_minutes, draft_minutes: s.draft_minutes, burn_percent: s.burn, value_cents: s.value_cents })) });
    }
    page(ctx, 200, AV.projectsPage(ctx));
  });
  route('GET', /^\/projects\/([\w-]+)$/, (ctx, id) => {
    const project = A.getProject(db, id);
    // R7: project owners see all hours on their project; admins everything; anyone else gets "Not found".
    if (!project || !AV.canSeeProject(ctx.user, project)) return notFound(ctx);
    if (ctx.wantsJson) {
      const d = require('./projects').projectDetail(db, project);
      return json(ctx, 200, { project: { id: project.id, name: project.name }, used_minutes: d.used_minutes, draft_minutes: d.draft_minutes,
        burn_percent: d.burn, value_cents: d.value_cents,
        by_person: d.byPerson.map((x) => ({ person_id: x.person_id, name: x.name, approved: x.totals.approved, submitted: x.totals.submitted, draft: x.totals.draft })),
        by_week: d.byWeek.map((x) => ({ week_id: x.week_id, week_start: x.week_start, person_id: x.person_id, status: x.status,
          minutes: x.totals.all.minutes, value_cents: x.totals.all.value_cents, rates: x.rates })) });
    }
    page(ctx, 200, AV.projectDetailPage(ctx, project));
  });

  // ---------- Reports (section 9, screen 4) and exports (section 12) ----------
  const queryOf = (ctx) => Object.fromEntries(ctx.url.searchParams);
  function csv(ctx, filename, text) {
    send(ctx, 200, text, 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="${filename}"` });
  }
  /** Build everything the Reports page shows. A rule failure is returned as `error` (with what was typed). */
  function reportsData(ctx, q) {
    const out = { values: q };
    try {
      out.range = R.parseRange(q, T.today(db, clock));
      out.group = R.parseGroup(q);
      out.report = R.buildReport(db, ctx.user, { ...out.range, group: out.group });
      if (ctx.user.is_admin) {
        const client = R.parseClient(db, { client_id: q.client_id || 'all' });
        out.preview = { client, approved: R.approvedEntries(db, { ...out.range, client }), submitted: R.submittedWeeks(db, { ...out.range, client }) };
      }
    } catch (e) {
      if (!(e instanceof A.UserError)) throw e;
      out.error = e.message;
      out.status = e.status;
    }
    return out;
  }
  function reportJson(report) {
    const b = (x) => ({ minutes: x.minutes, billable_minutes: x.billable_minutes, value_cents: x.value_cents });
    return { from: report.from, to: report.to, group: report.group, draft_minutes: report.draft_minutes,
      rows: report.rows.map((g) => ({ key: g.key || null, label: g.label, all: b(g.all), approved: b(g.approved), submitted: b(g.submitted) })),
      total: { all: b(report.total.all), approved: b(report.total.approved), submitted: b(report.total.submitted) } };
  }
  route('GET', /^\/reports$/, (ctx) => {
    const d = reportsData(ctx, queryOf(ctx));
    if (d.error) return fail(ctx, d.status, d.error, () => RV.reportsPage(ctx, d));
    if (ctx.wantsJson) return json(ctx, 200, reportJson(d.report));
    page(ctx, 200, RV.reportsPage(ctx, d));
  });
  route('GET', /^\/reports\/export\.csv$/, (ctx) => {
    const q = queryOf(ctx);
    const d = reportsData(ctx, q);
    if (d.error) return fail(ctx, d.status, d.error, () => RV.reportsPage(ctx, d));
    csv(ctx, `report_by_${d.report.group}_${d.report.from}_to_${d.report.to}.csv`, R.reportCsv(d.report));
  });
  const EXPORT_ADMIN_ONLY = 'Only admins can download the invoicing exports.';
  function exportRoute(kind) {
    return (ctx) => {
      const q = queryOf(ctx);
      if (!ctx.user.is_admin) return fail(ctx, 403, EXPORT_ADMIN_ONLY, () => V.messagePage(ctx, 'Exports', EXPORT_ADMIN_ONLY));
      let range, client;
      try {
        range = R.parseRange(q, T.today(db, clock));
        client = R.parseClient(db, q);
      } catch (e) {
        if (!(e instanceof A.UserError)) throw e;
        return fail(ctx, e.status, e.message, () => RV.reportsPage(ctx, { ...reportsData(ctx, { ...q, client_id: q.client_id || 'all' }), error: e.message, values: q }));
      }
      if (kind === 'approved') {
        const rows = R.approvedEntries(db, { ...range, client });
        if (ctx.wantsJson) {
          return json(ctx, 200, { client: client.name, from: range.from, to: range.to, entries: rows.map((r) => ({ id: r.id, date: r.date,
            client: r.client_name || 'Internal', project: r.project_name, person: r.person_name, minutes: r.minutes, note: r.note,
            rate_cents: r.rate_cents, value_cents: r.value_cents })) });
        }
        return csv(ctx, R.exportFilename('approved-hours', client, range), R.approvedCsv(rows));
      }
      const weeks = R.submittedWeeks(db, { ...range, client });
      if (ctx.wantsJson) {
        return json(ctx, 200, { client: client.name, from: range.from, to: range.to, weeks: weeks.map((w) => ({ id: w.id, person_id: w.person_id,
          person: w.person_name, week_start: w.week_start, submitted_at: w.submitted_at, approver: w.approver_name, minutes: w.totals.minutes,
          billable_minutes: w.totals.billable_minutes, value_cents: w.totals.value_cents })) });
      }
      return csv(ctx, R.exportFilename('submitted-not-approved', client, range), R.submittedCsv(weeks, ctx.settings.time_zone));
    };
  }
  route('GET', /^\/exports\/approved\.csv$/, exportRoute('approved'));
  route('GET', /^\/exports\/submitted\.csv$/, exportRoute('submitted'));

  // ---------- Activity log (section 9, screen 5; admins) ----------
  route('GET', /^\/activity$/, (ctx) => {
    const q = queryOf(ctx);
    let filters;
    try {
      filters = L.parseFilters(db, q, ctx.settings.time_zone);
    } catch (e) {
      if (!(e instanceof A.UserError)) throw e;
      return fail(ctx, e.status, e.message, () => RV.activityPage(ctx, { filters: null, result: null, error: e.message, values: q }));
    }
    const result = L.listEvents(db, filters);
    if (ctx.wantsJson) {
      return json(ctx, 200, { total: result.total, page: filters.page, pages: result.pages, events: result.rows.map((ev) => ({
        id: ev.id, type: ev.type, created_at: ev.created_at, actor_id: ev.actor_id, actor: ev.actor_name || null, week_id: ev.week_id,
        project_id: ev.project_id, data: ev.data, description: L.describe(db, ev) })) });
    }
    page(ctx, 200, RV.activityPage(ctx, { filters, result }));
  }, { admin: true });

  // ---------- Scheduled job (section 11) ----------
  async function cronHandler(ctx) {
    if (!cfg.cronSecret) return json(ctx, 503, { error: 'The scheduled job is disabled: set CRON_SECRET.' });
    if (!J.cronAuthorized(ctx.req, cfg.cronSecret)) {
      return json(ctx, 401, { error: 'Missing or wrong CRON_SECRET. Send it in the X-Cron-Secret header (or Authorization: Bearer).' });
    }
    const result = await J.runJob(db, clock, mailer);
    json(ctx, 200, { ok: true, ...result });
  }
  route('POST', /^\/cron\/hourly$/, cronHandler, { public: true });
  route('GET', /^\/cron\/hourly$/, cronHandler, { public: true });

  // Entries (section 7; R1 to R5, R7, R8, R14)
  route('POST', /^\/entries$/, (ctx) => weekAction(ctx,
    () => T.addEntry(db, clock, ctx.user, ctx.body),
    (r) => [`/week/${r.week.week_start}?day=${r.entry.date}&notice=entry_added#day`, { entry: r.entry, week: r.week }],
    () => {
      const d = String(A.one(ctx.body.date) || '').trim();
      return { monday: isDateString(d) ? mondayOf(d) : null, day: d, form: 'add' };
    }));
  route('POST', /^\/entries\/([\w-]+)$/, (ctx, id) => weekAction(ctx,
    () => T.editEntry(db, clock, ctx.user, id, ctx.body),
    (r) => [`/week/${r.week.week_start}?day=${r.entry.date}&notice=entry_saved#day`, { entry: r.entry, week: r.week }],
    () => entryContext(ctx, id, true)));
  route('POST', /^\/entries\/([\w-]+)\/delete$/, (ctx, id) => weekAction(ctx,
    () => T.deleteEntry(db, clock, ctx.user, id),
    (r) => [`/week/${r.week.week_start}?day=${r.entry.date}&notice=entry_deleted#day`, { deleted: r.entry.id, week: r.week }],
    () => entryContext(ctx, id, false)));

  // Submit and withdraw (section 7; R6)
  route('POST', /^\/week\/([\w-]+)\/submit$/, (ctx, date) => weekAction(ctx,
    () => T.submitWeek(db, clock, ctx.user, date, ctx.body),
    (r) => [`/week/${r.week.week_start}?notice=submitted`, { week: r.week, approver: { id: r.approver.id, name: r.approver.name }, budget_warnings: r.warnings || [] }],
    () => ({ monday: isDateString(date) ? mondayOf(date) : null, form: 'submit' })));
  route('POST', /^\/week\/([\w-]+)\/withdraw$/, (ctx, date) => weekAction(ctx,
    () => T.withdrawWeek(db, clock, ctx.user, date),
    (r) => [`/week/${r.week.week_start}?notice=withdrawn`, { week: r.week }],
    () => ({ monday: isDateString(date) ? mondayOf(date) : null })));

  // Admin: Outbox
  route('GET', /^\/admin\/outbox$/, (ctx) => {
    if (ctx.wantsJson) {
      const { listNotifications } = require('./outbox');
      return json(ctx, 200, { notifications: listNotifications(db, { status: ctx.url.searchParams.get('status') || undefined }) });
    }
    page(ctx, 200, W.outboxPage(ctx, { status: ctx.url.searchParams.get('status') }));
  }, { admin: true });
  route('GET', /^\/admin\/outbox\/([\w-]+)$/, (ctx, id) => {
    const n = getNotification(db, id);
    if (!n) return notFound(ctx);
    if (ctx.wantsJson) return json(ctx, 200, { notification: n });
    page(ctx, 200, W.outboxItemPage(ctx, n));
  }, { admin: true });
  route('GET', /^\/signin$/, (ctx) => {
    if (ctx.user) return redirect(ctx, '/');
    page(ctx, 200, V.signinPage(ctx));
  }, { public: true });
  route('POST', /^\/signout$/, (ctx) => {
    ctx.extraHeaders['Set-Cookie'] = auth.clearSessionCookie();
    redirect(ctx, '/signin');
  }, { public: true });
  route('GET', /^\/admin$/, (ctx) => redirect(ctx, '/admin/people'), { admin: true });

  // People
  route('GET', /^\/admin\/people$/, (ctx) => page(ctx, 200, V.peoplePage(ctx)), { admin: true });
  route('POST', /^\/admin\/people$/, (ctx) => action(ctx,
    () => A.createPerson(db, clock, ctx.user, ctx.body),
    (p) => ['/admin/people?notice=person_added', { person: p }],
    (error) => V.peoplePage(ctx, { error, values: ctx.body })), { admin: true });
  route('GET', /^\/admin\/people\/([\w-]+)$/, (ctx, id) => {
    const person = A.getPerson(db, id);
    if (!person) return notFound(ctx);
    page(ctx, 200, V.personEditPage(ctx, person));
  }, { admin: true });
  route('POST', /^\/admin\/people\/([\w-]+)$/, (ctx, id) => action(ctx,
    () => A.updatePerson(db, clock, ctx.user, id, ctx.body),
    (p) => [`/admin/people/${p.id}?notice=person_saved`, { person: p }],
    (error) => V.personEditPage(ctx, A.getPerson(db, id), { error, values: ctx.body })), { admin: true });
  route('POST', /^\/admin\/people\/([\w-]+)\/reassign$/, (ctx, id) => action(ctx,
    () => A.reassignApprovals(db, clock, ctx.user, id, ctx.body),
    (n) => [`/admin/people/${id}?notice=approvals_reassigned`, { reassigned: n }],
    (error) => V.personEditPage(ctx, A.getPerson(db, id), { error })), { admin: true });

  // Clients and projects
  route('GET', /^\/admin\/clients$/, (ctx) => page(ctx, 200, V.clientsPage(ctx)), { admin: true });
  route('POST', /^\/admin\/clients$/, (ctx) => action(ctx,
    () => A.createClient(db, clock, ctx.user, ctx.body),
    (c) => ['/admin/clients?notice=client_added', { client: c }],
    (error) => V.clientsPage(ctx, { error, values: ctx.body, form: 'client' })), { admin: true });
  route('GET', /^\/admin\/clients\/([\w-]+)$/, (ctx, id) => {
    const client = A.getClient(db, id);
    if (!client) return notFound(ctx);
    page(ctx, 200, V.clientEditPage(ctx, client));
  }, { admin: true });
  route('POST', /^\/admin\/clients\/([\w-]+)$/, (ctx, id) => action(ctx,
    () => A.updateClient(db, clock, ctx.user, id, ctx.body),
    (c) => [`/admin/clients/${c.id}?notice=client_saved`, { client: c }],
    (error) => V.clientEditPage(ctx, A.getClient(db, id), { error, values: ctx.body })), { admin: true });
  route('POST', /^\/admin\/projects$/, (ctx) => action(ctx,
    () => A.createProject(db, clock, ctx.user, ctx.body),
    (p) => [`/admin/projects/${p.id}?notice=project_added`, { project: p }],
    (error) => V.clientsPage(ctx, { error, values: ctx.body, form: 'project' })), { admin: true });
  route('GET', /^\/admin\/projects\/([\w-]+)$/, (ctx, id) => {
    const project = A.getProject(db, id);
    if (!project) return notFound(ctx);
    page(ctx, 200, V.projectEditPage(ctx, project));
  }, { admin: true });
  route('POST', /^\/admin\/projects\/([\w-]+)$/, (ctx, id) => action(ctx,
    () => A.updateProject(db, clock, ctx.user, id, ctx.body),
    (p) => [`/admin/projects/${p.id}?notice=project_saved`, { project: p }],
    (error) => V.projectEditPage(ctx, A.getProject(db, id), { error, values: ctx.body })), { admin: true });
  route('POST', /^\/admin\/projects\/([\w-]+)\/assignments$/, (ctx, id) => action(ctx,
    () => A.addAssignment(db, clock, ctx.user, id, ctx.body),
    (p) => [`/admin/projects/${id}?notice=assigned`, { person_id: p.id }],
    (error) => V.projectEditPage(ctx, A.getProject(db, id), { error })), { admin: true });
  route('POST', /^\/admin\/projects\/([\w-]+)\/assignments\/([\w-]+)\/delete$/, (ctx, id, personId) => action(ctx,
    () => A.removeAssignment(db, clock, ctx.user, id, personId),
    (p) => [`/admin/projects/${id}?notice=unassigned`, { person_id: p.id }],
    (error) => V.projectEditPage(ctx, A.getProject(db, id), { error })), { admin: true });

  // Settings
  route('GET', /^\/admin\/settings$/, (ctx) => page(ctx, 200, V.settingsPage(ctx)), { admin: true });
  route('POST', /^\/admin\/settings$/, (ctx) => action(ctx,
    () => A.updateSettings(db, clock, ctx.user, ctx.body),
    (s) => ['/admin/settings?notice=settings_saved', { settings: s }],
    (error) => V.settingsPage(ctx, { error, values: ctx.body })), { admin: true });

  // Development controls (404 in production)
  route('GET', /^\/dev\/state$/, (ctx) => json(ctx, 200, devState(ctx)), { public: true, devOnly: true });
  route('POST', /^\/dev\/login$/, (ctx) => {
    const b = ctx.body;
    let result;
    if (b.email !== undefined && String(A.one(b.email)).trim()) {
      result = auth.resolveVerifiedEmail(db, A.one(b.email), cfg.companyDomain);
    } else {
      const p = A.getPerson(db, String(A.one(b.person_id) || '').trim());
      result = p && p.active ? { person: p } : { error: auth.NOT_ADDED };
    }
    if (!result.person) {
      ctx.extraHeaders['Set-Cookie'] = auth.clearSessionCookie();
      ctx.user = null;
      return fail(ctx, 403, result.error, () => V.signinPage(ctx, { error: result.error }));
    }
    ctx.extraHeaders['Set-Cookie'] = auth.makeSessionCookie(result.person.id, cfg.sessionSecret);
    redirect(ctx, safeReturn(b.return_to), { user: { id: result.person.id, name: result.person.name } });
  }, { public: true, devOnly: true });
  route('POST', /^\/dev\/clock$/, (ctx) => {
    const b = ctx.body;
    const tz = ctx.settings.time_zone;
    const intField = (k) => {
      if (b[k] === undefined || String(A.one(b[k])).trim() === '') return 0;
      const s = String(A.one(b[k])).trim();
      if (!/^-?\d{1,6}$/.test(s)) throw new A.UserError(`${k === 'add_days' ? 'Days' : 'Hours'} must be a whole number.`);
      return Number(s);
    };
    try {
      if (A.flag(b.real, 0)) {
        clock.setOffsetMs(0);
      } else if (b.at !== undefined && String(A.one(b.at)).trim()) {
        const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/.exec(String(A.one(b.at)).trim());
        if (!m || !isDateString(m[1]) || Number(m[2]) > 23 || Number(m[3]) > 59) throw new A.UserError('Enter the date and time as YYYY-MM-DDTHH:MM (team time).');
        clock.setTo(zonedToUtcMs(m[1], `${m[2]}:${m[3]}`, tz));
      } else {
        const days = intField('add_days');
        const hours = intField('add_hours');
        if (!days && !hours) throw new A.UserError('Enter a number of days or hours to move the clock.');
        // Days are calendar days in team time (keeps the wall-clock time across DST); hours are elapsed hours.
        const ms = clock.nowMs();
        const date = dateInZone(ms, tz), time = timeInZone(ms, tz);
        const wallStart = zonedToUtcMs(date, time, tz);
        const target = zonedToUtcMs(addDays(date, days), time, tz) + (ms - wallStart) + hours * 3600000;
        clock.setTo(target);
      }
    } catch (e) {
      if (!(e instanceof A.UserError)) throw e;
      return fail(ctx, 400, e.message, () => V.messagePage(ctx, 'Development clock', e.message));
    }
    redirect(ctx, withNotice(safeReturn(b.return_to), 'clock'), devState(ctx));
  }, { public: true, devOnly: true });
  route('POST', /^\/dev\/run-job$/, async (ctx) => {
    // Development-only "run job now": the same job the CRON_SECRET endpoint runs, without the secret.
    const r = await J.runJob(db, clock, mailer);
    const summary = `jr=${r.reminders.length}&jb=${r.budget_warnings.length}&jf=${r.retried}`;
    redirect(ctx, withNotice(safeReturn(ctx.body.return_to), 'job_ran') + '&' + summary, { ok: true, ...r });
  }, { public: true, devOnly: true });
  route('POST', /^\/dev\/reset$/, (ctx) => {
    resetToSeed(db, clock);
    ctx.settings = A.getSettings(db);
    const id = auth.readSessionPersonId(ctx.req, cfg.sessionSecret);
    ctx.user = id ? A.getPerson(db, id) || null : null;
    redirect(ctx, withNotice(safeReturn(ctx.body.return_to), 'reset'), devState(ctx));
  }, { public: true, devOnly: true });

  // ---------- dispatcher ----------
  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const accept = String(req.headers.accept || '');
    const ctype = String(req.headers['content-type'] || '');
    const ctx = {
      req, res, url, db, clock, cfg, dev, extraHeaders: {}, body: {}, mailerConfigured: mailer.configured,
      wantsJson: (accept.includes('application/json') && !accept.includes('text/html')) || ctype.includes('application/json'),
    };
    try {
      ctx.settings = A.getSettings(db);
      const who = auth.identify(req, db, cfg);
      ctx.user = who.user || null;

      // Basic CSRF defence on top of SameSite=Lax cookies: cross-origin form posts are refused.
      if (req.method === 'POST' && req.headers.origin) {
        let originHost = null;
        try { originHost = new URL(req.headers.origin).host; } catch { /* ignore */ }
        if (originHost !== req.headers.host) return fail(ctx, 403, 'Cross-site requests are not allowed.');
      }

      const match = routes.map((r) => ({ r, m: r.pattern.exec(url.pathname) })).filter((x) => x.m);
      if (!match.length) return notFound(ctx);
      const hit = match.find((x) => x.r.method === req.method);
      if (!hit) return fail(ctx, 405, 'Method not allowed.');
      const r = hit.r;
      if (r.devOnly && !dev) return notFound(ctx);
      ctx.body = await parseBody(req);

      if (!r.public) {
        if (who.denied) {
          if (!cfg.trustedEmailHeader) ctx.extraHeaders['Set-Cookie'] = auth.clearSessionCookie();
          return fail(ctx, 403, auth.NOT_ADDED, () => V.deniedPage(ctx));
        }
        if (!ctx.user) {
          if (req.method === 'GET' && !ctx.wantsJson) return redirect(ctx, '/signin');
          return fail(ctx, 401, 'Sign in first.', () => V.signinPage(ctx, { error: 'Sign in first.' }));
        }
        if (r.admin && !ctx.user.is_admin) {
          return fail(ctx, 403, 'Only admins can open this page.', () => V.forbiddenPage(ctx));
        }
      } else if (who.denied && url.pathname === '/signin') {
        if (!cfg.trustedEmailHeader) ctx.extraHeaders['Set-Cookie'] = auth.clearSessionCookie();
        return fail(ctx, 403, auth.NOT_ADDED, () => V.deniedPage(ctx));
      }
      await r.handler(ctx, ...hit.m.slice(1));
    } catch (err) {
      if (err instanceof A.UserError) return fail(ctx, err.status, err.message);
      console.error(err);
      if (!res.headersSent) {
        if (ctx.wantsJson) json(ctx, 500, { error: 'Something went wrong.' });
        else send(ctx, 500, '<!doctype html><title>Error</title><h1>Something went wrong.</h1><p><a href="/">Home</a></p>');
      }
    }
  }

  const server = http.createServer((req, res) => { handle(req, res); });
  return { server, db, clock, cfg, handle, mailer };
}

module.exports = { createApp };
