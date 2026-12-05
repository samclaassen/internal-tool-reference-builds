'use strict';
// Approvals (section 9, screen 2) and Projects (section 9, screen 3).
const { html, raw, layout } = require('./html');
const A = require('./admin');
const AP = require('./approval');
const P = require('./projects');
const { fmtDateShort, dateInZone, fmtInstant } = require('./time');
const { fmtHours, fmtMoney, fmtHoursShort } = require('./format');

function val(values, key, fallback) {
  if (values && values[key] !== undefined) return A.one(values[key]);
  return fallback == null ? '' : fallback;
}

const weekLink = (w) => `/people/${w.person_id}/week/${w.week_start}`;

// ---------- Approvals ----------

/** Approve and reject forms for one submitted week. `values` keeps a typed comment after an error. */
function decisionForms(week, { from, values, compact } = {}) {
  const keep = values && A.one(values.week_id) === week.id ? values : undefined;
  return html`<div class="decide${compact ? ' compact' : ''}">
    <form method="post" action="/weeks/${week.id}/approve" class="approve-form">
      <input type="hidden" name="version" value="${week.version}">
      ${from ? html`<input type="hidden" name="from" value="${from}">` : ''}
      <button type="submit">Approve</button>
    </form>
    <form method="post" action="/weeks/${week.id}/reject" class="reject-form">
      <input type="hidden" name="version" value="${week.version}">
      <input type="hidden" name="week_id" value="${week.id}">
      ${from ? html`<input type="hidden" name="from" value="${from}">` : ''}
      <label>Comment for ${week.person_name || 'the person'} <span class="hint">(5 to 300 characters; required to reject)</span>
        <input type="text" name="comment" maxlength="300" value="${val(keep, 'comment', '')}" placeholder="What needs to change?"></label>
      <button type="submit" class="secondary danger-outline">Reject</button>
    </form>
  </div>`;
}

function approvalsPage(ctx, { error, values } = {}) {
  const db = ctx.db;
  const tz = ctx.settings.time_zone;
  const waiting = AP.waitingFor(db, ctx.user.id);
  const approved = ctx.user.is_admin ? AP.approvedWeeks(db) : [];
  const body = html`<h1>Approvals</h1>
  <p class="muted">Submitted timesheets waiting for you, oldest first. Approving locks the week and fixes each entry's rate; rejecting returns it to Draft with your comment.</p>
  ${waiting.length ? html`<table class="stack approvals" aria-label="Waiting for your approval">
    <thead><tr><th>Person</th><th>Week</th><th class="num">Total hours</th><th class="num">Billable hours</th><th>Submitted</th><th>Decision</th></tr></thead>
    <tbody>${waiting.map((w) => html`<tr data-week="${w.id}">
      <td data-label="Person"><a href="${weekLink(w)}"><strong>${w.person_name}</strong></a></td>
      <td data-label="Week"><a href="${weekLink(w)}">Week of ${fmtDateShort(w.week_start)}</a>${w.empty_note ? html`<div class="muted">No hours: ${w.empty_note}</div>` : ''}</td>
      <td data-label="Total hours" class="num" data-testid="total">${fmtHours(w.totals.minutes)}</td>
      <td data-label="Billable hours" class="num" data-testid="billable">${fmtHours(w.totals.billable_minutes)}</td>
      <td data-label="Submitted">${w.submitted_at ? fmtInstant(Date.parse(w.submitted_at), tz) : ''}</td>
      <td data-label="Decision"><a href="${weekLink(w)}">Open the full week</a>${decisionForms(w, { from: 'approvals', values, compact: true })}</td>
    </tr>`)}</tbody></table>`
    : html`<div class="card"><p class="muted" data-testid="nothing-waiting">Nothing is waiting for your approval.</p></div>`}
  ${ctx.user.is_admin ? html`<h2>Approved timesheets</h2>
    <p class="muted">As an admin you can open an approved week and withdraw its approval (with a reason) so the person can edit it.</p>
    ${approved.length ? html`<table class="stack" aria-label="Approved timesheets"><thead><tr><th>Person</th><th>Week</th><th class="num">Total hours</th><th class="num">Billable value</th><th>Approved</th></tr></thead>
    <tbody>${approved.map((w) => html`<tr>
      <td data-label="Person"><a href="${weekLink(w)}">${w.person_name}</a></td>
      <td data-label="Week"><a href="${weekLink(w)}">Week of ${fmtDateShort(w.week_start)}</a></td>
      <td data-label="Total hours" class="num">${fmtHours(w.totals.minutes)}</td>
      <td data-label="Billable value" class="num">${fmtMoney(w.totals.value_cents)}</td>
      <td data-label="Approved">by ${w.approved_by_name || 'unknown'}${w.approved_at ? ` on ${fmtDateShort(dateInZone(Date.parse(w.approved_at), tz))}` : ''}</td>
    </tr>`)}</tbody></table>` : html`<p class="muted">No approved timesheets.</p>`}` : ''}`;
  return layout(ctx, { title: 'Approvals', body, error });
}

