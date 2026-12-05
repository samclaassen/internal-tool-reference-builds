'use strict';
// My week (section 9, screen 1) and Admin: Outbox (section 9, screen 5).
const { html, raw, layout } = require('./html');
const A = require('./admin');
const T = require('./timesheet');
const { getNotification, listNotifications } = require('./outbox');
const { WEEKDAYS, addDays, mondayOf, fmtDateShort, dateInZone, fmtInstant } = require('./time');
const { fmtHours, fmtHM, fmtMoney } = require('./format');
const AP = require('./approval');
const P = require('./projects');
const { decisionForms } = require('./approvalview');

const QUARTER_HOURS = Array.from({ length: 96 }, (_, i) => fmtHM((i + 1) * 15));

function val(values, key, fallback) {
  if (values && values[key] !== undefined) return A.one(values[key]);
  return fallback == null ? '' : fallback;
}
const sel = (a, b) => raw(String(a) === String(b ?? '') ? ' selected' : '');

function weekPath(person, viewer, monday) {
  return person.id === viewer.id ? `/week/${monday}` : `/people/${person.id}/week/${monday}`;
}

/** Status banner: "Draft", "Submitted to Maya Chen", "Approved by Maya Chen on Oct 13". */
function statusBanner(ctx, week, { self, blocker }) {
  const tz = ctx.settings.time_zone;
  const db = ctx.db;
  if (!week || week.status === 'draft') {
    return html`<div class="banner draft" role="status" data-testid="week-status"><strong>Draft</strong>
      <span>${self ? (blocker ? `Not submitted yet. ${blocker}` : 'Not submitted yet. Submit it when your hours are complete.') : 'Not submitted yet.'}</span></div>`;
  }
  if (week.status === 'submitted') {
    const approver = A.getPerson(db, week.approver_id);
    const when = week.submitted_at ? fmtInstant(Date.parse(week.submitted_at), tz) : '';
    return html`<div class="banner submitted" role="status" data-testid="week-status"><strong>Submitted to ${approver ? approver.name : 'an approver'}</strong>
      <span>on ${when}.${self ? ' Entries are locked while it waits for approval. Withdraw it to make changes.' : ''}</span></div>`;
  }
  const by = A.getPerson(db, week.approved_by);
  const on = week.approved_at ? fmtDateShort(dateInZone(Date.parse(week.approved_at), tz)) : '';
  return html`<div class="banner approved" role="status" data-testid="week-status"><strong>Approved by ${by ? by.name : 'an approver'} on ${on}</strong>
    <span>Approved weeks are locked.${self ? ' An admin can withdraw the approval if something needs fixing.' : ''}</span></div>`;
}

function hoursField(name, value, id) {
  return html`<span class="hours-field">
    <button type="button" class="step" data-step="-15" aria-label="15 minutes less">−</button>
    <input type="text" name="${name}" id="${id}" value="${value}" inputmode="decimal" list="quarter-hours" placeholder="1:45" autocomplete="off" required size="5" aria-describedby="hours-hint">
    <button type="button" class="step" data-step="15" aria-label="15 minutes more">+</button>
  </span>`;
}

function projectOptions(projects, selectedId, extra) {
  const list = [...projects];
  if (extra && !list.some((p) => p.id === extra.id)) list.push(extra);
  return list.map((p) => html`<option value="${p.id}"${sel(p.id, selectedId)}>${A.projectLabel(p)}${p.archived || p.client_archived ? ' (archived)' : ''}</option>`);
}

