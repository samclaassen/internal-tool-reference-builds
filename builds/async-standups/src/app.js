'use strict';
// HTTP application: routing, sessions, pages and form/JSON endpoints.

const http = require('node:http');
const crypto = require('node:crypto');
const { openDb, getSetting, setSetting } = require('./db');
const { createClock } = require('./clock');
const { loadSeed } = require('./seed-data');
const { AppError, getPersonByEmail, requireVisibleStandup, canManage, changeRefusal } = require('./access');
const people = require('./people');
const standups = require('./standups');
const { layout, html, raw, errorBox } = require('./html');
const { fmtDate, fmtSchedule, WEEKDAYS } = require('./format');
const { timeZones, dateInZone, toIso, fromIso, timeInZone } = require('./tz');
const { registerPhase2 } = require('./pages-phase2');
const { registerPhase3 } = require('./pages-phase3');
const { registerPhase4 } = require('./pages-phase4');
const { createOutbox } = require('./outbox');
const { adminNav } = require('./html');

const NOT_ALLOWED = 'Ask an admin to add you.';

// ---------- sessions (signed cookie holding the person's email) ----------
function sessionSecret(db) {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  let s = getSetting(db, 'session_secret');
  if (!s) { s = crypto.randomBytes(32).toString('hex'); setSetting(db, 'session_secret', s); }
  return s;
}
function sign(secret, value) { return crypto.createHmac('sha256', secret).update(value).digest('base64url'); }
function makeSessionCookie(secret, email) {
  const v = Buffer.from(email).toString('base64url');
  return `${v}.${sign(secret, v)}`;
}
function readSessionCookie(secret, cookie) {
  if (!cookie) return null;
  const [v, sig] = cookie.split('.');
  if (!v || !sig) return null;
  const expected = sign(secret, v);
  if (expected.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
  return Buffer.from(v, 'base64url').toString();
}
function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// ---------- request bodies ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 1e6) { reject(new AppError(413, 'Request too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function parseBody(req) {
  const text = await readBody(req);
  const type = (req.headers['content-type'] || '').toLowerCase();
  if (type.includes('application/json')) {
    if (!text.trim()) return {};
    try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : {}; } catch { throw new AppError(400, 'The request body is not valid JSON.'); }
  }
  const out = {};
  for (const [k, v] of new URLSearchParams(text)) {
    if (k in out) out[k] = Array.isArray(out[k]) ? [...out[k], v] : [out[k], v];
    else out[k] = v;
  }
  return out;
}

