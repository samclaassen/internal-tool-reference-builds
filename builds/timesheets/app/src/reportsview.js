'use strict';
// Reports (section 9, screen 4), the invoicing exports (section 12) and the Activity log (section 9, screen 5).
const { html, raw, layout } = require('./html');
const A = require('./admin');
const R = require('./reports');
const L = require('./activity');
const T = require('./timesheet');
const { fmtDateShort, fmtInstant, addDays } = require('./time');
const { fmtHours, fmtHM, fmtMoney } = require('./format');

const sel = (a, b) => raw(String(a) === String(b ?? '') ? ' selected' : '');
function v(values, key, fallback) {
  if (values && values[key] !== undefined) return A.one(values[key]);
  return fallback == null ? '' : fallback;
}
const qs = (params) => new URLSearchParams(Object.entries(params).filter(([, x]) => x != null && x !== '')).toString();

/** Hours as "96.00 h" with "96:00" beneath (R1: reports also show h:mm). */
function hrs(minutes) {
  return html`${fmtHours(minutes)}<div class="muted hm">${fmtHM(minutes)}</div>`;
}
function val(b) {
  return b.billable_minutes ? fmtMoney(b.value_cents) : html`<span class="muted">—</span>`;
}

function reportTable(report) {
  const label = R.GROUPS[report.group];
  if (!report.rows.length) {
    return html`<div class="card"><p class="muted" data-testid="no-hours">No submitted or approved hours in this range.</p></div>`;
  }
  const line = (g, attrs) => html`<tr${raw(attrs)}>
      <td data-label="${label}">${g.label}</td>
      <td data-label="Hours" class="num" data-testid="hours">${hrs(g.all.minutes)}</td>
      <td data-label="Billable hours" class="num" data-testid="billable-hours">${fmtHours(g.all.billable_minutes)}</td>
      <td data-label="Billable value" class="num" data-testid="value"><strong>${val(g.all)}</strong></td>
      <td data-label="Approved" class="num" data-testid="approved">${fmtHours(g.approved.minutes)}<div class="muted">${val(g.approved)}</div></td>
      <td data-label="Submitted" class="num" data-testid="submitted">${fmtHours(g.submitted.minutes)}<div class="muted">${val(g.submitted)}</div></td>
    </tr>`;
  return html`<div class="table-wrap"><table class="stack report" aria-label="Report by ${label.toLowerCase()}">
    <thead><tr><th>${label}</th><th class="num">Hours</th><th class="num">Billable hours</th><th class="num">Billable value</th>
      <th class="num">Approved <span class="muted">(hours, value)</span></th><th class="num">Submitted <span class="muted">(hours, value)</span></th></tr></thead>
    <tbody>${report.rows.map((g) => line(g, ` data-group="${g.key === '' ? 'internal' : g.key}"`))}</tbody>
    <tfoot>${line({ ...report.total, label: 'Total' }, ' data-group="total"')}</tfoot>
  </table></div>`;
}

