'use strict';
// Screen 5: Team progress (managers and admins). A people-by-subjects grid with each person's status
// on each assigned subject, filters for Overdue and Needs signature, and each person's history.
// R7 on the server: admins see every active person; managers see their active direct reports.
const m = require('../model');
const clock = require('../clock');
const { HttpError } = require('../http');
const { h, slug, statusBadge, layout, fmtDate } = require('../views');
const { fmtTimestamp } = require('../dates');
const { STATUS } = require('../progress');
const { historyRows } = require('./history');

const NOT_ALLOWED = 'Team progress is for managers and admins.';
const NOT_YOURS = 'You can only see the progress of people you manage.';
const FILTERS = { overdue: STATUS.OVERDUE, 'needs-signature': STATUS.NEEDS_SIGNATURE };

// { people, subjects, cells: Map("personId|subjectId" -> {dueOn, progress}) } for the viewer's team.
function teamGrid(ctx, viewer) {
  const today = clock.today(ctx);
  const people = m.teamMembers(ctx, viewer);
  const cells = new Map();
  const subjects = new Map();
  if (people.length) {
    const cache = { today };
    const rows = ctx.db.prepare(`SELECT pa.person_id, pa.due_on, s.* FROM person_assignment pa
      JOIN subject s ON s.id = pa.subject_id
      WHERE s.status = 'published' AND pa.person_id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(people.map((p) => p.id)));
    for (const r of rows) {
      const { person_id: personId, due_on: dueOn, ...subject } = r;
      if (!subjects.has(subject.id)) subjects.set(subject.id, subject);
      cells.set(`${personId}|${subject.id}`, { dueOn, progress: m.progressFor(ctx, personId, subjects.get(subject.id), dueOn, cache) });
    }
  }
  const subjectList = [...subjects.values()].sort((a, b) => a.title.localeCompare(b.title));
  return { today, people, subjects: subjectList, cells };
}

function teamPage(ctx, req) {
  const me = req.person;
  if (!m.canSeeTeamProgress(ctx, me)) throw new HttpError(403, NOT_ALLOWED);
  const filterKey = FILTERS[req.query.get('status')] ? req.query.get('status') : '';
  const want = FILTERS[filterKey] || null;
  const { today, people, subjects, cells } = teamGrid(ctx, me);
  const cellOf = (p, s) => cells.get(`${p.id}|${s.id}`);
  const matches = (c) => !!c && (!want || c.progress.status === want);

  const count = (status) => [...cells.values()].filter((c) => c.progress.status === status).length;
  const shownPeople = want ? people.filter((p) => subjects.some((s) => matches(cellOf(p, s)))) : people;
  const shownSubjects = want ? subjects.filter((s) => people.some((p) => matches(cellOf(p, s)))) : subjects;

  const head = shownSubjects.map((s) => `<th data-testid="team-col-${slug(s.title)}" data-subject="${h(s.id)}">${h(s.title)}</th>`).join('');
  const body = shownPeople.map((p) => {
    const pk = slug(p.name);
    const tds = shownSubjects.map((s) => {
      const c = cellOf(p, s);
      const testid = `team-cell-${pk}-${slug(s.title)}`;
      if (!c) {
        return `<td class="na" data-label="${h(s.title)}" data-testid="${testid}" data-person="${h(p.id)}" data-subject="${h(s.id)}" data-status="Not assigned">—</td>`;
      }
      const pr = c.progress;
      return `<td class="${matches(c) ? '' : 'dim'}" data-label="${h(s.title)}" data-testid="${testid}" data-person="${h(p.id)}" data-subject="${h(s.id)}"
        data-status="${h(pr.status)}" data-percent="${pr.percent}" data-due="${h(c.dueOn)}" title="Due ${h(fmtDate(c.dueOn, today))}">
        ${statusBadge(pr.status)}<div class="muted">${pr.percent}% · due ${h(fmtDate(c.dueOn, today))}</div></td>`;
    }).join('');
    return `<tr data-testid="team-row-${pk}" data-person="${h(p.id)}">
      <td data-label="Person"><a href="/team/${h(p.id)}" data-testid="team-person-link-${pk}">${h(p.name)}</a></td>${tds}</tr>`;
  }).join('');

  const items = [];
  if (want) {
    for (const p of shownPeople) {
      for (const s of shownSubjects) {
        const c = cellOf(p, s);
        if (matches(c)) items.push({ p, s, c });
      }
    }
  }
  const itemRows = items.map(({ p, s, c }) => `<tr data-testid="team-item" data-person="${h(p.id)}" data-subject="${h(s.id)}" data-status="${h(c.progress.status)}">
      <td data-label="Person"><a href="/team/${h(p.id)}">${h(p.name)}</a></td>
      <td data-label="Subject">${h(s.title)}</td>
      <td data-label="Status">${statusBadge(c.progress.status)}</td>
      <td data-label="Read">${c.progress.percent}%</td>
      <td data-label="Due">${h(fmtDate(c.dueOn, today))}</td></tr>`).join('');

  const link = (key, label) => `<a href="/team${key ? `?status=${key}` : ''}" class="${key === filterKey ? 'on' : ''}" data-testid="team-filter-${key || 'all'}">${label}</a>`;
  const scope = me.is_admin ? 'Everyone in the company (active people).' : 'The people you manage.';
  return layout(ctx, req, {
    title: 'Team progress',
    body: `<h1>Team progress</h1>
    <p class="muted" data-testid="team-scope">${h(scope)} Each cell shows the person's status and how much they have read.</p>
    <p class="filters" data-testid="team-filters">${link('', 'All')}${link('overdue', `Overdue (${count(STATUS.OVERDUE)})`)}${link('needs-signature', `Needs signature (${count(STATUS.NEEDS_SIGNATURE)})`)}</p>
    ${shownPeople.length && shownSubjects.length ? `<div class="gridwrap"><table class="grid" data-testid="team-grid">
      <thead><tr><th>Person</th>${head}</tr></thead><tbody>${body}</tbody></table></div>`
    : `<p class="card" data-testid="team-empty">${want ? `Nothing is ${h(want.toLowerCase())}.` : 'No assigned training to show.'}</p>`}
    ${want && items.length ? `<h2>${h(want)}</h2><table class="stack" data-testid="team-items"><thead><tr><th>Person</th><th>Subject</th><th>Status</th><th>Read</th><th>Due</th></tr></thead>
      <tbody>${itemRows}</tbody></table>` : ''}`,
  });
}

// One person's current training and full history, for their manager or an admin.
function personPage(ctx, req, res, { personId }) {
  const me = req.person;
  const person = m.getPerson(ctx, personId);
  if (!person) throw new HttpError(404, 'Person not found.');
  if (!m.canSeePersonProgress(me, person)) throw new HttpError(403, NOT_YOURS);
  const today = clock.today(ctx);
  const tz = clock.timeZone(ctx);
  const { assigned } = m.myTraining(ctx, person.id);
  const manager = m.getPerson(ctx, person.manager_id);
  const roles = m.rolesOfPerson(ctx, person.id).map((r) => r.name);
  const rows = assigned.map((s) => {
    const k = slug(s.title);
    const p = s.progress;
    return `<tr data-testid="person-progress-row-${k}" data-status="${h(p.status)}" data-percent="${p.percent}" data-due="${h(s.due_on)}">
      <td data-label="Subject">${h(s.title)}</td>
      <td data-label="Status" data-testid="person-progress-status-${k}">${statusBadge(p.status)}</td>
      <td data-label="Read">${p.percent}% (${p.readCount} of ${p.stepCount})</td>
      <td data-label="Best quiz">${p.bestScore === null ? '—' : `${p.bestScore}%`}</td>
      <td data-label="Signed">${s.kind === 'policy' ? (p.signedVersion ? `Version ${p.signedVersion}` : 'Not signed') : '—'}</td>
      <td data-label="Due">${h(fmtDate(s.due_on, today))}</td></tr>`;
  }).join('');
  const history = historyRows(ctx, person.id);
  const label = { read: 'Step read', quiz: 'Quiz', signature: 'Signature' };
  const histRows = history.map((r) => {
    const title = r.subject ? r.subject.title : 'Unknown subject';
    return `<tr data-testid="history-row" data-type="${r.type}" data-subject="${h(slug(title))}"${r.score !== undefined ? ` data-score="${r.score}" data-passed="${r.passed}"` : ''}${r.version !== undefined ? ` data-version="${r.version}"` : ''}>
      <td data-label="When">${h(fmtTimestamp(r.at, tz))}</td>
      <td data-label="Subject">${h(title)}${r.subject && r.subject.status === 'archived' ? ' <span class="badge archived">Archived</span>' : ''}</td>
      <td data-label="Record">${label[r.type]}</td>
      <td data-label="Detail" data-testid="history-detail">${r.href ? `<a href="${h(r.href)}">${h(r.detail)}</a>` : h(r.detail)}</td></tr>`;
  }).join('');
  return layout(ctx, req, {
    title: `${person.name}: progress`,
    body: `${m.canSeeTeamProgress(ctx, me) ? '<p><a href="/team" data-testid="back-to-team">← Team progress</a></p>' : ''}
    <h1 data-testid="team-person-title">${h(person.name)}${person.active ? '' : ' <span class="badge archived">Inactive</span>'}</h1>
    <p class="muted">${h(roles.join(', ') || 'No roles')}${manager ? ` · managed by ${h(manager.name)}` : ''} · started ${h(fmtDate(person.start_date, today))}</p>
    <h2>Current training</h2>
    <table class="stack" data-testid="person-progress"><thead><tr><th>Subject</th><th>Status</th><th>Read</th><th>Best quiz</th><th>Signed</th><th>Due</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6">Nothing assigned.</td></tr>'}</tbody></table>
    <h2>History</h2>
    <p class="muted">Every step read, quiz attempt and signature, newest first. <a href="/history/${h(person.id)}" data-testid="person-full-history">Filter the history</a></p>
    <table class="stack" data-testid="history-table"><thead><tr><th>When</th><th>Subject</th><th>Record</th><th>Detail</th></tr></thead>
    <tbody>${histRows || '<tr><td colspan="4" data-testid="history-empty">No records yet.</td></tr>'}</tbody></table>`,
  });
}

function register(r) {
  r.get('/team', teamPage);
  r.get('/team/:personId', personPage);
}

module.exports = { register, teamGrid };