// ---------- routing ----------
function compile(pattern) {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:([a-zA-Z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}/?$`);
  return { re, keys };
}

// Options:
//   fetchImpl    fetch used for Slack webhook posts (default: global fetch)
//   emailSender  async ({ to, subject, body }) => void, the email provider;
//                without one, emails are marked "logged" (section 12)
//   cronSecret   overrides the CRON_SECRET environment variable
//   quiet        no console lines for logged emails
function createApp({
  dbPath, production = process.env.NODE_ENV === 'production', seedIfEmpty = !production,
  fetchImpl, emailSender = null, cronSecret, quiet = false,
} = {}) {
  const db = openDb(dbPath);
  const clock = createClock(db, { production });
  if (seedIfEmpty && db.prepare('SELECT COUNT(*) AS n FROM person').get().n === 0) loadSeed(db);
  const secret = sessionSecret(db);
  const outbox = createOutbox({ db, clock, fetchImpl, emailSender, log: quiet ? null : (m) => console.log(m) });
  const app = {
    db, clock, production, outbox,
    cronSecret: () => (cronSecret !== undefined ? cronSecret : process.env.CRON_SECRET) || '',
  };
  const routes = [];
  const route = (method, pattern, handler, opts = {}) => routes.push({ method, ...compile(pattern), handler, ...opts });

  // ---------- helpers bound to ctx ----------
  function notFound(ctx) {
    if (ctx.json) return ctx.sendJson(404, { error: 'Not found' });
    return layout(ctx, { title: 'Not found', status: 404, body: html`<h1 data-testid="not-found">Not found</h1>` });
  }
  function errorPage(ctx, err) {
    if (err.status === 404) return notFound(ctx);
    if (ctx.json) return ctx.sendJson(err.status, { error: err.message });
    if (err.message === 'Admins only') return adminsOnly(ctx);
    return layout(ctx, { title: 'Refused', status: err.status, body: html`${errorBox(err.message)}<p><a href="javascript:history.back()">Back</a></p>` });
  }
  function adminsOnly(ctx) {
    if (ctx.json) return ctx.sendJson(403, { error: 'Admins only' });
    return layout(ctx, { title: 'Admins only', status: 403, body: html`<h1 data-testid="admins-only">Admins only</h1>${errorBox('Admins only')}` });
  }
  function notAllowedPage(ctx) {
    ctx.clearSession();
    if (ctx.json) return ctx.sendJson(403, { error: NOT_ALLOWED });
    return layout(ctx, { title: 'Sign in', status: 403, body: html`<h1 data-testid="page-heading">Sign in</h1>
      <p class="error" role="alert" data-testid="signin-error">${NOT_ALLOWED}</p>${signInForm('')}` });
  }
  // Runs a mutation; on success redirects (forms) or returns JSON; on refusal
  // returns the exact message with a 4xx status.
  // Notifications the action queued in its transaction are sent after the
  // commit (R17); a failed send never changes the action's outcome.
  async function act(ctx, fn, { redirect, flash, rerender }) {
    let result;
    try {
      result = fn();
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      if (ctx.json || err.status === 404 || !rerender) return errorPage(ctx, err);
      return rerender(err);
    }
    if (result && Array.isArray(result.notifications) && result.notifications.length) {
      try { await outbox.deliverAfterCommit(result.notifications); } catch (e) { if (!quiet) console.error('[outbox]', e && e.message); }
    }
    if (ctx.json) return ctx.sendJson(200, { ok: true, message: flash, result: result === undefined ? null : result });
    return ctx.redirect(typeof redirect === 'function' ? redirect(result) : redirect, flash);
  }
  const currentYear = (ctx) => Number(dateInZone(clock.now(), ctx.user ? ctx.user.time_zone : 'UTC').slice(0, 4));

  // ---------- sign in ----------
  function signInForm(email) {
    return html`<form method="post" action="/signin" class="card" data-testid="signin-form">
      <label for="signin-email">Work email</label>
      <input type="email" id="signin-email" name="email" value="${email}" required data-testid="signin-email" autocomplete="email">
      <p><button type="submit" data-testid="signin-submit">Sign in</button></p>
      <p class="note">Development build: email sign-in stands in for company single sign-on.</p>
    </form>`;
  }
  function signInAs(ctx, email, { checkDomain }) {
    const e = String(email || '').trim().toLowerCase();
    const domain = process.env.COMPANY_EMAIL_DOMAIN;
    const person = getPersonByEmail(db, e);
    const domainOk = !checkDomain || !domain || e.endsWith(`@${domain.toLowerCase()}`);
    if (!person || !person.active || !domainOk) { ctx.devAttemptEmail = e; return notAllowedPage(ctx); }
    ctx.setSession(person.email);
    ctx.user = person;
    return null;
  }
  route('GET', '/signin', (ctx) => {
    if (ctx.user) return ctx.redirect('/');
    layout(ctx, { title: 'Sign in', body: html`<h1 data-testid="page-heading">Sign in</h1>${signInForm('')}` });
  }, { public: true });
  route('POST', '/signin', (ctx) => {
    if (signInAs(ctx, ctx.body.email, { checkDomain: true }) === null) {
      if (ctx.json) return ctx.sendJson(200, { ok: true, email: ctx.user.email });
      ctx.redirect(safeBack(ctx.body.next) || '/');
    }
  }, { public: true });
  route('POST', '/signout', (ctx) => { ctx.clearSession(); ctx.user = null; if (ctx.json) return ctx.sendJson(200, { ok: true }); ctx.redirect('/signin'); }, { public: true });

  route('GET', '/api/me', (ctx) => ctx.sendJson(200, { id: ctx.user.id, name: ctx.user.name, email: ctx.user.email, time_zone: ctx.user.time_zone, is_admin: ctx.user.is_admin }));

  // ---------- development toolbar (absent in production) ----------
  function safeBack(back) {
    const b = String(back || '');
    return b.startsWith('/') && !b.startsWith('//') ? b : null;
  }
  function devDone(ctx, flash) {
    if (ctx.json) return ctx.sendJson(200, { ok: true, now: toIso(clock.now()), user: ctx.user ? ctx.user.email : null });
    ctx.redirect(safeBack(ctx.body.back) || '/', flash);
  }
  if (!production) {
    route('GET', '/dev/clock', (ctx) => ctx.sendJson(200, { now: toIso(clock.now()) }), { public: true });
    route('POST', '/dev/sign-in-as', (ctx) => {
      if (signInAs(ctx, ctx.body.email, { checkDomain: false }) === null) devDone(ctx);
    }, { public: true });
    route('POST', '/dev/clock', (ctx) => {
      let v = String(ctx.body.value || ctx.body.now || '').trim();
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) v += 'Z';
      const ms = Date.parse(v);
      if (!/^\d{4}-\d{2}-\d{2}T/.test(v) || Number.isNaN(ms)) return errorPage(ctx, new AppError(400, 'Enter a date and time in UTC.'));
      clock.set(ms);
      devDone(ctx);
    }, { public: true });
    route('POST', '/dev/clock/plus-hour', (ctx) => { clock.set(clock.now() + 3600e3); devDone(ctx); }, { public: true });
    route('POST', '/dev/clock/plus-day', (ctx) => { clock.set(clock.now() + 86400e3); devDone(ctx); }, { public: true });
    route('POST', '/dev/reset', (ctx) => {
      loadSeed(db);
      // The session is the signed-in email, so it survives the reset when the
      // person exists in the seed.
      const p = ctx.sessionEmail ? getPersonByEmail(db, ctx.sessionEmail) : null;
      ctx.user = p && p.active ? p : null;
      devDone(ctx, 'Seed data loaded.');
    }, { public: true });
  }

  // ---------- Standups list (screen 3) ----------
  route('GET', '/standups', (ctx) => {
    const list = standups.listVisibleStandups(db, ctx.user);
    if (ctx.json) return ctx.sendJson(200, { standups: list.map(standupJson) });
    layout(ctx, {
      title: 'Standups',
      body: html`<h1 data-testid="page-heading">Standups</h1>
      ${ctx.user.is_admin ? html`<p><a href="/standups/new" data-testid="new-standup">New standup</a></p>` : ''}
      ${list.length === 0 ? html`<p data-testid="standups-empty">No standups yet.</p>` : html`<div class="table-wrap"><table data-testid="standups-table">
        <thead><tr><th>Name</th><th>Schedule</th><th>Visibility</th><th>Status</th><th>Your role</th></tr></thead>
        <tbody>${list.map((s) => html`<tr data-testid="standup-row-${s.name}" data-id="${s.id}">
          <td><a href="/standups/${s.id}/settings" data-testid="standup-link-${s.name}">${s.name}</a>
            · <a href="/standups/${s.id}/feed" data-testid="standup-feed-${s.name}">Feed</a>${s.can_manage ? html` · <a href="/standups/${s.id}/insights" data-testid="standup-insights-${s.name}">Insights</a>` : ''}</td>
          <td data-testid="standup-schedule-${s.name}">${fmtSchedule(s)}</td>
          <td data-testid="standup-visibility-${s.name}">${s.visibility === 'team' ? 'Team' : 'Members only'}</td>
          <td data-testid="standup-status-${s.name}">${s.status === 'paused' ? 'Paused' : 'Active'}</td>
          <td data-testid="standup-role-${s.name}">${s.roles.join(', ')}</td></tr>`)}</tbody></table></div>`}`,
    });
  });

  function standupJson(s) {
    // slack_webhook_url is a secret and is never returned.
    const { slack_webhook_url: hook, ...rest } = s;
    return { ...rest, schedule: fmtSchedule(s), slack_webhook_saved: !!hook, slack_webhook_ending: hook ? hook.slice(-4) : null };
  }

  // ---------- New standup (admins) ----------
  function renderNewStandup(ctx, { error = null, status = 200, values = {} } = {}) {
    if (!ctx.user.is_admin) return adminsOnly(ctx);
    const s = {
      name: '', visibility: 'team', timing: 'local', time_zone: 'America/New_York', days: [1, 2, 3, 4, 5],
      prompt_time: '09:30', due_time: '12:00', reminder_minutes: '', summary_time: '', ...values,
    };
    if (values.days !== undefined) s.days = [].concat(values.days).filter((d) => d !== '').map(Number);
    layout(ctx, {
      title: 'New standup', status,
      body: html`<h1 data-testid="page-heading">New standup</h1>${errorBox(error)}
      <form method="post" action="/standups" class="card" data-testid="new-standup-form">
        ${settingsFields(s, false)}
        <h2>First question</h2>
        <p class="note">Add more questions in the standup's settings after saving.</p>
        <label for="nq-text">Question</label>
        <input type="text" id="nq-text" name="question_text" value="${values.question_text || ''}" maxlength="200" style="width:100%" data-testid="new-standup-question-text">
        <label for="nq-kind">Kind</label>
        <select id="nq-kind" name="question_kind" data-testid="new-standup-question-kind">${kindOptions(values.question_kind || 'text')}</select>
        <input type="hidden" name="question_required" value="0">
        <label class="inline"><input type="checkbox" name="question_required" value="1"${values.question_required === undefined || [].concat(values.question_required).includes('1') ? raw(' checked') : ''} data-testid="new-standup-question-required"> Required</label>
        <label for="nq-options">Options (choice only, one per line)</label>
        <textarea id="nq-options" name="question_options" data-testid="new-standup-question-options">${values.question_options || ''}</textarea>
        <p><button type="submit" data-testid="new-standup-submit">Create standup</button></p>
      </form>${tzDatalist()}`,
    });
  }
  route('GET', '/standups/new', (ctx) => renderNewStandup(ctx));
  route('POST', '/standups', (ctx) => act(ctx, () => standupJson(standups.createStandup(db, clock, ctx.user, ctx.body)), {
    redirect: (s) => `/standups/${s.id}/settings`,
    flash: 'Standup created.',
    rerender: (err) => (err.message === 'Admins only' ? adminsOnly(ctx) : renderNewStandup(ctx, { error: err.message, status: err.status, values: ctx.body })),
  }));

  // ---------- Standup settings (screen 6) ----------
  function kindOptions(selected) {
    return ['text', 'choice', 'blocker'].map((k) => html`<option value="${k}"${k === selected ? raw(' selected') : ''}>${k[0].toUpperCase() + k.slice(1)}</option>`);
  }
  let tzCache = null;
  function tzDatalist() {
    if (!tzCache) tzCache = String(html`<datalist id="tz-list">${timeZones().map((z) => html`<option value="${z}">`)}</datalist>`);
    return raw(tzCache);
  }
  function settingsFields(s, disabled) {
    const dis = disabled ? raw(' disabled') : '';
    const days = new Set((s.days || []).map(Number));
    return html`<div class="row">
      <div><label for="st-name">Name</label><input type="text" id="st-name" name="name" value="${s.name}" maxlength="60" required${dis} data-testid="settings-name"></div>
      <div><label for="st-vis">Visibility</label><select id="st-vis" name="visibility"${dis} data-testid="settings-visibility">
        <option value="team"${s.visibility === 'team' ? raw(' selected') : ''}>Team (every active person)</option>
        <option value="members"${s.visibility === 'members' ? raw(' selected') : ''}>Members only</option></select></div>
      <div><label for="st-timing">Timing</label><select id="st-timing" name="timing"${dis} data-testid="settings-timing">
        <option value="local"${s.timing === 'local' ? raw(' selected') : ''}>Local: each person's own time zone</option>
        <option value="fixed"${s.timing === 'fixed' ? raw(' selected') : ''}>Fixed: one time zone for everyone</option></select></div>
      <div><label for="st-tz">Time zone</label><input type="text" id="st-tz" name="time_zone" list="tz-list" value="${s.time_zone}"${dis} data-testid="settings-time-zone"></div>
    </div>
    <fieldset style="border:0;padding:0;margin:8px 0"><legend style="font-weight:600;font-size:14px">Days</legend>
      <input type="hidden" name="days" value="">
      ${WEEKDAYS.map((w, i) => html`<label class="inline"><input type="checkbox" name="days" value="${i + 1}"${days.has(i + 1) ? raw(' checked') : ''}${dis} data-testid="settings-day-${i + 1}"> ${w}</label>`)}
    </fieldset>
    <div class="row">
      <div><label for="st-prompt">Prompt time</label><input type="time" id="st-prompt" name="prompt_time" value="${s.prompt_time}"${dis} data-testid="settings-prompt-time"></div>
      <div><label for="st-due">Due time</label><input type="time" id="st-due" name="due_time" value="${s.due_time}"${dis} data-testid="settings-due-time"></div>
      <div><label for="st-rem">Reminder (minutes after prompt, 15–480, empty for none)</label><input type="number" id="st-rem" name="reminder_minutes" min="15" max="480" value="${s.reminder_minutes ?? ''}"${dis} data-testid="settings-reminder-minutes"></div>
      <div><label for="st-sum">Summary time (empty for none)</label><input type="time" id="st-sum" name="summary_time" value="${s.summary_time ?? ''}"${dis} data-testid="settings-summary-time"></div>
    </div>`;
  }

  function renderSettings(ctx, standup, { error = null, status = 200 } = {}) {
    const editable = canManage(db, ctx.user, standup);
    const dis = editable ? '' : raw(' disabled');
    const questions = standups.listQuestions(db, standup.id);
    const archived = standups.listQuestions(db, standup.id, { archived: true });
    const members = standups.listMembers(db, standup.id);
    const now = clock.now();
    const preview = standups.schedulePreview(db, standup, now);
    const year = currentYear(ctx);
    const memberIds = new Set(members.map((m) => m.person_id));
    const candidates = people.listPeople(db).filter((p) => p.active && !memberIds.has(p.id));
    const base = `/standups/${standup.id}`;

    if (ctx.json) {
      return ctx.sendJson(status, {
        standup: standupJson(standup), can_change: editable, questions, archived_questions: archived,
        members: members.map(({ person_active: _a, ...m }) => m), preview,
      });
    }

    const qRows = questions.map((q, i) => {
      const n = i + 1;
      return html`<div class="card" data-testid="question-row-${n}" data-id="${q.id}">
        <form method="post" action="${base}/questions/${q.id}" data-testid="question-form-${n}">
          <label for="q-text-${n}">Question ${n}</label>
          <input type="text" id="q-text-${n}" name="text" value="${q.text}" maxlength="200" style="width:100%"${dis} data-testid="question-text-${n}">
          <div class="row">
            <div><label for="q-kind-${n}">Kind</label><select id="q-kind-${n}" name="kind"${dis} data-testid="question-kind-${n}">${kindOptions(q.kind)}</select></div>
            <div><label>&nbsp;</label><input type="hidden" name="required" value="0"><label class="inline"><input type="checkbox" name="required" value="1"${q.required ? raw(' checked') : ''}${dis} data-testid="question-required-${n}"> Required</label></div>
          </div>
          <label for="q-opts-${n}">Options (choice only, one per line)</label>
          <textarea id="q-opts-${n}" name="options"${dis} data-testid="question-options-${n}">${(q.options || []).join('\n')}</textarea>
          ${editable ? html`<p><button type="submit" data-testid="question-save-${n}">Save question</button></p>` : ''}
        </form>
        ${editable ? html`<div>
          <form method="post" action="${base}/questions/${q.id}/move" class="inline-form"><input type="hidden" name="direction" value="up"><button class="secondary" ${i === 0 ? raw('disabled') : ''} data-testid="question-up-${n}">Move up</button></form>
          <form method="post" action="${base}/questions/${q.id}/move" class="inline-form"><input type="hidden" name="direction" value="down"><button class="secondary" ${i === questions.length - 1 ? raw('disabled') : ''} data-testid="question-down-${n}">Move down</button></form>
          <form method="post" action="${base}/questions/${q.id}/archive" class="inline-form"><button class="danger" data-testid="question-archive-${n}">Archive</button></form>
        </div>` : ''}
      </div>`;
    });

    const memberRows = members.map((m) => html`<tr data-testid="member-row-${m.email}" data-id="${m.id}">
      <td data-testid="member-name-${m.email}">${m.name}</td>
      <td>${m.email}</td>
      <td><form method="post" action="${base}/members/${m.id}" id="member-form-${m.email}" class="inline-form">
        <input type="hidden" name="reports" value="0"><label class="inline"><input type="checkbox" name="reports" value="1"${m.reports ? raw(' checked') : ''}${dis} data-testid="member-reports-${m.email}"> Reports</label>
        <input type="hidden" name="is_manager" value="0"><label class="inline"><input type="checkbox" name="is_manager" value="1"${m.is_manager ? raw(' checked') : ''}${dis} data-testid="member-manager-${m.email}"> Manager</label>
        <input type="hidden" name="email_summary" value="0"><label class="inline"><input type="checkbox" name="email_summary" value="1"${m.email_summary ? raw(' checked') : ''}${dis} data-testid="member-summary-${m.email}"> Email summary</label>
        ${editable ? html`<button type="submit" class="secondary" data-testid="member-save-${m.email}">Save</button>` : ''}
      </form></td>
      <td>${editable ? html`<form method="post" action="${base}/members/${m.id}/remove" class="inline-form"><button class="danger" data-testid="member-remove-${m.email}">Remove</button></form>` : ''}</td>
    </tr>`);

    const when = (date, time, reportDate) => (date === reportDate ? time : `${fmtDate(date, year)} ${time}`);
    const previewRows = preview.map((r) => {
      let cells;
      if (r.kind === 'next') {
        cells = html`<td data-testid="preview-date-${r.name}">${fmtDate(r.report_date, year)}</td>
          <td data-testid="preview-prompt-${r.name}">${when(r.prompt_local_date, r.prompt_local, r.report_date)}</td>
          <td data-testid="preview-due-${r.name}">${when(r.due_local_date, r.due_local, r.report_date)}</td>
          <td data-testid="preview-prompt-utc-${r.name}">${when(r.prompt_utc_date, r.prompt_utc, r.report_date)} UTC</td>`;
      } else {
        const text = r.kind === 'paused' ? 'Paused' : 'None in the next 60 days';
        cells = html`<td colspan="4" data-testid="preview-date-${r.name}">${text}</td>`;
      }
      return html`<tr data-testid="preview-row-${r.name}">
        <td data-testid="preview-name-${r.name}">${r.name}</td>
        <td data-testid="preview-zone-${r.name}">${r.time_zone}</td>
        ${cells}
        <td data-testid="preview-note-${r.name}">${r.away_until ? `Away until ${fmtDate(r.away_until, year)}` : ''}</td>
      </tr>`;
    });

    layout(ctx, {
      title: `${standup.name} settings`, status,
      body: html`<p><a href="/standups">← Standups</a></p>
      <h1 data-testid="page-heading">${standup.name}</h1>
      <p><a href="${base}/feed" data-testid="settings-feed-link">Open the feed</a></p>
      <p class="note" data-testid="settings-summary">${fmtSchedule(standup)} · ${standup.visibility === 'team' ? 'Team' : 'Members only'} · <span data-testid="settings-status">${standup.status === 'paused' ? 'Paused' : 'Active'}</span></p>
      ${editable ? html`<p><a href="${base}/insights" data-testid="settings-insights-link">Insights and export</a></p>` : ''}
      ${editable ? '' : html`<p class="note" data-testid="settings-read-only">Read only. ${changeRefusal(standup)}</p>`}
      ${errorBox(error)}

      <section class="card" data-testid="pause-section"><h2 style="margin-top:0">${standup.status === 'paused' ? 'Paused' : 'Active'}</h2>
        ${standup.status === 'paused'
          ? html`<p data-testid="settings-paused-note">Paused${standup.paused_at ? ` since ${fmtDate(dateInZone(fromIso(standup.paused_at), ctx.user.time_zone), year)} ${timeInZone(fromIso(standup.paused_at), ctx.user.time_zone)}` : ''}. Nobody gets new check-ins, reminders or summaries. Open check-ins can still be answered and close as usual.</p>
            ${editable ? html`<form method="post" action="${base}/resume" class="inline-form"><button type="submit" data-testid="settings-resume">Resume</button></form>` : ''}`
          : html`<p class="note">Pausing stops new check-ins, reminders and summaries. Check-ins that are already open stay open. Standups can't be deleted; pause one you no longer use.</p>
            ${editable ? html`<form method="post" action="${base}/pause" class="inline-form"><button type="submit" class="danger" data-testid="settings-pause">Pause</button></form>` : ''}`}
      </section>

      <section class="card"><h2>Settings</h2>
        <form method="post" action="${base}/settings" data-testid="settings-form">
          ${settingsFields(standup, !editable)}
          ${editable ? html`<p><button type="submit" data-testid="settings-save">Save settings</button></p>` : ''}
        </form>
      </section>

      <section class="card" data-testid="slack-section"><h2 style="margin-top:0">Slack</h2>
        <p class="note">Posts each new report and the daily summary to one Slack channel. Setup, once: create a Slack app at api.slack.com/apps, turn on Incoming Webhooks, click Add New Webhook to Workspace, pick the channel and authorize, then paste the URL here.</p>
        ${standup.slack_webhook_url
          ? html`<p><span data-testid="slack-webhook-saved">Saved, ending in ${standup.slack_webhook_url.slice(-4)}</span>
            ${editable ? html`<form method="post" action="${base}/slack/remove" class="inline-form"><button type="submit" class="danger" data-testid="slack-webhook-remove">Remove</button></form>` : ''}</p>`
          : html`<p class="muted" data-testid="slack-webhook-none">No Slack webhook saved.</p>`}
        ${editable ? html`<form method="post" action="${base}/slack" data-testid="slack-webhook-form">
          <label for="st-slack">${standup.slack_webhook_url ? 'Replace the webhook URL' : 'Slack incoming webhook URL'}</label>
          <input type="text" id="st-slack" name="slack_webhook_url" value="" autocomplete="off" placeholder="https://hooks.slack.com/services/…" style="width:100%" data-testid="slack-webhook-url">
          <p><button type="submit" data-testid="slack-webhook-save">Save webhook</button></p>
        </form>` : ''}
      </section>

      <section><h2>Questions <span class="badge" data-testid="question-count">${questions.length}</span></h2>
        ${qRows}
        ${editable ? html`<form method="post" action="${base}/questions" class="card" data-testid="new-question-form">
          <h3 style="margin-top:0">Add a question</h3>
          <label for="nq2-text">Question</label><input type="text" id="nq2-text" name="text" maxlength="200" style="width:100%" data-testid="new-question-text">
          <div class="row"><div><label for="nq2-kind">Kind</label><select id="nq2-kind" name="kind" data-testid="new-question-kind">${kindOptions('text')}</select></div>
          <div><label>&nbsp;</label><input type="hidden" name="required" value="0"><label class="inline"><input type="checkbox" name="required" value="1" checked data-testid="new-question-required"> Required</label></div></div>
          <label for="nq2-opts">Options (choice only, one per line)</label><textarea id="nq2-opts" name="options" data-testid="new-question-options"></textarea>
          <p><button type="submit" data-testid="new-question-add">Add question</button></p>
        </form>` : ''}
        ${archived.length ? html`<h3>Archived questions</h3><ul data-testid="archived-questions">${archived.map((q) => html`<li data-testid="archived-question-${q.id}">${q.text} <span class="muted">(${q.kind})</span></li>`)}</ul>` : ''}
      </section>

      <section><h2>Members <span class="badge" data-testid="member-count">${members.length}</span></h2>
        <div class="table-wrap"><table data-testid="members-table"><thead><tr><th>Name</th><th>Email</th><th>Flags</th><th></th></tr></thead>
        <tbody>${memberRows}</tbody></table></div>
        ${editable ? html`<form method="post" action="${base}/members" class="card" data-testid="add-member-form">
          <h3 style="margin-top:0">Add a member</h3>
          ${candidates.length ? html`<label for="am-person">Person</label>
          <select id="am-person" name="person" data-testid="add-member-person">${candidates.map((p) => html`<option value="${p.email}">${p.name} (${p.email})</option>`)}</select>
          <div>
            <input type="hidden" name="reports" value="0"><label class="inline"><input type="checkbox" name="reports" value="1" checked data-testid="add-member-reports"> Reports</label>
            <input type="hidden" name="is_manager" value="0"><label class="inline"><input type="checkbox" name="is_manager" value="1" data-testid="add-member-manager"> Manager</label>
            <input type="hidden" name="email_summary" value="0"><label class="inline"><input type="checkbox" name="email_summary" value="1" data-testid="add-member-summary"> Email summary</label>
          </div>
          <p><button type="submit" data-testid="add-member-submit">Add member</button></p>` : html`<p class="note">Everyone active is already a member.</p>`}
        </form>` : ''}
      </section>

      <section><h2>Schedule preview</h2>
        <p class="note">Next check-in for each member who reports. Prompt and due are in the person's own time.</p>
        <div class="table-wrap"><table data-testid="schedule-preview"><thead><tr><th>Name</th><th>Time zone</th><th>Next report date</th><th>Prompt</th><th>Due</th><th>Prompt (UTC)</th><th></th></tr></thead>
        <tbody>${previewRows}</tbody></table></div>
        ${preview.length === 0 ? html`<p class="note" data-testid="preview-empty">Nobody reports in this standup.</p>` : ''}
      </section>
      ${tzDatalist()}`,
    });
  }

  const withStandup = (fn) => (ctx) => {
    let standup;
    try { standup = requireVisibleStandup(db, ctx.user, ctx.params.id); } catch (err) { return errorPage(ctx, err); }
    return fn(ctx, standup);
  };
  const settingsUrl = (s) => `/standups/${s.id}/settings`;
  const rerenderSettings = (ctx, standup) => (err) => renderSettings(ctx, standup, { error: err.message, status: err.status });

  route('GET', '/standups/:id', withStandup((ctx, s) => (ctx.json ? renderSettings(ctx, s) : ctx.redirect(settingsUrl(s)))));
  route('GET', '/standups/:id/settings', withStandup((ctx, s) => renderSettings(ctx, s)));
  route('GET', '/api/standups', (ctx) => ctx.sendJson(200, { standups: standups.listVisibleStandups(db, ctx.user).map(standupJson) }));
  route('GET', '/api/standups/:id', withStandup((ctx, s) => { ctx.json = true; return renderSettings(ctx, s); }));
  route('POST', '/standups/:id/settings', withStandup((ctx, s) => act(ctx, () => standupJson(standups.updateSettings(db, clock, ctx.user, s, ctx.body)), {
    redirect: settingsUrl(s), flash: 'Settings saved.', rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/slack', withStandup((ctx, s) => act(ctx, () => standups.saveSlackWebhook(db, clock, ctx.user, s, ctx.body), {
    redirect: settingsUrl(s), flash: 'Slack webhook saved.', rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/slack/remove', withStandup((ctx, s) => act(ctx, () => standups.removeSlackWebhook(db, clock, ctx.user, s), {
    redirect: settingsUrl(s), flash: 'Slack webhook removed.', rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/pause', withStandup((ctx, s) => act(ctx, () => standups.pauseStandup(db, clock, ctx.user, s), {
    redirect: settingsUrl(s), flash: `${s.name} is paused.`, rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/resume', withStandup((ctx, s) => act(ctx, () => standups.resumeStandup(db, clock, ctx.user, s), {
    redirect: settingsUrl(s), flash: `${s.name} is active again.`, rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/questions', withStandup((ctx, s) => act(ctx, () => ({ id: standups.addQuestion(db, clock, ctx.user, s, ctx.body) }), {
    redirect: settingsUrl(s), flash: 'Question added.', rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/questions/:qid', withStandup((ctx, s) => act(ctx, () => standups.updateQuestion(db, clock, ctx.user, s, ctx.params.qid, ctx.body), {
    redirect: settingsUrl(s), flash: 'Question saved.', rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/questions/:qid/move', withStandup((ctx, s) => act(ctx, () => standups.moveQuestion(db, clock, ctx.user, s, ctx.params.qid, ctx.body.direction), {
    redirect: settingsUrl(s), flash: 'Question moved.', rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/questions/:qid/archive', withStandup((ctx, s) => act(ctx, () => standups.archiveQuestion(db, clock, ctx.user, s, ctx.params.qid), {
    redirect: settingsUrl(s), flash: 'Question archived.', rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/members', withStandup((ctx, s) => act(ctx, () => ({ id: standups.addMember(db, clock, ctx.user, s, ctx.body) }), {
    redirect: settingsUrl(s), flash: 'Member added.', rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/members/:mid', withStandup((ctx, s) => act(ctx, () => standups.updateMember(db, clock, ctx.user, s, ctx.params.mid, ctx.body), {
    redirect: settingsUrl(s), flash: 'Member saved.', rerender: rerenderSettings(ctx, s),
  })));
  route('POST', '/standups/:id/members/:mid/remove', withStandup((ctx, s) => act(ctx, () => standups.removeMember(db, clock, ctx.user, s, ctx.params.mid), {
    redirect: settingsUrl(s), flash: 'Member removed.', rerender: rerenderSettings(ctx, s),
  })));

  // ---------- Admin -> People (screen 10) ----------
  function personJson(p) { return { id: p.id, name: p.name, email: p.email, time_zone: p.time_zone, is_admin: !!p.is_admin, active: !!p.active, created_at: p.created_at }; }
  function renderPeople(ctx, { error = null, status = 200, values = {} } = {}) {
    if (!ctx.user.is_admin) return adminsOnly(ctx);
    const list = people.listPeople(db);
    if (ctx.json) return ctx.sendJson(status, { people: list.map(personJson) });
    const activeCount = list.filter((p) => p.active).length;
    const rows = list.map((p) => html`<tr data-testid="person-row-${p.email}" data-id="${p.id}">
      <td data-testid="person-name-${p.email}">${p.name}</td>
      <td data-testid="person-email-${p.email}">${p.email}</td>
      <td data-testid="person-time-zone-${p.email}">${p.time_zone}</td>
      <td data-testid="person-admin-${p.email}">${p.is_admin ? 'Admin' : ''}</td>
      <td data-testid="person-active-${p.email}">${p.active ? 'Active' : 'Inactive'}</td>
      <td>
        <details><summary data-testid="person-edit-${p.email}">Edit</summary>
          <form method="post" action="/admin/people/${p.id}" data-testid="person-edit-form-${p.email}">
            <label>Name<input type="text" name="name" value="${p.name}" maxlength="80" data-testid="person-edit-name-${p.email}"></label>
            <label>Email<input type="email" name="email" value="${p.email}" data-testid="person-edit-email-${p.email}"></label>
            <label>Time zone<input type="text" name="time_zone" list="tz-list" value="${p.time_zone}" data-testid="person-edit-time-zone-${p.email}"></label>
            <input type="hidden" name="is_admin" value="0"><label class="inline"><input type="checkbox" name="is_admin" value="1"${p.is_admin ? raw(' checked') : ''} data-testid="person-edit-admin-${p.email}"> Admin</label>
            <p><button type="submit" data-testid="person-save-${p.email}">Save</button></p>
          </form>
        </details>
        ${p.active
          ? html`<form method="post" action="/admin/people/${p.id}/deactivate" class="inline-form"><button class="danger" data-testid="person-deactivate-${p.email}">Deactivate</button></form>`
          : html`<form method="post" action="/admin/people/${p.id}/reactivate" class="inline-form"><button class="secondary" data-testid="person-reactivate-${p.email}">Reactivate</button></form>`}
      </td></tr>`);
    layout(ctx, {
      title: 'People', status,
      body: html`${adminNav('people')}<h1 data-testid="page-heading">People</h1>
      <p data-testid="people-active-count">${activeCount} active ${activeCount === 1 ? 'person' : 'people'}</p>
      ${errorBox(error)}
      <div class="table-wrap"><table data-testid="people-table"><thead><tr><th>Name</th><th>Email</th><th>Time zone</th><th>Admin</th><th>Active</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <form method="post" action="/admin/people" class="card" data-testid="add-person-form">
        <h2 style="margin-top:0">Add a person</h2>
        <div class="row">
          <div><label for="ap-name">Name</label><input type="text" id="ap-name" name="name" maxlength="80" value="${values.name || ''}" data-testid="add-person-name"></div>
          <div><label for="ap-email">Email</label><input type="email" id="ap-email" name="email" value="${values.email || ''}" data-testid="add-person-email"></div>
          <div><label for="ap-tz">Time zone</label><input type="text" id="ap-tz" name="time_zone" list="tz-list" value="${values.time_zone || 'America/New_York'}" data-testid="add-person-time-zone"></div>
        </div>
        <input type="hidden" name="is_admin" value="0"><label class="inline"><input type="checkbox" name="is_admin" value="1" data-testid="add-person-admin"> Admin</label>
        <p><button type="submit" data-testid="add-person-submit">Add person</button></p>
      </form>${tzDatalist()}`,
    });
  }
  const rerenderPeople = (ctx, keepValues) => (err) => (err.message === 'Admins only' ? adminsOnly(ctx)
    : renderPeople(ctx, { error: err.message, status: err.status, values: keepValues ? ctx.body : {} }));
  route('GET', '/admin', (ctx) => ctx.redirect('/admin/people'));
  route('GET', '/admin/people', (ctx) => renderPeople(ctx));
  route('GET', '/api/people', (ctx) => { ctx.json = true; return renderPeople(ctx); });
  route('POST', '/admin/people', (ctx) => act(ctx, () => personJson(people.addPerson(db, clock, ctx.user, ctx.body)), {
    redirect: '/admin/people', flash: 'Person added.', rerender: rerenderPeople(ctx, true),
  }));
  route('POST', '/admin/people/:id', (ctx) => act(ctx, () => personJson(people.updatePerson(db, clock, ctx.user, decodeURIComponent(ctx.params.id), ctx.body)), {
    redirect: '/admin/people', flash: 'Person saved.', rerender: rerenderPeople(ctx, false),
  }));
  route('POST', '/admin/people/:id/deactivate', (ctx) => act(ctx, () => personJson(people.deactivatePerson(db, clock, ctx.user, decodeURIComponent(ctx.params.id))), {
    redirect: '/admin/people', flash: 'Person deactivated.', rerender: rerenderPeople(ctx, false),
  }));
  route('POST', '/admin/people/:id/reactivate', (ctx) => act(ctx, () => personJson(people.reactivatePerson(db, clock, ctx.user, decodeURIComponent(ctx.params.id))), {
    redirect: '/admin/people', flash: 'Person reactivated.', rerender: rerenderPeople(ctx, false),
  }));

  // ---------- Phase 2: Today, check-ins, feed, blockers ----------
  const { renderFeed } = registerPhase2({ app, route, act, errorPage, withStandup, safeBack });

  // ---------- Phase 3: scheduled job, My settings, nudges, outbox ----------
  registerPhase3({ app, route, act, errorPage, withStandup, safeBack, renderFeed });

  // ---------- Phase 4: Insights and export (pause/resume are with settings) ----------
  registerPhase4({ app, route, errorPage, withStandup });

  // ---------- dispatcher ----------
  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const cookies = parseCookies(req.headers.cookie);
    const accept = String(req.headers.accept || '');
    const ctype = String(req.headers['content-type'] || '');
    const setCookies = [];
    const ctx = {
      app, req, res, url, params: {}, body: {}, user: null,
      json: accept.includes('application/json') || ctype.includes('application/json') || url.pathname.startsWith('/api/'),
      flash: null,
      sendHtml(status, body) {
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': setCookies, 'Cache-Control': 'no-store' });
        res.end(body);
      },
      sendJson(status, obj) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': setCookies, 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(obj));
      },
      redirect(location, flash) {
        if (flash) setCookies.push(`flash=${encodeURIComponent(flash)}; Path=/; HttpOnly; SameSite=Lax`);
        res.writeHead(303, { Location: location, 'Set-Cookie': setCookies });
        res.end();
      },
      setSession(email) { setCookies.push(`session=${makeSessionCookie(secret, email)}; Path=/; HttpOnly; SameSite=Lax`); },
      clearSession() { setCookies.push('session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'); },
    };
    try {
      if (cookies.flash) {
        ctx.flash = cookies.flash;
        setCookies.push('flash=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
      }
      const match = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!match) {
        // Unknown paths (including /dev/* in production) are 404.
        return notFound(ctx);
      }
      const m = match.re.exec(url.pathname);
      match.keys.forEach((k, i) => { ctx.params[k] = decodeURIComponent(m[i + 1]); });
      if (req.method === 'POST') ctx.body = await parseBody(req);

      ctx.sessionEmail = readSessionCookie(secret, cookies.session);
      if (ctx.sessionEmail) {
        const p = getPersonByEmail(db, ctx.sessionEmail);
        if (p && p.active) ctx.user = p;
        else if (!match.public) return notAllowedPage(ctx);
      }
      if (!match.public && !ctx.user) {
        if (ctx.json || req.method !== 'GET') return ctx.sendJson(401, { error: 'Sign in first.' });
        return ctx.redirect(`/signin`);
      }
      await match.handler(ctx);
    } catch (err) {
      if (err instanceof AppError) {
        if (!res.headersSent) return errorPage(ctx, err);
        return undefined;
      }
      console.error(err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Something went wrong.');
      }
    }
    return undefined;
  }

  const server = http.createServer((req, res) => { handle(req, res); });
  return { ...app, server, handle };
}

module.exports = { createApp, NOT_ALLOWED };