function exportsSection(ctx, { range, values, preview }) {
  const clients = A.listClients(ctx.db);
  const clientId = v(values, 'client_id', 'all');
  return html`<fieldset class="card exports" id="exports">
    <legend><h2>Exports for invoicing</h2></legend>
    <p class="muted">Uses the dates above. The approved-hours export contains only entries on approved timesheets, with the rate fixed at approval, so an invoice never contains unchecked hours. The second export lists submitted timesheets that are not approved yet, so you can chase them.</p>
    <div class="grid">
      <label>Client
        <select name="client_id">
          <option value="all"${sel('all', clientId)}>All clients</option>
          ${clients.map((c) => html`<option value="${c.id}"${sel(c.id, clientId)}>${c.name}${c.archived ? ' (archived)' : ''}</option>`)}
          <option value="internal"${sel('internal', clientId)}>Internal (no client)</option>
        </select></label>
    </div>
    <div class="actions">
      <button type="submit" formaction="/exports/approved.csv">Download approved hours (CSV)</button>
      <button type="submit" formaction="/exports/submitted.csv" class="secondary">Download submitted, not yet approved (CSV)</button>
      <button type="submit" formaction="/reports#exports" class="secondary">Preview</button>
    </div>
    ${preview ? html`<div class="preview" data-testid="export-preview">
      <p><strong>${preview.client.name}, ${fmtDateShort(range.from)} to ${fmtDateShort(range.to)}:</strong>
        <span data-testid="approved-count">${preview.approved.length} approved ${preview.approved.length === 1 ? 'entry' : 'entries'}</span>,
        ${fmtHours(preview.approved.reduce((a, r) => a + r.minutes, 0))},
        ${fmtMoney(preview.approved.reduce((a, r) => a + (r.value_cents || 0), 0))}.</p>
      <h3>Submitted, not yet approved (${preview.submitted.length})</h3>
      ${preview.submitted.length ? html`<table class="stack" aria-label="Submitted, not yet approved"><thead><tr><th>Person</th><th>Week</th><th>Approver</th><th>Submitted</th><th class="num">Hours</th><th class="num">Value at current rates</th></tr></thead>
        <tbody>${preview.submitted.map((w) => html`<tr data-week="${w.id}">
          <td data-label="Person">${w.person_name}</td>
          <td data-label="Week"><a href="/people/${w.person_id}/week/${w.week_start}">Week of ${fmtDateShort(w.week_start)}</a></td>
          <td data-label="Approver">${w.approver_name || ''}</td>
          <td data-label="Submitted">${w.submitted_at ? fmtInstant(Date.parse(w.submitted_at), ctx.settings.time_zone) : ''}</td>
          <td data-label="Hours" class="num">${fmtHours(w.totals.minutes)}</td>
          <td data-label="Value at current rates" class="num">${w.totals.billable_minutes ? fmtMoney(w.totals.value_cents) : '—'}</td>
        </tr>`)}</tbody></table>` : html`<p class="muted">Nothing is waiting for approval in this range.</p>`}
    </div>` : ''}
  </fieldset>`;
}

/** Reports page. `report` is null when the input was invalid (then `error` is set). */
function reportsPage(ctx, { report, range, group, error, values, preview }) {
  const today = T.today(ctx.db, ctx.clock);
  const presets = R.presets(today);
  const from = v(values, 'from', range ? range.from : presets[0].from);
  const to = v(values, 'to', range ? range.to : presets[0].to);
  const g = v(values, 'group', group || 'client');
  const csvHref = report ? `/reports/export.csv?${qs({ from: report.from, to: report.to, group: report.group })}` : null;
  const body = html`<h1>Reports</h1>
  <p class="muted">${R.scopeText(ctx.user)} Counts hours on submitted and approved timesheets by the date of each entry; drafts are not counted. Billable value uses the rate fixed at approval for approved weeks and the current rate for submitted weeks.</p>
  <form method="get" action="/reports" class="report-form">
    <div class="card">
      <div class="grid">
        <label>From<input type="date" name="from" value="${from}" required></label>
        <label>To<input type="date" name="to" value="${to}" required></label>
        <label>Group by<select name="group">${Object.entries(R.GROUPS).map(([k, label]) => html`<option value="${k}"${sel(k, g)}>${label}</option>`)}</select></label>
        <div><button type="submit">Show report</button></div>
      </div>
      <p class="presets">Quick ranges: ${presets.map((p, i) => html`${i ? ' · ' : ''}<a href="/reports?${qs({ from: p.from, to: p.to, group: g })}">${p.label}</a>`)}</p>
    </div>
    ${report ? html`<div class="report-head">
      <h2>By ${R.GROUPS[report.group].toLowerCase()}, ${fmtDateShort(report.from)} to ${fmtDateShort(report.to)}, ${report.to.slice(0, 4)}</h2>
      <a class="button secondary" href="${csvHref}" download>Export CSV</a>
    </div>
    ${reportTable(report)}
    ${report.draft_minutes ? html`<p class="muted" data-testid="drafts">Not counted: ${fmtHours(report.draft_minutes)} in drafts in this range.</p>` : ''}` : ''}
    ${ctx.user.is_admin ? exportsSection(ctx, { range: report ? { from: report.from, to: report.to } : { from, to }, values, preview }) : ''}
  </form>`;
  return layout(ctx, { title: 'Reports', body, error });
}

// ---------- Activity log ----------

