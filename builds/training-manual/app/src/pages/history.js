'use strict';
// A person's training record (R9): step reads, quiz attempts and signatures, newest first.
// Everyone sees their own at /history; admins see anyone's at /history/:personId.
const m = require('../model');
const clock = require('../clock');
const { HttpError } = require('../http');
const { h, slug, layout } = require('../views');
const { fmtTimestamp } = require('../dates');

// Step id -> { subject_id, title }, including steps that were later deleted or exist only in a policy version.
function stepIndex(ctx) {
  const idx = new Map();
  for (const ev of ctx.db.prepare("SELECT data FROM event WHERE type IN ('step.deleted', ?) ORDER BY at").all(m.SNAPSHOT_EVENT)) {
    const d = JSON.parse(ev.data);
    if (d.steps) for (const st of d.steps) idx.set(st.id, { subject_id: d.subject_id, title: st.title });
    else if (d.step_id) idx.set(d.step_id, { subject_id: d.subject_id, title: d.title });
  }
  for (const st of ctx.db.prepare('SELECT id, subject_id, title FROM step').all()) idx.set(st.id, { subject_id: st.subject_id, title: st.title });
  return idx;
}

function historyRows(ctx, personId) {
  const subjects = new Map(m.listSubjects(ctx).map((s) => [s.id, s]));
  const steps = stepIndex(ctx);
  const rows = [];
  for (const r of ctx.db.prepare('SELECT * FROM step_read WHERE person_id = ?').all(personId)) {
    const st = steps.get(r.step_id);
    const s = st && subjects.get(st.subject_id);
    rows.push({ type: 'read', at: r.read_at, subject: s, detail: `Read step “${st ? st.title : r.step_id}”` });
  }
  for (const a of ctx.db.prepare('SELECT * FROM quiz_attempt WHERE person_id = ?').all(personId)) {
    const answers = JSON.parse(a.answers);
    const correct = Array.isArray(answers) ? answers.filter((x) => x.chosen === x.correct_option).length : null;
    rows.push({
      type: 'quiz', at: a.at, subject: subjects.get(a.subject_id), score: a.score_percent, passed: a.passed,
      detail: `Quiz attempt: ${a.score_percent}%${correct !== null ? ` (${correct} of ${answers.length} correct)` : ''}, ${a.passed ? 'passed' : 'not passed'}`,
      href: `/subjects/${encodeURIComponent(a.subject_id)}/quiz/attempts/${encodeURIComponent(a.id)}`,
    });
  }
  for (const sg of ctx.db.prepare('SELECT * FROM signature WHERE person_id = ?').all(personId)) {
    rows.push({
      type: 'signature', at: sg.signed_at, subject: subjects.get(sg.subject_id), version: sg.version,
      detail: `Signed version ${sg.version} as “${sg.typed_name}”`, href: `/signatures/${encodeURIComponent(sg.id)}`,
    });
  }
  rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return rows;
}

function historyPage(ctx, req, res, params) {
  const me = req.person;
  const personId = params.personId || me.id;
  const person = m.getPerson(ctx, personId);
  // R7: yourself, admins, and the person's manager (Team progress links here).
  if (!person || !m.canSeePersonProgress(me, person)) throw new HttpError(404, 'Person not found.');
  const tz = clock.timeZone(ctx);
  const type = req.query.get('type') || '';
  const rows = historyRows(ctx, person.id).filter((r) => !type || r.type === type);
  const label = { read: 'Step read', quiz: 'Quiz', signature: 'Signature' };
  const body = rows.map((r) => {
    const title = r.subject ? r.subject.title : 'Unknown subject';
    const archived = r.subject && r.subject.status === 'archived' ? ' <span class="badge archived">Archived</span>' : '';
    return `<tr data-testid="history-row" data-type="${r.type}" data-subject="${h(slug(title))}"${r.score !== undefined ? ` data-score="${r.score}" data-passed="${r.passed}"` : ''}${r.version !== undefined ? ` data-version="${r.version}"` : ''}>
      <td data-label="When">${h(fmtTimestamp(r.at, tz))}</td>
      <td data-label="Subject">${h(title)}${archived}</td>
      <td data-label="Record">${label[r.type]}</td>
      <td data-label="Detail" data-testid="history-detail">${r.href ? `<a href="${h(r.href)}">${h(r.detail)}</a>` : h(r.detail)}</td></tr>`;
  }).join('');
  const filter = ['', 'read', 'quiz', 'signature'].map((t) => `<a href="?type=${t}" class="${t === type ? 'on' : ''}" data-testid="history-filter-${t || 'all'}">${t ? label[t] + 's' : 'All'}</a>`).join(' · ');
  return layout(ctx, req, {
    title: person.id === me.id ? 'My history' : `${person.name}: history`,
    body: `${person.id === me.id ? '' : me.is_admin ? `<p><a href="/admin/people/${h(person.id)}">← ${h(person.name)}</a></p>`
    : `<p><a href="/team/${h(person.id)}">← ${h(person.name)}</a></p>`}
    <h1 data-testid="history-title">${person.id === me.id ? 'My training history' : `Training history: ${h(person.name)}`}</h1>
    <p class="muted">Every step read, quiz attempt and signature, newest first. Records are never edited or deleted.</p>
    <p data-testid="history-filters">${filter}</p>
    <table class="stack" data-testid="history-table"><thead><tr><th>When</th><th>Subject</th><th>Record</th><th>Detail</th></tr></thead>
    <tbody>${body || '<tr><td colspan="4" data-testid="history-empty">No records yet.</td></tr>'}</tbody></table>`,
  });
}

function register(r) {
  r.get('/history', historyPage);
  r.get('/history/:personId', historyPage);
}

module.exports = { register, historyRows };