function weekPage(ctx, { person, monday, mode, day, error, values, form }) {
  const db = ctx.db;
  const viewer = ctx.user;
  const self = mode === 'self';
  const t = T.today(db, ctx.clock);
  const week = T.getWeek(db, person.id, monday);
  let entries = week ? T.weekEntries(db, week.id) : [];
  if (mode === 'owner') entries = entries.filter((e) => e.owner_id === viewer.id);
  const dates = T.weekDates(monday);
  const editable = self && (!week || week.status === 'draft');
  const blocker = self ? T.submitBlocker(db, ctx.clock, monday) : null;
  const base = weekPath(person, viewer, monday);
  const selected = dates.includes(day) ? day : (dates.includes(t) ? t : dates[0]);

  // Grid: one row per project with time; day totals; week total.
  const rows = new Map();
  const dayTotals = Array(7).fill(0);
  let total = 0;
  for (const e of entries) {
    const i = dates.indexOf(e.date);
    if (!rows.has(e.project_id)) rows.set(e.project_id, { label: A.projectLabel(e), archived: e.project_archived || e.client_archived, days: Array(7).fill(0), total: 0 });
    const r = rows.get(e.project_id);
    r.days[i] += e.minutes; r.total += e.minutes;
    dayTotals[i] += e.minutes; total += e.minutes;
  }
  const dayEntries = entries.filter((e) => e.date === selected);
  const selIdx = dates.indexOf(selected);
  const projects = self ? T.loggableProjects(db, person.id) : [];
  const loggableDates = dates.filter((d) => d <= t);
  const addValues = form === 'add' ? values : undefined;
  const addDate = val(addValues, 'date', loggableDates.includes(selected) ? selected : loggableDates[loggableDates.length - 1]);
  const team = self ? T.visiblePeople(db, viewer) : [];
  const title = self ? 'My week' : `${person.name}'s week`;
  const thisMonday = mondayOf(t);

  const body = html`
  ${!self ? html`<p><a href="/week/${monday}">← My week</a></p>` : ''}
  <div class="week-head">
    <h1>${title} <span class="range">${T.fmtWeekRange(monday)}</span></h1>
    <nav class="week-nav" aria-label="Weeks">
      <a class="button secondary" href="${weekPath(person, viewer, addDays(monday, -7))}" rel="prev" aria-label="Previous week">← Previous week</a>
      ${monday !== thisMonday ? html`<a class="button secondary" href="${weekPath(person, viewer, thisMonday)}">This week</a>` : ''}
      <a class="button secondary" href="${weekPath(person, viewer, addDays(monday, 7))}" rel="next" aria-label="Next week">Next week →</a>
    </nav>
  </div>
  ${mode === 'owner' ? html`<p class="muted">You see only the entries on projects you own.</p>` : ''}
  ${statusBanner(ctx, week, { self, blocker })}
  ${self ? returnNote(ctx, week) : ''}
  ${viewer.is_admin && week ? html`<p class="history-link"><a href="/activity?week_id=${week.id}">History of this timesheet in the Activity log</a></p>` : ''}
  ${week && week.empty_note && !entries.length ? html`<p>Note for a week with no hours: <em>${week.empty_note}</em></p>` : ''}

  <div class="week-summary"><span>Week total</span> <strong data-testid="week-total">${fmtHours(total)}</strong></div>

  <div class="table-wrap week-grid">
  <table aria-label="Hours by project and day">
    <thead><tr><th scope="col">Project</th>
      ${dates.map((d, i) => html`<th scope="col" class="num${d === selected ? ' sel' : ''}${d === t ? ' today' : ''}"><a href="${base}?day=${d}#day">${WEEKDAYS[i].slice(0, 3)} ${Number(d.slice(8))}</a></th>`)}
      <th scope="col" class="num">Total</th></tr></thead>
    <tbody>
      ${rows.size ? [...rows.values()].map((r) => html`<tr><th scope="row">${r.label}${r.archived ? html` <span class="badge off">Archived</span>` : ''}</th>
        ${r.days.map((m, i) => html`<td class="num"><a href="${base}?day=${dates[i]}#day">${m ? fmtHours(m) : ''}</a></td>`)}
        <td class="num"><strong>${fmtHours(r.total)}</strong></td></tr>`)
        : html`<tr><td colspan="9" class="muted">No hours this week yet.</td></tr>`}
    </tbody>
    <tfoot><tr><th scope="row">Day total</th>${dayTotals.map((m) => html`<td class="num">${m ? fmtHours(m) : html`<span class="muted">0.00 h</span>`}</td>`)}
      <td class="num"><strong>${fmtHours(total)}</strong></td></tr></tfoot>
  </table>
  </div>

  <nav class="day-tabs" aria-label="Days">
    ${dates.map((d, i) => html`<a href="${base}?day=${d}#day"${raw(d === selected ? ' aria-current="date"' : '')}><span>${WEEKDAYS[i].slice(0, 3)} ${Number(d.slice(8))}</span><small>${fmtHours(dayTotals[i])}</small></a>`)}
  </nav>

  <section class="card day" id="day" aria-label="${WEEKDAYS[selIdx]}, ${fmtDateShort(selected)}">
    <h2>${WEEKDAYS[selIdx]}, ${fmtDateShort(selected)} <span class="muted">· ${fmtHours(dayTotals[selIdx])}</span></h2>
    ${editable ? addForm(ctx, { monday, projects, loggableDates, addDate, values: addValues }) : ''}
    ${dayEntries.length ? html`<ul class="entries">${dayEntries.map((e) => entryItem(ctx, e, { editable, projects, values: form === e.id ? values : undefined }))}</ul>`
      : html`<p class="muted">No time on this day.</p>`}
  </section>

  ${self ? submitSection(ctx, { week, monday, entries, blocker, values: form === 'submit' ? values : undefined }) : ''}
  ${!self ? reviewSection(ctx, { week, person, mode, values: form === 'decide' ? values : undefined }) : ''}
  ${week && week.status === 'approved' && viewer.is_admin ? withdrawApprovalForm(ctx, { week, person, values: form === 'decide' ? values : undefined }) : ''}

  ${team.length ? html`<h2>${viewer.is_admin ? 'Everyone' : 'Your team'}</h2>
    <p class="team">${team.map((p, i) => html`${i ? ' · ' : ''}<a href="/people/${p.id}/week/${monday}">${p.name}</a>${p.active ? '' : ' (inactive)'}`)}</p>` : ''}
  ${editable ? html`<datalist id="quarter-hours">${QUARTER_HOURS.map((h) => html`<option value="${h}">`)}</datalist>${STEP_JS}` : ''}`;
  return layout(ctx, { title, body, error });
}