// ---------- Projects ----------

/** Which projects the viewer sees in full (R7): admins all; project owners theirs. */
function visibleProjectIds(db, user) {
  if (user.is_admin) return null;
  return db.prepare('SELECT id FROM project WHERE owner_id = ?').all(user.id).map((r) => r.id);
}

function canSeeProject(user, project) {
  return !!user.is_admin || project.owner_id === user.id;
}

function burnBar(s) {
  const p = s.project;
  if (!p.budget_minutes) return html`<span class="muted">No budget</span>`;
  const width = Math.min(s.burn, 100);
  const cls = s.burn >= 100 ? 'over' : (s.burn >= 80 ? 'warn' : 'ok');
  return html`<div class="burn-wrap">
    <div class="burn ${cls}" role="img" aria-label="${s.burn}% of the budget used; the line marks 80%">
      <div class="fill" style="width:${width}%"></div><div class="mark80" title="80%"></div>
    </div>
    <div class="burn-text" data-testid="burn"><strong>${s.burn}%</strong> (${P.hoursNumber(s.used_minutes)} of ${P.hoursNumber(p.budget_minutes)} h)</div>
  </div>`;
}

function rateText(p) {
  return p.billable ? `${fmtMoney(p.rate_cents)}/h` : 'Non-billable';
}

function draftsText(minutes) {
  return minutes ? `plus ${fmtHours(minutes)} in drafts` : 'no hours in drafts';
}

