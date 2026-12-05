'use strict';
// Screen 6: Reports (admins): completion by subject and role, the overdue list, the verification
// due list, and the CSV export of training records (section 12).
const m = require('../model');
const clock = require('../clock');
const reports = require('../reports');
const { HttpError } = require('../http');
const { h, slug, statusBadge, layout, fmtDate } = require('../views');
const { daysBetween } = require('../dates');

const ADMINS_ONLY = 'Reports are for admins.';

function requireAdmin(req) {
  if (!req.person || !req.person.is_admin) throw new HttpError(403, ADMINS_ONLY);
}

function pct(c, t) {
  return t ? Math.floor((c * 100) / t) : 0;
}

function completionTable(ctx, report) {
  const body = report.map(({ subject, rows }) => {
    const sk = slug(subject.title);
    return rows.map((r, i) => {
      const rk = r.key === 'all' || r.key === 'no-role' ? r.key : slug(r.label);
      const id = `${sk}-${rk}`;
      return `<tr data-testid="report-row-${id}" data-subject="${h(subject.id)}" data-role="${h(r.roleId || r.key)}"
        data-completed="${r.completed}" data-total="${r.total}"${i === 0 ? ' class="report-subject"' : ''}>
        <td data-label="Subject">${i === 0 ? `<strong>${h(subject.title)}</strong><div class="muted">${subject.kind === 'policy' ? `Policy, version ${subject.version}` : 'Process'}</div>` : ''}</td>
        <td data-label="Role">${i === 0 ? `<strong>${h(r.label)}</strong>` : h(r.label)}</td>
        <td data-label="Completed" data-testid="report-count-${id}">${r.completed} of ${r.total}</td>
        <td data-label="%"><div class="row" style="gap:.4rem;flex-wrap:nowrap"><span>${pct(r.completed, r.total)}%</span>
          <div class="progressbar" style="flex:1"><span style="width:${pct(r.completed, r.total)}%"></span></div></div></td>
        <td data-label="Overdue" data-testid="report-overdue-${id}">${r.overdue}</td>
        <td data-label="Needs signature">${subject.kind === 'policy' ? r.needsSignature : '—'}</td></tr>`;
    }).join('');
  }).join('');
  return `<table class="stack" data-testid="report-completion"><thead><tr><th>Subject</th><th>Role</th><th>Completed</th><th>%</th><th>Overdue</th><th>Needs signature</th></tr></thead>
    <tbody>${body || '<tr><td colspan="6">No published subjects.</td></tr>'}</tbody></table>`;
}