function addForm(ctx, { monday, projects, loggableDates, addDate, values }) {
  if (!loggableDates.length) return html`<p class="muted">You can't log time for future dates.</p>`;
  if (!projects.length) return html`<p class="muted">You aren't assigned to any active projects yet. Ask an admin to assign you.</p>`;
  return html`<form method="post" action="/entries" class="add-time" aria-label="Add time">
    <h3>+ add time</h3>
    <div class="grid">
      <label>Day<select name="date">${loggableDates.map((d) => html`<option value="${d}"${sel(d, addDate)}>${T.fmtDay(d)}</option>`)}</select></label>
      <label>Project<select name="project_id" required>${projects.length > 1 ? html`<option value="">Choose a project</option>` : ''}
        ${projectOptions(projects, val(values, 'project_id', ''))}</select></label>
      <label for="add-hours">Hours <span class="hint" id="hours-hint">(h:mm in 0:15 steps)</span>${hoursField('hours', val(values, 'hours', ''), 'add-hours')}</label>
      <label>Note <span class="hint">(optional)</span><input type="text" name="note" maxlength="300" value="${val(values, 'note', '')}"></label>
    </div>
    <div class="actions"><button type="submit">Add time</button></div>
  </form>`;
}

function entryItem(ctx, e, { editable, projects, values }) {
  if (!editable) {
    return html`<li class="entry"><div><strong>${fmtHours(e.minutes)}</strong> · ${A.projectLabel(e)}</div>
      ${e.note ? html`<div class="note">${e.note}</div>` : ''}</li>`;
  }
  const current = { id: e.project_id, name: e.project_name, client_name: e.client_name, archived: e.project_archived, client_archived: e.client_archived };
  return html`<li class="entry">
    <form method="post" action="/entries/${e.id}" class="grid" aria-label="Edit entry">
      <label>Project<select name="project_id">${projectOptions(projects, val(values, 'project_id', e.project_id), current)}</select></label>
      <label for="h-${e.id}">Hours${hoursField('hours', val(values, 'hours', fmtHM(e.minutes)), `h-${e.id}`)}</label>
      <label>Note<input type="text" name="note" maxlength="300" value="${val(values, 'note', e.note || '')}"></label>
      <div class="actions"><button type="submit" class="secondary">Save</button></div>
    </form>
    <form method="post" action="/entries/${e.id}/delete" class="delete"><button type="submit" class="link danger-link">Delete ${fmtHours(e.minutes)} on ${e.project_name}</button></form>
  </li>`;
}