function projectsPage(ctx) {
  const db = ctx.db;
  const ids = visibleProjectIds(db, ctx.user);
  const summaries = P.projectSummaries(db, ids);
  const assigned = ctx.user.is_admin ? [] : db.prepare(`SELECT p.*, c.name AS client_name, c.archived AS client_archived, o.name AS owner_name
    FROM assignment a JOIN project p ON p.id = a.project_id LEFT JOIN client c ON c.id = p.client_id JOIN person o ON o.id = p.owner_id
    WHERE a.person_id = ? AND p.owner_id <> ? ORDER BY p.archived, c.name IS NULL, c.name COLLATE NOCASE, p.name COLLATE NOCASE`).all(ctx.user.id, ctx.user.id);
  const mine = (pid) => db.prepare(`SELECT ifnull(sum(minutes), 0) AS m FROM entry WHERE project_id = ? AND person_id = ?`).get(pid, ctx.user.id).m;
  const body = html`<h1>Projects</h1>
  <p class="muted">${ctx.user.is_admin ? 'Every project.' : 'Projects you own.'} Budget burn counts submitted and approved hours; draft hours are shown separately. Billable value uses the rate fixed at approval for approved weeks and the current rate for the rest.</p>
  ${summaries.length ? html`<table class="stack projects" aria-label="Projects">
    <thead><tr><th>Project</th><th>Client</th><th>Owner</th><th>Rate</th><th>Budget burn</th><th class="num">Used</th><th class="num">Drafts</th><th class="num">Billable value</th></tr></thead>
    <tbody>${summaries.map((s) => html`<tr data-project="${s.project.id}">
      <td data-label="Project"><a href="/projects/${s.project.id}"><strong>${s.project.name}</strong></a>${s.project.archived || s.project.client_archived ? html` <span class="badge off">Archived</span>` : ''}</td>
      <td data-label="Client">${s.project.client_name || html`<span class="muted">Internal</span>`}</td>
      <td data-label="Owner">${s.project.owner_name}</td>
      <td data-label="Rate">${rateText(s.project)}</td>
      <td data-label="Budget burn">${burnBar(s)}</td>
      <td data-label="Used" class="num" data-testid="used">${fmtHours(s.used_minutes)}</td>
      <td data-label="Drafts" class="num" data-testid="drafts">${draftsText(s.draft_minutes)}</td>
      <td data-label="Billable value" class="num">${s.project.billable || s.value_cents ? fmtMoney(s.value_cents) : html`<span class="muted">none</span>`}</td>
    </tr>`)}</tbody></table>`
    : html`<div class="card"><p class="muted">You don't own any projects. Project owners and admins see hours and budget burn here.</p></div>`}
  ${assigned.length ? html`<h2>Projects you're assigned to</h2>
    <p class="muted">Only the project owner and admins see everyone's hours and the budget. Here are your own hours.</p>
    <table class="stack" aria-label="Projects you're assigned to"><thead><tr><th>Project</th><th>Client</th><th>Owner</th><th>Rate</th><th class="num">Your hours</th></tr></thead>
    <tbody>${assigned.map((p) => html`<tr>
      <td data-label="Project">${p.name}${p.archived || p.client_archived ? html` <span class="badge off">Archived</span>` : ''}</td>
      <td data-label="Client">${p.client_name || html`<span class="muted">Internal</span>`}</td>
      <td data-label="Owner">${p.owner_name}</td>
      <td data-label="Rate">${rateText(p)}</td>
      <td data-label="Your hours" class="num">${fmtHours(mine(p.id))}</td>
    </tr>`)}</tbody></table>` : ''}`;
  return layout(ctx, { title: 'Projects', body });
}

const STATUS_LABEL = { approved: 'Approved', submitted: 'Submitted', draft: 'Draft' };

function hv(bucket, billable) {
  if (!bucket.minutes) return html`<span class="muted">0.00 h</span>`;
  return html`${fmtHours(bucket.minutes)}${billable && bucket.value_cents != null && bucket.billable_minutes ? html`<div class="muted">${fmtMoney(bucket.value_cents)}</div>` : ''}`;
}

function projectDetailPage(ctx, project) {
  const db = ctx.db;
  const d = P.projectDetail(db, project);
  const p = d.project;
  const showValue = !!p.billable || d.totals.all.billable_minutes > 0;
  const warned = [p.warned_80_at && `80% warning sent ${fmtDateShort(dateInZone(Date.parse(p.warned_80_at), ctx.settings.time_zone))}`,
    p.warned_100_at && `100% warning sent ${fmtDateShort(dateInZone(Date.parse(p.warned_100_at), ctx.settings.time_zone))}`].filter(Boolean);
  const body = html`<p><a href="/projects">← Projects</a></p>
  <h1>${A.projectLabel(p)}</h1>
  <div class="card project-summary">
    <dl class="meta">
      <dt>Client</dt><dd>${p.client_name || 'Internal (no client)'}</dd>
      <dt>Owner</dt><dd>${p.owner_name || (db.prepare('SELECT name FROM person WHERE id = ?').get(p.owner_id) || {}).name || ''}</dd>
      <dt>Rate</dt><dd>${rateText(p)}${p.billable ? html` <span class="muted">(current rate; approved weeks keep the rate fixed when they were approved)</span>` : ''}</dd>
      <dt>Budget</dt><dd>${p.budget_minutes ? fmtHoursShort(p.budget_minutes) : 'No budget'}</dd>
      <dt>Budget burn</dt><dd>${burnBar(d)}</dd>
      <dt>Used</dt><dd><span data-testid="used">${fmtHours(d.used_minutes)}</span> submitted and approved, <span data-testid="drafts">${draftsText(d.draft_minutes)}</span></dd>
      ${showValue ? html`<dt>Billable value</dt><dd><strong>${fmtMoney(d.value_cents)}</strong> <span class="muted">(approved ${fmtMoney(d.totals.approved.value_cents)}, submitted ${fmtMoney(d.totals.submitted.value_cents)}; drafts ${fmtMoney(d.totals.draft.value_cents)} not counted)</span></dd>` : ''}
      ${warned.length ? html`<dt>Warnings</dt><dd>${warned.join('; ')}</dd>` : ''}
    </dl>
  </div>
  <h2>Hours by person</h2>
  ${d.byPerson.length ? html`<table class="stack" aria-label="Hours by person"><thead><tr><th>Person</th><th class="num">Approved</th><th class="num">Submitted</th><th class="num">Draft</th><th class="num">Total</th></tr></thead>
    <tbody>${d.byPerson.map((x) => html`<tr data-person="${x.person_id}">
      <td data-label="Person">${x.name}</td>
      <td data-label="Approved" class="num">${hv(x.totals.approved, showValue)}</td>
      <td data-label="Submitted" class="num">${hv(x.totals.submitted, showValue)}</td>
      <td data-label="Draft" class="num">${hv(x.totals.draft, showValue)}</td>
      <td data-label="Total" class="num"><strong>${fmtHours(x.totals.all.minutes)}</strong></td>
    </tr>`)}</tbody></table>` : html`<p class="muted">No hours yet.</p>`}
  <h2>Hours by week</h2>
  ${d.byWeek.length ? html`<table class="stack" aria-label="Hours by week"><thead><tr><th>Week</th><th>Person</th><th>Status</th><th class="num">Hours</th>${showValue ? html`<th class="num">Rate</th><th class="num">Billable value</th>` : ''}</tr></thead>
    <tbody>${d.byWeek.map((w) => html`<tr data-week="${w.week_id}">
      <td data-label="Week"><a href="/people/${w.person_id}/week/${w.week_start}">Week of ${fmtDateShort(w.week_start)}</a></td>
      <td data-label="Person">${w.name}</td>
      <td data-label="Status"><span class="badge status-week-${w.status}">${STATUS_LABEL[w.status]}</span></td>
      <td data-label="Hours" class="num">${fmtHours(w.totals.all.minutes)}</td>
      ${showValue ? html`<td data-label="Rate" class="num" data-testid="rate">${w.rates.length ? w.rates.map((r) => `${fmtMoney(r)}/h`).join(', ') : '—'}</td>
      <td data-label="Billable value" class="num" data-testid="value">${w.totals.all.billable_minutes ? fmtMoney(w.totals.all.value_cents) : '—'}</td>` : ''}
    </tr>`)}</tbody></table>` : html`<p class="muted">No hours yet.</p>`}`;
  return layout(ctx, { title: p.name, body });
}

module.exports = { approvalsPage, projectsPage, projectDetailPage, decisionForms, canSeeProject, visibleProjectIds };
