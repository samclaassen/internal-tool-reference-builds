'use strict';
// Phase 3 screens and endpoints: My settings (screen 9), Admin → Outbox
// (screen 11), Nudge (R14), the scheduled job at /api/cron/tick (section 13)
// and the development toolbar's "Run scheduled job now".
// Every GET here only reads (R18).

const crypto = require('node:crypto');
const { layout, html, raw, errorBox, adminNav } = require('./html');
const { AppError, requireAdmin } = require('./access');
const checkins = require('./checkins');
const my = require('./mysettings');
const { runJob, describeRun } = require('./job');
const { fmtDate } = require('./format');
const { fromIso, timeInZone, dateInZone, timeZones } = require('./tz');

function registerPhase3({ app, route, act, errorPage, withStandup, safeBack, renderFeed }) {
  const { db, clock } = app;
  const yearFor = (ctx) => Number(dateInZone(clock.now(), ctx.user.time_zone).slice(0, 4));

  // ---------- My settings (screen 9) ----------
  function renderMySettings(ctx, { error = null, status = 200, values = {} } = {}) {
    const data = my.mySettingsData(db, ctx.user, clock.now());
    if (ctx.json) return ctx.sendJson(status, error ? { ...data, error } : data);
    const tzList = html`<datalist id="my-tz-list">${timeZones().map((z) => html`<option value="${z}">`)}</datalist>`;
    const summaries = data.standups.length
      ? html`<form method="post" action="/my-settings/summaries" data-testid="my-summaries-form">
          <ul class="plain">${data.standups.map((s) => html`<li data-testid="my-summary-row-${s.standup_name}">
            <input type="hidden" name="summary_${s.standup_id}" value="0">
            <label class="inline"><input type="checkbox" name="summary_${s.standup_id}" value="1"${s.email_summary ? raw(' checked') : ''} data-testid="my-summary-${s.standup_name}">
            Email me the ${s.standup_name} daily summary</label></li>`)}</ul>
          <button type="submit" data-testid="my-summaries-save">Save email summaries</button></form>`
      : html`<p class="muted" data-testid="my-summaries-empty">You're not in any standup yet.</p>`;
    const periods = data.out_of_office.length
      ? html`<ul class="plain" data-testid="ooo-list">${data.out_of_office.map((p) => html`<li class="card" data-testid="ooo-row-${p.start_date}" data-id="${p.id}">
          <strong data-testid="ooo-range-${p.start_date}">${p.range}</strong>
          ${p.note ? html` · <span data-testid="ooo-note-${p.start_date}">${p.note}</span>` : ''}
          <form method="post" action="/my-settings/out-of-office/${p.id}/delete" class="inline-form">
            <button type="submit" class="danger" data-testid="ooo-delete-${p.start_date}">Delete</button></form></li>`)}</ul>`
      : html`<p class="muted" data-testid="ooo-empty">No out-of-office periods.</p>`;
    layout(ctx, {
      title: 'My settings', status,
      body: html`<h1 data-testid="page-heading">My settings</h1>
      ${errorBox(error)}
      <section class="card"><h2 style="margin-top:0">Time zone</h2>
        <form method="post" action="/my-settings/time-zone" data-testid="my-time-zone-form">
          <label for="my-tz">Your time zone</label>
          <input type="text" id="my-tz" name="time_zone" list="my-tz-list" value="${values.time_zone !== undefined ? values.time_zone : data.time_zone}" data-testid="my-time-zone">
          <button type="submit" data-testid="my-time-zone-save">Save time zone</button>
          <p class="note">Check-ins that already exist keep their times; new ones use this zone.</p>
        </form>${tzList}</section>
      <section class="card"><h2 style="margin-top:0">Email summaries</h2>${summaries}</section>
      <section class="card"><h2 style="margin-top:0">Out of office</h2>
        <p class="note">You get no check-ins on these dates in any standup, and they never count as missed.</p>
        ${periods}
        <form method="post" action="/my-settings/out-of-office" data-testid="ooo-add-form">
          <div class="row">
            <div><label for="ooo-start">First day</label><input type="date" id="ooo-start" name="start_date" value="${values.start_date || ''}" min="${data.today}" data-testid="ooo-start"></div>
            <div><label for="ooo-end">Last day</label><input type="date" id="ooo-end" name="end_date" value="${values.end_date || ''}" min="${data.today}" data-testid="ooo-end"></div>
            <div><label for="ooo-note">Note (optional)</label><input type="text" id="ooo-note" name="note" maxlength="100" value="${values.note || ''}" data-testid="ooo-note"></div>
          </div>
          <p><button type="submit" data-testid="ooo-add">Add out-of-office</button></p>
        </form></section>`,
    });
  }
  const rerenderMy = (ctx, keep) => (err) => renderMySettings(ctx, { error: err.message, status: err.status, values: keep ? ctx.body : {} });
  route('GET', '/my-settings', (ctx) => renderMySettings(ctx));
  route('GET', '/api/my-settings', (ctx) => { ctx.json = true; return renderMySettings(ctx); });
  route('POST', '/my-settings/time-zone', (ctx) => act(ctx, () => my.setTimeZone(db, clock, ctx.user, ctx.body), {
    redirect: '/my-settings', flash: 'Time zone saved.', rerender: rerenderMy(ctx, true),
  }));
  route('POST', '/my-settings/summaries', (ctx) => act(ctx, () => my.setEmailSummaries(db, clock, ctx.user, ctx.body), {
    redirect: '/my-settings', flash: 'Email summaries saved.', rerender: rerenderMy(ctx, false),
  }));
  route('POST', '/my-settings/out-of-office', (ctx) => act(ctx, () => my.addOutOfOffice(db, clock, ctx.user, ctx.body), {
    redirect: '/my-settings', flash: 'Out-of-office saved.', rerender: rerenderMy(ctx, true),
  }));
  route('POST', '/my-settings/out-of-office/:oid/delete', (ctx) => act(ctx, () => my.deleteOutOfOffice(db, clock, ctx.user, my.findPeriodId(db, ctx.user, ctx.params.oid)), {
    redirect: '/my-settings', flash: 'Out-of-office deleted.', rerender: rerenderMy(ctx, false),
  }));

  // ---------- Nudge (R14) ----------
  route('POST', '/standups/:id/nudge', (ctx) => {
    const target = { standup: ctx.params.id, person: ctx.body.person || ctx.body.email || ctx.body.person_id, date: ctx.body.date };
    return act(ctx, () => checkins.nudge(db, clock, ctx.user, target), {
      redirect: (r) => safeBack(ctx.body.back) || `/standups/${r.standup_id}/feed?date=${r.report_date}`,
      flash: 'Nudge sent.',
      rerender: (err) => withStandup((c, s) => renderFeed(c, s, { error: err.message, status: err.status, date: ctx.body.date || null }))(ctx),
    });
  });
  const nudgeCheckIn = (ref) => (ctx) => act(ctx, () => checkins.nudge(db, clock, ctx.user, ref(ctx)), {
    redirect: (r) => safeBack(ctx.body.back) || `/standups/${r.standup_id}/feed?date=${r.report_date}`,
    flash: 'Nudge sent.',
  });
  route('POST', '/checkins/:cid/nudge', nudgeCheckIn((ctx) => ({ checkInId: ctx.params.cid })));
  route('POST', '/standups/:id/checkins/:person/:date/nudge', nudgeCheckIn((ctx) => ({ standup: ctx.params.id, person: ctx.params.person, date: ctx.params.date })));

  // ---------- Admin → Outbox (screen 11) ----------
  function outboxRows() {
    return db.prepare('SELECT * FROM notification ORDER BY created_at DESC, rowid DESC').all();
  }
  function whenText(ctx, iso) {
    if (!iso) return '';
    const ms = fromIso(iso);
    return `${fmtDate(dateInZone(ms, ctx.user.time_zone), yearFor(ctx))} ${timeInZone(ms, ctx.user.time_zone)}`;
  }
  const rowJson = (ctx, n) => ({ ...n, time: whenText(ctx, n.created_at) });
  function renderOutbox(ctx) {
    if (!ctx.user.is_admin) return errorPage(ctx, new AppError(403, 'Admins only'));
    const rows = outboxRows();
    if (ctx.json) return ctx.sendJson(200, { count: rows.length, notifications: rows.map((n) => rowJson(ctx, n)) });
    const body = rows.length ? html`<div class="table-wrap"><table data-testid="outbox-table">
      <thead><tr><th>Time</th><th>Channel</th><th>Recipient</th><th>Kind</th><th>Subject</th><th>Status</th><th>Attempts</th><th>Last error</th></tr></thead>
      <tbody>${rows.map((n, i) => {
        const k = i + 1;
        return html`<tr data-testid="outbox-row-${k}" data-id="${n.id}" data-kind="${n.kind}" data-channel="${n.channel}" data-to="${n.to}" data-status="${n.status}" class="clickable">
        <td data-testid="outbox-time-${k}">${whenText(ctx, n.created_at)}</td>
        <td data-testid="outbox-channel-${k}">${n.channel === 'slack' ? 'Slack' : 'Email'}</td>
        <td data-testid="outbox-to-${k}">${n.to}</td>
        <td data-testid="outbox-kind-${k}">${n.kind}</td>
        <td><details data-testid="outbox-details-${k}"><summary data-testid="outbox-subject-${k}">${n.subject}</summary>
          <pre class="pre outbox-body" data-testid="outbox-body-${k}">${n.body}</pre>
          <a href="/admin/outbox/${n.id}" data-testid="outbox-open-${k}">Open</a></details></td>
        <td data-testid="outbox-status-${k}">${n.status}</td>
        <td data-testid="outbox-attempts-${k}">${n.attempts}</td>
        <td data-testid="outbox-error-${k}">${n.last_error || ''}</td></tr>`;
      })}</tbody></table></div>` : html`<p data-testid="outbox-empty">The outbox is empty.</p>`;
    layout(ctx, {
      title: 'Outbox',
      body: html`${adminNav('outbox')}<h1 data-testid="page-heading">Outbox</h1>
      <p data-testid="outbox-count">${rows.length} ${rows.length === 1 ? 'notification' : 'notifications'}</p>
      <p class="note">Newest first. Click a subject to read the body. Times are in your time zone.</p>${body}`,
    });
  }
  function renderOutboxItem(ctx) {
    if (!ctx.user.is_admin) return errorPage(ctx, new AppError(403, 'Admins only'));
    const n = db.prepare('SELECT * FROM notification WHERE id = ?').get(ctx.params.nid);
    if (!n) return errorPage(ctx, new AppError(404, 'Not found'));
    if (ctx.json) return ctx.sendJson(200, rowJson(ctx, n));
    const field = (label, key, value) => html`<tr><th>${label}</th><td data-testid="outbox-detail-${key}">${value}</td></tr>`;
    layout(ctx, {
      title: n.subject,
      body: html`${adminNav('outbox')}<p><a href="/admin/outbox" data-testid="outbox-back">← Outbox</a></p>
      <h1 data-testid="page-heading">${n.subject}</h1>
      <table class="card">${field('Time', 'time', whenText(ctx, n.created_at))}${field('Channel', 'channel', n.channel === 'slack' ? 'Slack' : 'Email')}
        ${field('Recipient', 'to', n.to)}${field('Kind', 'kind', n.kind)}${field('Status', 'status', n.status)}
        ${field('Attempts', 'attempts', n.attempts)}${field('Last error', 'error', n.last_error || '')}${field('Sent', 'sent', whenText(ctx, n.sent_at))}</table>
      <pre class="pre card" data-testid="outbox-detail-body">${n.body}</pre>`,
    });
  }
  route('GET', '/admin/outbox', renderOutbox);
  route('GET', '/admin/outbox/:nid', renderOutboxItem);
  route('GET', '/api/outbox', (ctx) => { ctx.json = true; return renderOutbox(ctx); });
  route('GET', '/api/outbox/:nid', (ctx) => { ctx.json = true; return renderOutboxItem(ctx); });

  // ---------- Scheduled job (section 13) ----------
  function authorized(req) {
    const secret = app.cronSecret();
    const header = String(req.headers.authorization || '');
    if (!secret) return false;
    const expected = Buffer.from(`Bearer ${secret}`);
    const got = Buffer.from(header);
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  }
  async function tick(ctx) {
    if (!authorized(ctx.req)) return ctx.sendJson(401, { error: 'Unauthorized' });
    const result = await runJob(app);
    return ctx.sendJson(200, { ok: true, ...result });
  }
  route('GET', '/api/cron/tick', tick, { public: true });
  route('POST', '/api/cron/tick', tick, { public: true });

  // Development toolbar: "Run scheduled job now" with the development clock.
  if (!app.production) {
    route('POST', '/dev/run-job', async (ctx) => {
      const result = await runJob(app);
      if (ctx.json) return ctx.sendJson(200, { ok: true, ...result });
      return ctx.redirect(safeBack(ctx.body.back) || '/', describeRun(result));
    }, { public: true });
  }

  return { requireAdmin };
}

module.exports = { registerPhase3 };