function submitSection(ctx, { week, monday, entries, blocker, values }) {
  const status = week ? week.status : 'draft';
  if (status === 'submitted') {
    return html`<form method="post" action="/week/${monday}/withdraw" class="card submit-box">
      <p>Need to change something? Withdrawing returns the week to Draft and lets your approver know.</p>
      <button type="submit" class="secondary">Withdraw</button></form>`;
  }
  if (status === 'approved') return '';
  return html`<form method="post" action="/week/${monday}/submit" class="card submit-box">
    ${entries.length ? '' : html`<label>Note for a week with no hours <span class="hint">(5 to 200 characters, e.g. "On leave"; required to submit without hours)</span>
      <input type="text" name="empty_note" maxlength="200" value="${val(values, 'empty_note', week && week.empty_note ? week.empty_note : '')}"></label>`}
    ${blocker ? html`<p class="muted">${blocker}</p>` : ''}
    <div class="actions"><button type="submit">Submit week</button>
      <span class="muted">Sends it to ${approverPreview(ctx)} for approval and locks the entries.</span></div>
  </form>`;
}

/** Why a draft week came back: the reject comment or the reason an approval was withdrawn. */
function returnNote(ctx, week) {
  const r = AP.lastReturn(ctx.db, week);
  if (!r) return '';
  const who = r.by ? r.by.name : 'Someone';
  return html`<div class="msg returned" role="note" data-testid="return-note"><strong>${r.type === 'rejected'
    ? `${who} asked for changes:` : `${who} withdrew the approval:`}</strong> ${r.text}</div>`;
}

/**
 * Read-only review of someone else's week: every entry with its rate and billable value (R9),
 * then Approve / Reject for the week's approver.
 */
function reviewSection(ctx, { week, person, mode, values }) {
  const db = ctx.db;
  const viewer = ctx.user;
  let rows = week ? P.valuedEntries(db, { weekId: week.id }) : [];
  if (mode === 'owner') rows = rows.filter((e) => db.prepare('SELECT owner_id FROM project WHERE id = ?').get(e.project_id).owner_id === viewer.id);
  const totals = P.totalsByStatus(rows).all;
  const approved = week && week.status === 'approved';
  const table = rows.length ? html`<div class="table-wrap"><table class="stack review" aria-label="Entries">
    <thead><tr><th>Date</th><th>Project</th><th class="num">Hours</th><th>Note</th><th class="num">Rate</th><th class="num">Billable value</th></tr></thead>
    <tbody>${rows.map((e) => html`<tr data-entry="${e.id}">
      <td data-label="Date">${T.fmtDay(e.date)}</td>
      <td data-label="Project">${A.projectLabel(e)}</td>
      <td data-label="Hours" class="num">${fmtHours(e.minutes)}</td>
      <td data-label="Note">${e.note || ''}</td>
      <td data-label="Rate" class="num" data-testid="rate">${e.effective_rate == null ? html`<span class="muted">non-billable</span>` : `${fmtMoney(e.effective_rate)}/h`}</td>
      <td data-label="Billable value" class="num" data-testid="value">${e.value_cents == null ? '—' : fmtMoney(e.value_cents)}</td>
    </tr>`)}</tbody>
    <tfoot><tr><th scope="row" colspan="2">Total</th><td class="num"><strong>${fmtHours(totals.minutes)}</strong></td><td>Billable ${fmtHours(totals.billable_minutes)}</td><td></td>
      <td class="num"><strong data-testid="week-value">${fmtMoney(totals.value_cents)}</strong></td></tr></tfoot>
  </table></div>
  <p class="muted">${approved ? 'Rates were fixed on the entries when the week was approved.' : "Rates are the projects' current rates; they are fixed on the entries when the week is approved."}</p>`
    : '';
  let decide = '';
  if (week && week.status === 'submitted') {
    if (week.approver_id === viewer.id && week.person_id !== viewer.id) {
      decide = html`<section class="card decide-box" aria-label="Approve or reject"><h2>Approve or reject</h2>
        <p>${person.name} submitted this week to you. Approving locks it and fixes each entry's rate. Rejecting returns it to Draft and emails ${person.name} your comment.</p>
        ${decisionForms({ ...week, person_name: person.name }, { values })}</section>`;
    } else {
      const approver = A.getPerson(db, week.approver_id);
      decide = html`<p class="muted" data-testid="waiting-for">Waiting for ${approver ? approver.name : 'the approver'} to approve or reject it.</p>`;
    }
  }
  return html`<h2>Entries</h2>${table || html`<p class="muted">No entries${week && week.empty_note ? '' : ' this week'}.</p>`}${decide}`;
}