function overdueTable(ctx, list, today) {
  if (!list.length) return '<p class="card" data-testid="report-overdue-empty">Nobody is overdue.</p>';
  const managers = new Map();
  const managerName = (id) => {
    if (!id) return '';
    if (!managers.has(id)) managers.set(id, m.getPerson(ctx, id));
    const p = managers.get(id);
    return p ? p.name : '';
  };
  const rows = list.map((r) => {
    const days = daysBetween(r.dueOn, today);
    return `<tr data-testid="overdue-row-${slug(r.person.name)}-${slug(r.subject.title)}" data-person="${h(r.person.id)}" data-subject="${h(r.subject.id)}" data-due="${h(r.dueOn)}">
      <td data-label="Person"><a href="/team/${h(r.person.id)}">${h(r.person.name)}</a></td>
      <td data-label="Manager">${h(managerName(r.person.manager_id)) || '—'}</td>
      <td data-label="Subject">${h(r.subject.title)}</td>
      <td data-label="Due">${h(fmtDate(r.dueOn, today))}</td>
      <td data-label="Days overdue">${days}</td>
      <td data-label="Read">${r.progress.percent}%</td></tr>`;
  }).join('');
  return `<table class="stack" data-testid="report-overdue"><thead><tr><th>Person</th><th>Manager</th><th>Subject</th><th>Due</th><th>Days overdue</th><th>Read</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function verificationTable(list, today) {
  if (!list.length) return '<p class="card" data-testid="report-verification-empty">Every published subject is verified.</p>';
  const rows = list.map((v) => `<tr data-testid="verification-row-${slug(v.subject.title)}" data-subject="${h(v.subject.id)}" data-due="${h(v.dueOn)}">
      <td data-label="Subject"><a href="/editor/${h(v.subject.id)}">${h(v.subject.title)}</a> ${statusBadge('Needs review')}</td>
      <td data-label="Owner">${h(v.owner ? v.owner.name : '—')}${v.owner && !v.owner.active ? ' (inactive)' : ''}</td>
      <td data-label="Last verified">${h(fmtDate(v.verifiedOn, today))} (${daysBetween(v.verifiedOn, today)} days ago)</td>
      <td data-label="Review due">${h(fmtDate(v.dueOn, today))}</td>
      <td data-label="Every">${v.subject.verify_every_days} days</td></tr>`).join('');
  return `<table class="stack" data-testid="report-verification"><thead><tr><th>Subject</th><th>Owner</th><th>Last verified</th><th>Review due</th><th>Every</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function exportForm(ctx) {
  const subjects = ctx.db.prepare("SELECT * FROM subject WHERE status != 'draft' ORDER BY title COLLATE NOCASE").all();
  const roles = m.listRoles(ctx);
  return `<p><a class="button" href="/reports/export.csv" data-testid="csv-export" download>Download all current records (CSV)</a></p>
  <form method="get" action="/reports/export.csv" data-testid="csv-export-form">
    <div class="grid2">
      <div><label for="export-subject">Subject</label>
        <select id="export-subject" name="subject" data-testid="export-subject"><option value="">All subjects</option>
        ${subjects.map((s) => `<option value="${h(s.id)}">${h(s.title)}${s.status === 'archived' ? ' (archived)' : ''}</option>`).join('')}</select></div>
      <div><label for="export-role">Role</label>
        <select id="export-role" name="role" data-testid="export-role"><option value="">All roles</option>
        ${roles.map((r) => `<option value="${h(r.id)}">${h(r.name)}</option>`).join('')}</select></div>
      <div><label for="export-from">From</label><input type="date" id="export-from" name="from" data-testid="export-from"></div>
      <div><label for="export-to">To</label><input type="date" id="export-to" name="to" data-testid="export-to"></div>
      <div><label for="export-date-field">Date range applies to</label>
        <select id="export-date-field" name="date_field" data-testid="export-date-field">
          <option value="assigned">Assigned on</option><option value="due">Due on</option><option value="completed">Completed at</option></select></div>
      <div><label>&nbsp;</label><label class="inline"><input type="checkbox" name="include_inactive" value="1" data-testid="export-include-inactive">
        Include inactive people and archived subjects</label></div>
    </div>
    <p><button type="submit" data-testid="csv-export-submit">Export CSV</button></p>
  </form>
  <p class="muted">One row per person and assigned subject: ${h(reports.CSV_HEADER.join(', '))}.</p>`;
}

function reportsPage(ctx, req) {
  requireAdmin(req);
  const today = clock.today(ctx);
  const records = reports.trainingRecords(ctx);
  const completion = reports.completionReport(ctx, records);
  const overdue = reports.overdueList(ctx, records);
  const verification = reports.verificationDueList(ctx);
  return layout(ctx, req, {
    title: 'Reports',
    body: `<h1>Reports</h1>
    <p class="muted" data-testid="report-scope">Active people and published subjects, as of ${h(fmtDate(today, today))}, ${today.slice(0, 4)}.</p>
    <h2 id="completion">Completion by subject and role</h2>
    <p class="muted">A person with more than one role is counted under each of their roles.</p>
    <div class="gridwrap">${completionTable(ctx, completion)}</div>
    <h2 id="overdue">Overdue <span class="muted" data-testid="report-overdue-count">(${overdue.length})</span></h2>
    ${overdueTable(ctx, overdue, today)}
    <h2 id="verification">Verification due <span class="muted" data-testid="report-verification-count">(${verification.length})</span></h2>
    ${verificationTable(verification, today)}
    <h2 id="export">Export training records</h2>
    <div class="card">${exportForm(ctx)}</div>`,
  });
}

function exportCsv(ctx, req, res) {
  requireAdmin(req);
  const filters = reports.parseExportFilters(ctx, req.query);
  const rows = reports.filterRecords(reports.trainingRecords(ctx, { includeInactive: filters.includeInactive }), filters);
  const today = clock.today(ctx);
  m.logEvent(ctx, req.person.id, 'report.exported', { filters, rows: rows.length });
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="training-records-${today}.csv"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  // A byte-order mark so spreadsheet programs read the file as UTF-8.
  res.end('﻿' + reports.toCsv(rows));
}

function register(r) {
  r.get('/reports', reportsPage);
  r.get('/reports/export.csv', exportCsv);
}

module.exports = { register };