function activityPage(ctx, { filters, result, error, values }) {
  const db = ctx.db;
  const tz = ctx.settings.time_zone;
  const people = A.listPeople(db);
  const projects = A.listProjects(db);
  const f = filters || {};
  const week = f.week_id ? db.prepare('SELECT w.*, p.name AS person_name FROM week w JOIN person p ON p.id = w.person_id WHERE w.id = ?').get(f.week_id) : null;
  const cache = new Map();
  const base = { type: f.type, person_id: f.person_id, project_id: f.project_id, week_id: f.week_id, from: f.from, to: f.to };
  const pageLink = (n) => { const q = qs({ ...base, page: n > 1 ? n : '' }); return q ? `/activity?${q}` : '/activity'; };
  const start = result ? (f.page - 1) * L.PAGE_SIZE : 0;
  const body = html`<h1>Activity log</h1>
  <p class="muted">Every action, newest first. Events are written by the action that caused them and are never edited or deleted.</p>
  <form method="get" action="/activity" class="card filters-card">
    <div class="grid">
      <label>Event<select name="type"><option value="">All events</option>
        ${Object.entries(L.TYPE_LABELS).map(([k, label]) => html`<option value="${k}"${sel(k, v(values, 'type', f.type))}>${label}</option>`)}</select></label>
      <label>Person <span class="hint">(did it, or whose timesheet)</span><select name="person_id"><option value="">Everyone</option>
        ${people.map((p) => html`<option value="${p.id}"${sel(p.id, v(values, 'person_id', f.person_id))}>${p.name}</option>`)}</select></label>
      <label>Project<select name="project_id"><option value="">All projects</option>
        ${projects.map((p) => html`<option value="${p.id}"${sel(p.id, v(values, 'project_id', f.project_id))}>${A.projectLabel(p)}</option>`)}</select></label>
      <label>From<input type="date" name="from" value="${v(values, 'from', f.from)}"></label>
      <label>To<input type="date" name="to" value="${v(values, 'to', f.to)}"></label>
    </div>
    ${f.week_id || (values && values.week_id) ? html`<input type="hidden" name="week_id" value="${v(values, 'week_id', f.week_id)}">` : ''}
    ${week ? html`<p>Showing one timesheet: <strong>${week.person_name}, week of ${fmtDateShort(week.week_start)}</strong>
      (<a href="/people/${week.person_id}/week/${week.week_start}">open it</a> · <a href="/activity?${qs({ ...base, week_id: '' })}">show all timesheets</a>)</p>` : ''}
    <div class="actions"><button type="submit">Filter</button> <a href="/activity">Clear filters</a></div>
  </form>
  ${result ? html`<p class="muted" data-testid="event-count">${result.total ? `Showing ${start + 1} to ${start + result.rows.length} of ${result.total} events.` : 'No events match these filters.'}</p>
  ${result.rows.length ? html`<table class="stack activity" aria-label="Activity log">
    <thead><tr><th>When</th><th>Who</th><th>Event</th><th>Timesheet</th><th>What happened</th></tr></thead>
    <tbody>${result.rows.map((ev) => html`<tr data-event="${ev.id}" data-type="${ev.type}">
      <td data-label="When">${fmtInstant(Date.parse(ev.created_at), tz)}</td>
      <td data-label="Who">${ev.actor_name || html`<span class="muted">System</span>`}</td>
      <td data-label="Event"><span class="badge">${L.TYPE_LABELS[ev.type] || ev.type}</span></td>
      <td data-label="Timesheet">${ev.week_id && ev.week_start ? html`<a href="/activity?${qs({ week_id: ev.week_id })}">${ev.week_person_name}, week of ${fmtDateShort(ev.week_start)}</a>` : html`<span class="muted">—</span>`}</td>
      <td data-label="What happened" class="what">${L.describe(db, ev, cache)}</td>
    </tr>`)}</tbody></table>` : ''}
  ${result.pages > 1 ? html`<nav class="actions pager" aria-label="Pages">
    ${f.page > 1 ? html`<a class="button secondary" href="${pageLink(f.page - 1)}" rel="prev">← Newer</a>` : ''}
    <span class="muted">Page ${f.page} of ${result.pages}</span>
    ${f.page < result.pages ? html`<a class="button secondary" href="${pageLink(f.page + 1)}" rel="next">Older →</a>` : ''}
  </nav>` : ''}` : ''}`;
  return layout(ctx, { title: 'Activity log', body, error });
}

module.exports = { reportsPage, activityPage, addDays };