/** Admin: withdraw an approval with a reason (section 7). */
function withdrawApprovalForm(ctx, { week, person, values }) {
  return html`<form method="post" action="/weeks/${week.id}/withdraw-approval" class="card withdraw-approval" aria-label="Withdraw approval">
    <h2>Withdraw approval</h2>
    <p>Returns ${person.id === ctx.user.id ? 'your' : `${person.name}'s`} week to Draft so it can be edited, clears the rates fixed at approval, and emails ${person.id === ctx.user.id ? 'you' : person.name} and the approver.</p>
    <input type="hidden" name="version" value="${week.version}">
    <label>Reason <span class="hint">(5 to 300 characters; required)</span>
      <input type="text" name="reason" maxlength="300" value="${val(values, 'reason', '')}" placeholder="What needs fixing?"></label>
    <div class="actions"><button type="submit" class="danger">Withdraw approval</button></div>
  </form>`;
}

function approverPreview(ctx) {
  try { return T.resolveApprover(ctx.db, ctx.user).name; } catch { return 'your approver'; }
}

const STEP_JS = raw(`<script>
document.querySelectorAll('.hours-field .step').forEach(function(b){b.addEventListener('click',function(){
var i=b.parentNode.querySelector('input'),s=String(i.value).trim(),m=0,x;
if((x=/^(\\d+):(\\d{1,2})$/.exec(s)))m=+x[1]*60+ +x[2];else if(s&&!isNaN(+s))m=Math.round(+s*60);
m=Math.round(m/15)*15+Number(b.dataset.step);m=Math.max(15,Math.min(1440,m));
i.value=Math.floor(m/60)+':'+String(m%60).padStart(2,'0');});});
</script>`);

// ---------- Admin: Outbox ----------

const STATUSES = ['pending', 'sent', 'logged', 'failed'];

function outboxPage(ctx, { status } = {}) {
  const tz = ctx.settings.time_zone;
  const filter = STATUSES.includes(status) ? status : '';
  const rows = listNotifications(ctx.db, { status: filter || undefined });
  const body = html`<h1>Admin: Outbox</h1>
  <p class="muted">Every email is written here first, then sent. ${ctx.mailerConfigured ? 'An email provider is configured.' : 'No email provider is configured, so emails are logged here (status "logged") instead of being sent.'}</p>
  <form method="get" action="/admin/outbox" class="filters"><label>Status
    <select name="status" onchange="this.form.submit()"><option value="">All</option>${STATUSES.map((s) => html`<option${sel(s, filter)}>${s}</option>`)}</select></label>
    <noscript><button type="submit" class="secondary">Filter</button></noscript></form>
  ${rows.length ? html`<table class="stack" aria-label="Outbox"><thead><tr><th>Created</th><th>To</th><th>Subject</th><th>Kind</th><th>Status</th></tr></thead><tbody>
    ${rows.map((n) => html`<tr>
      <td data-label="Created">${fmtInstant(Date.parse(n.created_at), tz)}</td>
      <td data-label="To">${n.to_email}</td>
      <td data-label="Subject"><a href="/admin/outbox/${n.id}">${n.subject}</a></td>
      <td data-label="Kind">${n.kind}</td>
      <td data-label="Status"><span class="badge status-${n.status}">${n.status}</span>${n.error ? html` <span class="muted">${n.error}</span>` : ''}</td>
    </tr>`)}
  </tbody></table>` : html`<p class="muted">No emails${filter ? ` with status ${filter}` : ''}.</p>`}`;
  return layout(ctx, { title: 'Admin: Outbox', body });
}

function outboxItemPage(ctx, n) {
  const tz = ctx.settings.time_zone;
  const body = html`<p><a href="/admin/outbox">← Admin: Outbox</a></p>
  <h1>${n.subject}</h1>
  <div class="card">
    <dl class="meta">
      <dt>To</dt><dd>${n.to_email}</dd>
      <dt>Kind</dt><dd>${n.kind}</dd>
      <dt>Status</dt><dd><span class="badge status-${n.status}">${n.status}</span>${n.error ? html` ${n.error}` : ''}</dd>
      <dt>Created</dt><dd>${fmtInstant(Date.parse(n.created_at), tz)}</dd>
      ${n.sent_at ? html`<dt>Sent</dt><dd>${fmtInstant(Date.parse(n.sent_at), tz)}</dd>` : ''}
    </dl>
    <pre class="email-body">${n.body}</pre>
  </div>`;
  return layout(ctx, { title: n.subject, body });
}

module.exports = { weekPage, outboxPage, outboxItemPage, getNotification };
