'use strict';
// Screen 4: Subject editor: steps, quiz (R3), policy versions (section 7), assignment, publishing.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const m = require('../model');
const clock = require('../clock');
const policy = require('../policy');
const quiz = require('../quiz');
const outbox = require('../outbox');
const { tx } = require('../db');
const { HttpError, redirect, withMsg } = require('../http');
const { h, slug, statusBadge, layout, fmtDate } = require('../views');
const { fmtTimestamp, addDays, localDate } = require('../dates');

const NOT_OWNER = 'You can only edit subjects you own.';

function int(v, { min, max, label }) {
  const n = Number(String(v ?? '').trim());
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${label} must be a whole number from ${min} to ${max}.`);
  return n;
}

// Load a subject the signed-in person may edit; refuse everyone else on the server.
function loadEditable(ctx, req, id) {
  const subject = m.getSubject(ctx, id);
  if (!subject) throw new HttpError(404, 'Subject not found.');
  if (!m.canEditSubject(req.person, subject)) throw new HttpError(403, NOT_OWNER);
  return subject;
}

function editorBase(id) {
  return `/editor/${encodeURIComponent(id)}`;
}

function listPage(ctx, req) {
  const me = req.person;
  if (!me.is_admin && !m.isEditor(ctx, me)) throw new HttpError(403, 'Only subject owners and admins can edit subjects.');
  const subjects = me.is_admin ? m.listSubjects(ctx)
    : ctx.db.prepare('SELECT * FROM subject WHERE owner_id = ? ORDER BY title COLLATE NOCASE').all(me.id);
  const people = m.listPeople(ctx).filter((p) => p.active);
  const today = clock.today(ctx);
  const rows = subjects.map((s) => {
    const owner = m.getPerson(ctx, s.owner_id);
    const count = ctx.db.prepare('SELECT COUNT(*) AS n FROM person_assignment WHERE subject_id = ?').get(s.id).n;
    // R6: subjects due for verification show "Needs review" to admins.
    const review = me.is_admin && m.needsReview(ctx, s, today);
    return `<tr data-testid="subject-row-${slug(s.title)}" data-needs-review="${review ? 1 : 0}">
      <td data-label="Subject"><a href="${editorBase(s.id)}" data-testid="edit-${slug(s.title)}">${h(s.title)}</a></td>
      <td data-label="Kind">${h(s.kind)}${s.kind === 'policy' ? ` v${s.version || 1}` : ''}</td>
      <td data-label="Status">${statusBadge(s.status)}${review ? ` <span class="badge needs-review" data-testid="needs-review-${slug(s.title)}" title="Review was due ${h(fmtDate(m.verificationDueOn(ctx, s), today))}">Needs review</span>` : ''}</td>
      <td data-label="Owner">${h(owner ? owner.name : '')}</td>
      <td data-label="Assigned">${count}</td></tr>`;
  }).join('');
  const createForm = me.is_admin ? `<h2>New subject</h2>
    <form method="post" action="/editor" class="card" data-testid="new-subject-form">
      <p class="muted">New subjects start as drafts. A policy gets version 1 when it is first published.</p>
      <div class="grid2">
        <div><label for="ns-kind">Kind</label><select id="ns-kind" name="kind" data-testid="new-subject-kind">
          <option value="process">Process</option><option value="policy">Policy (signed)</option></select></div>
        <div><label for="ns-title">Title</label><input type="text" id="ns-title" name="title" required data-testid="new-subject-title"></div>
        <div><label for="ns-owner">Owner</label><select id="ns-owner" name="owner_id" data-testid="new-subject-owner">
          ${people.map((p) => `<option value="${h(p.id)}"${p.id === me.id ? ' selected' : ''}>${h(p.name)}</option>`).join('')}</select></div>
        <div><label for="ns-due">Due days</label><input type="number" id="ns-due" name="due_days" value="14" min="0" max="365" data-testid="new-subject-due-days"></div>
      </div>
      <p><button type="submit" data-testid="new-subject-submit">Create subject</button></p>
    </form>` : '';
  return layout(ctx, req, {
    title: 'Subjects',
    body: `<h1>${me.is_admin ? 'Subjects' : 'My subjects'}</h1>
      <table class="stack" data-testid="subjects-table"><thead><tr><th>Subject</th><th>Kind</th><th>Status</th><th>Owner</th><th>Assigned</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5">No subjects.</td></tr>'}</tbody></table>${createForm}`,
  });
}

function createSubject(ctx, req, res) {
  const me = req.person;
  if (!me.is_admin) throw new HttpError(403, 'Only admins can create subjects.');
  const title = String(req.form.get('title') || '').trim();
  if (!title) throw new HttpError(400, 'A title is required.');
  const owner = m.getPerson(ctx, req.form.get('owner_id'));
  if (!owner || !owner.active) throw new HttpError(400, 'Choose an active owner.');
  const dueDays = int(req.form.get('due_days') || 14, { min: 0, max: 365, label: 'Due days' });
  const kind = req.form.get('kind') || 'process';
  if (kind !== 'process' && kind !== 'policy') throw new HttpError(400, 'Kind must be process or policy.');
  const settings = m.getSettings(ctx);
  const id = m.newId('s');
  tx(ctx.db, () => {
    ctx.db.prepare(`INSERT INTO subject (id, title, kind, owner_id, status, assign_to_all, open_to_everyone, due_days, verify_every_days)
      VALUES (?, ?, ?, ?, 'draft', 0, 0, ?, ?)`).run(id, title, kind, owner.id, dueDays, settings.verification_default_days);
    m.logEvent(ctx, me.id, 'subject.created', { subject_id: id, title, kind, owner_id: owner.id });
  });
  redirect(res, withMsg(editorBase(id), 'Subject created as a draft.'));
}

function editorPage(ctx, req, res, { id }) {
  const me = req.person;
  const s = loadEditable(ctx, req, id);
  const today = clock.today(ctx);
  const tz = clock.timeZone(ctx);
  const steps = m.stepsOf(ctx, s.id);
  const roles = m.listRoles(ctx);
  const assignedRoles = new Set(m.roleAssignmentsOf(ctx, s.id).map((r) => r.id));
  const assignees = m.subjectAssignees(ctx, s);
  const people = m.listPeople(ctx).filter((p) => p.active);
  const owner = m.getPerson(ctx, s.owner_id);
  const verifier = m.getPerson(ctx, s.verified_by);
  const questions = m.questionsOf(ctx, s.id);
  const isPolicy = s.kind === 'policy';
  const base = editorBase(s.id);
  const verifyDue = s.verified_at ? addDays(localDate(new Date(s.verified_at), tz), s.verify_every_days) : null;

  const statusForm = `
    <form method="post" action="${base}/status" class="row" data-testid="status-form">
      ${s.status === 'draft' ? `<input type="text" name="change_note" placeholder="Change note (optional)" style="flex:1;min-width:12rem" data-testid="change-note">
        <button type="submit" name="action" value="publish" data-testid="publish">${isPolicy ? 'Publish version 1' : 'Publish'}</button>` : ''}
      ${s.status === 'published' ? '<button type="submit" name="action" value="archive" class="secondary" data-testid="archive">Archive</button>' : ''}
      ${s.status === 'archived' ? '<button type="submit" name="action" value="restore" data-testid="restore">Restore (publish again)</button>' : ''}
    </form>
    ${isPolicy && s.status === 'draft' ? '<p class="muted">Publishing creates version 1; everyone assigned must read and sign it.</p>' : ''}
    ${isPolicy && s.status === 'archived' ? '<p class="muted">Archived: it is no longer assigned, and it stays in everyone\'s history with their signatures.</p>' : ''}`;

  const unpublished = policy.hasUnpublishedChanges(ctx, s);
  const versions = isPolicy ? m.policyVersions(ctx, s.id) : [];
  const versionSection = !isPolicy ? '' : `
  <section class="card" data-testid="versions-section"><h2 style="margin-top:0">Policy versions</h2>
    ${s.version ? `<p>Current version: <strong data-testid="policy-version">Version ${s.version}</strong></p>` : '<p class="muted" data-testid="policy-version">Not published yet.</p>'}
    ${unpublished ? '<p class="flash" data-testid="policy-unpublished-changes">The steps below have changes that are not published yet. Learners read and sign the current version until you publish a new one.</p>' : ''}
    ${s.status === 'published' ? `<form method="post" action="${base}/versions" data-testid="publish-version-form">
      <label for="pv-note">Change note</label>
      <input type="text" id="pv-note" name="change_note" placeholder="What changed in this version?" data-testid="version-change-note">
      <label class="inline"><input type="checkbox" name="requires_resign" value="1" data-testid="field-requires-resign"> Requires re-signing (everyone assigned must sign again within ${s.due_days} days and is emailed)</label>
      <p class="muted">Leave it unticked for typo fixes: the version number goes up and existing signatures still count.</p>
      <p><button type="submit" data-testid="publish-version">Publish version ${(s.version || 0) + 1}</button></p>
    </form>` : ''}
    ${versions.length ? `<table class="stack" data-testid="versions-table"><thead><tr><th>Version</th><th>Published</th><th>Change note</th><th>Re-signing</th></tr></thead><tbody>
      ${versions.slice().reverse().map((v) => `<tr data-testid="version-row-${v.version}">
        <td data-label="Version"><a href="/subjects/${h(s.id)}/versions/${v.version}" data-testid="version-link-${v.version}">Version ${v.version}</a></td>
        <td data-label="Published">${h(fmtTimestamp(v.published_at, tz))}</td>
        <td data-label="Change note">${h(v.change_note)}</td>
        <td data-label="Re-signing">${v.requires_resign ? 'Required' : 'Not required'}</td></tr>`).join('')}
    </tbody></table>` : ''}
  </section>`;

  const questionFields = (q, n) => {
    const opts = q ? q.options : [];
    return `<label for="q-text-${n}">Question</label>
      <input type="text" id="q-text-${n}" name="text" value="${h(q ? q.text : '')}" required data-testid="question-text-${n}">
      ${[1, 2, 3, 4, 5].map((i) => `<div class="row" style="flex-wrap:nowrap;margin-top:.3rem">
        <label class="inline" title="Correct answer"><input type="radio" name="correct" value="${i}"${q && q.correct_option === i - 1 ? ' checked' : ''}${!q && i === 1 ? ' checked' : ''} data-testid="question-correct-${n}-${i}"> Correct</label>
        <input type="text" name="option_${i}" value="${h(opts[i - 1] || '')}" placeholder="Option ${i}${i > 2 ? ' (optional)' : ''}" aria-label="Option ${i}" data-testid="question-option-${n}-${i}"></div>`).join('')}`;
  };
  const quizSection = `
  <section class="card" data-testid="quiz-section"><h2 style="margin-top:0">Quiz (${questions.length} question${questions.length === 1 ? '' : 's'})</h2>
    ${questions.length ? `<form method="post" action="${base}/quiz" class="row" data-testid="pass-mark-form">
      <label for="pass-mark" style="margin:0">Pass mark (%)</label>
      <input type="number" id="pass-mark" name="pass_mark" value="${s.pass_mark == null ? '' : s.pass_mark}" min="0" max="100" style="max-width:7rem" data-testid="field-pass-mark">
      <button type="submit" class="small" data-testid="save-pass-mark">Save pass mark</button>
      <span class="muted">Blank: any finished attempt passes.</span></form>` : '<p class="muted">No quiz. Add a question to give this subject a quiz.</p>'}
    ${questions.map((q, i) => `<details class="card" data-testid="question-row-${i + 1}" data-question-id="${h(q.id)}">
      <summary>${i + 1}. ${h(q.text)} <span class="muted">(${q.options.length} options)</span></summary>
      <form method="post" action="${base}/questions/${h(q.id)}">${questionFields(q, i + 1)}
        <p><button type="submit" class="small" data-testid="save-question-${i + 1}">Save question</button></p></form>
      <form method="post" action="${base}/questions/${h(q.id)}/delete" onsubmit="return confirm('Delete this question? Earlier attempts keep their copy.')">
        <button class="small danger" data-testid="delete-question-${i + 1}">Delete question</button></form>
    </details>`).join('')}
    <form method="post" action="${base}/questions" class="card" data-testid="add-question-form"><strong>New question</strong>${questionFields(null, 'new')}
      <p><button type="submit" data-testid="add-question">Add question</button></p></form>
    <p class="muted">People who already passed keep their pass when you edit the quiz; new attempts use the new questions.</p>
  </section>`;

  const stepRows = steps.map((st, i) => `
    <div class="card" data-testid="step-row-${i + 1}" data-step-id="${h(st.id)}">
      <form method="post" action="${base}/steps/${h(st.id)}">
        <label for="st-title-${i}">Step ${i + 1} title</label>
        <input type="text" id="st-title-${i}" name="title" value="${h(st.title)}" required data-testid="step-title-${i + 1}">
        <label for="st-body-${i}">Body (Markdown)</label>
        <textarea id="st-body-${i}" name="body" data-testid="step-body-${i + 1}">${h(st.body)}</textarea>
        <p><button type="submit" class="small" data-testid="save-step-${i + 1}">Save step</button></p>
      </form>
      <div class="row">
        <form method="post" action="${base}/steps/${h(st.id)}/move"><input type="hidden" name="dir" value="up"><button class="small secondary" ${i === 0 ? 'disabled' : ''} data-testid="move-up-${i + 1}">Move up</button></form>
        <form method="post" action="${base}/steps/${h(st.id)}/move"><input type="hidden" name="dir" value="down"><button class="small secondary" ${i === steps.length - 1 ? 'disabled' : ''} data-testid="move-down-${i + 1}">Move down</button></form>
        <form method="post" action="${base}/steps/${h(st.id)}/delete" onsubmit="return confirm('Delete this step? Reads of it stay in history.')"><button class="small danger" data-testid="delete-step-${i + 1}">Delete</button></form>
        <form method="post" action="${base}/steps/${h(st.id)}/image" enctype="multipart/form-data" class="row">
          <input type="file" name="image" accept="image/png,image/jpeg,image/gif,image/webp" required data-testid="image-file-${i + 1}" aria-label="Image for step ${i + 1}">
          <button class="small secondary" data-testid="upload-image-${i + 1}">Add image</button>
        </form>
      </div>
    </div>`).join('');

  const addStep = `
    <form method="post" action="${base}/steps" class="card" data-testid="add-step-form">
      <label for="new-step-title">New step title</label>
      <input type="text" id="new-step-title" name="title" required data-testid="new-step-title">
      <label for="new-step-body">Body (Markdown; paste a YouTube, Vimeo or Loom link on its own line to embed a video)</label>
      <textarea id="new-step-body" name="body" data-testid="new-step-body"></textarea>
      <p><button type="submit" data-testid="add-step">Add step</button></p>
    </form>`;

  const assigneeRows = assignees.map((p) => {
    const k = slug(p.name);
    return `<tr data-testid="assignee-row-${k}" data-status="${h(p.progress.status)}">
      <td data-label="Person">${h(p.name)}${p.active ? '' : ' <span class="muted">(inactive)</span>'}</td>
      <td data-label="Via">${h(p.basis.length ? p.basis.join(', ') : 'Directly')}</td>
      <td data-label="Status">${statusBadge(p.progress.status, `assignee-status-${k}`)}</td>
      <td data-label="Read"><span data-testid="assignee-progress-${k}">${p.progress.percent}%</span></td>
      <td data-label="Due"><span data-testid="assignee-due-${k}">${h(fmtDate(p.due_on, today))}</span></td>
      <td>${p.basis.length ? '' : `<form method="post" action="${base}/people/${h(p.id)}/remove"><button class="small secondary" data-testid="unassign-${k}">Unassign</button></form>`}</td>
    </tr>`;
  }).join('');
  const unassigned = people.filter((p) => !assignees.some((a) => a.id === p.id));

  const body = `<p><a href="/editor">← Subjects</a> · <a href="/subjects/${h(s.id)}" data-testid="preview-link">Open in reader</a></p>
  <h1 data-testid="editor-title">${h(s.title)}</h1>
  <div class="row muted" style="margin-bottom:1rem">${statusBadge(s.status, 'editor-status')}
    <span>${h(isPolicy ? (s.version ? `Policy, version ${s.version}` : 'Policy, not yet published') : 'Process')}</span>
    <span>Owner: <span data-testid="editor-owner">${h(owner ? owner.name : '')}</span></span></div>

  <section class="card" data-testid="publish-section"><h2 style="margin-top:0">Status</h2>${statusForm}</section>

  <section class="card" data-testid="details-section"><h2 style="margin-top:0">Details</h2>
    <form method="post" action="${base}/details" data-testid="details-form">
      <label for="d-title">Title</label><input type="text" id="d-title" name="title" value="${h(s.title)}" required data-testid="field-title">
      <div class="grid2">
        <div><label for="d-due">Due days (days to complete after assignment)</label>
          <input type="number" id="d-due" name="due_days" value="${s.due_days}" min="0" max="365" data-testid="field-due-days"></div>
        <div><label for="d-verify">Verify every (days)</label>
          <input type="number" id="d-verify" name="verify_every_days" value="${s.verify_every_days}" min="1" max="3650" data-testid="field-verify-every"></div>
        ${me.is_admin ? `<div><label for="d-owner">Owner</label><select id="d-owner" name="owner_id" data-testid="field-owner">
          ${people.map((p) => `<option value="${h(p.id)}"${p.id === s.owner_id ? ' selected' : ''}>${h(p.name)}</option>`).join('')}</select></div>` : ''}
      </div>
      <label class="inline"><input type="checkbox" name="open_to_everyone" value="1"${s.open_to_everyone ? ' checked' : ''} data-testid="field-open-to-everyone"> Open to everyone (readable by all, assigned or not)</label>
      <p><button type="submit" data-testid="save-details">Save details</button></p>
    </form>
    ${me.is_admin && m.needsReview(ctx, s, today) ? `<p data-testid="needs-review"><span class="badge needs-review">Needs review</span> Review was due ${h(fmtDate(verifyDue, today))}. The owner is emailed weekly until it is verified.</p>` : ''}
    <p class="muted" data-testid="verification-info">Last verified: ${s.verified_at ? `${h(fmtTimestamp(s.verified_at, tz))}${verifier ? ` by ${h(verifier.name)}` : ''}; next review due ${h(fmtDate(verifyDue, today))}` : 'never'}.</p>
    ${s.status === 'published' ? `<form method="post" action="${base}/verify"><button class="secondary small" data-testid="mark-verified">Mark as verified today</button></form>` : ''}
  </section>
${versionSection}

  <section data-testid="steps-section"><h2>Steps (${steps.length})</h2>
    ${steps.length ? '' : '<p class="muted">No steps yet.</p>'}${stepRows}${addStep}
    ${!isPolicy && s.status === 'published' ? '<p class="muted">This subject is published: saved changes are live. Progress is never reset; steps you add count as unread for people who had not completed it.</p>' : ''}
    ${isPolicy && s.version ? '<p class="muted">Policy steps are a working copy: changes reach learners when you publish a new version above.</p>' : ''}
  </section>
${quizSection}

  <section class="card" data-testid="assignment-section"><h2 style="margin-top:0">Assignment</h2>
    <form method="post" action="${base}/roles" data-testid="roles-form">
      <label class="inline"><input type="checkbox" name="assign_to_all" value="1"${s.assign_to_all ? ' checked' : ''} data-testid="field-assign-to-all"> Everyone (every active person)</label>
      <div><strong>Roles</strong><br>
      ${roles.map((r) => `<label class="inline"><input type="checkbox" name="role_id" value="${h(r.id)}"${assignedRoles.has(r.id) ? ' checked' : ''} data-testid="role-checkbox-${slug(r.name)}"> ${h(r.name)}</label>`).join('') || '<span class="muted">No roles yet.</span>'}</div>
      <p><button type="submit" data-testid="save-roles">Save assignment</button></p>
      <p class="muted">Assigning a role assigns everyone with it now and anyone who gets it later. Removing a role or "Everyone" keeps existing assignments and progress; unassign people individually if needed.</p>
    </form>
    <form method="post" action="${base}/people/add" class="row" data-testid="add-person-form">
      <select name="person_id" style="flex:1" data-testid="add-person-select" aria-label="Person">${unassigned.map((p) => `<option value="${h(p.id)}">${h(p.name)}</option>`).join('')}</select>
      <button type="submit" ${unassigned.length ? '' : 'disabled'} data-testid="add-person">Assign person</button>
    </form>
    <h3>Assigned people and progress</h3>
    <table class="stack" data-testid="assignees-table"><thead><tr><th>Person</th><th>Via</th><th>Status</th><th>Read</th><th>Due</th><th></th></tr></thead>
    <tbody>${assigneeRows || '<tr><td colspan="6">Nobody is assigned yet.</td></tr>'}</tbody></table>
  </section>`;

  return layout(ctx, req, { title: `Edit ${s.title}`, body });
}

function saveDetails(ctx, req, res, { id }) {
  const me = req.person;
  const s = loadEditable(ctx, req, id);
  const title = String(req.form.get('title') || '').trim();
  if (!title) throw new HttpError(400, 'A title is required.');
  const dueDays = int(req.form.get('due_days'), { min: 0, max: 365, label: 'Due days' });
  const verifyEvery = int(req.form.get('verify_every_days'), { min: 1, max: 3650, label: 'Verify every' });
  const open = req.form.get('open_to_everyone') ? 1 : 0;
  let ownerId = s.owner_id;
  if (me.is_admin && req.form.get('owner_id')) {
    const owner = m.getPerson(ctx, req.form.get('owner_id'));
    if (!owner || !owner.active) throw new HttpError(400, 'Choose an active owner.');
    ownerId = owner.id;
  }
  tx(ctx.db, () => {
    ctx.db.prepare('UPDATE subject SET title = ?, due_days = ?, verify_every_days = ?, open_to_everyone = ?, owner_id = ? WHERE id = ?')
      .run(title, dueDays, verifyEvery, open, ownerId, s.id);
    m.logEvent(ctx, me.id, 'subject.updated', {
      subject_id: s.id,
      before: { title: s.title, due_days: s.due_days, verify_every_days: s.verify_every_days, open_to_everyone: s.open_to_everyone, owner_id: s.owner_id },
      after: { title, due_days: dueDays, verify_every_days: verifyEvery, open_to_everyone: open, owner_id: ownerId },
    });
  });
  redirect(res, withMsg(editorBase(s.id), 'Details saved.'));
}

function addStep(ctx, req, res, { id }) {
  const s = loadEditable(ctx, req, id);
  const title = String(req.form.get('title') || '').trim();
  if (!title) throw new HttpError(400, 'A step title is required.');
  const body = String(req.form.get('body') || '');
  const stepId = m.newId('st');
  tx(ctx.db, () => {
    const pos = ctx.db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM step WHERE subject_id = ?').get(s.id).p;
    ctx.db.prepare('INSERT INTO step (id, subject_id, position, title, body) VALUES (?, ?, ?, ?, ?)').run(stepId, s.id, pos, title, body);
    m.logEvent(ctx, req.person.id, 'step.added', { subject_id: s.id, step_id: stepId, title, position: pos });
  });
  redirect(res, withMsg(editorBase(s.id), 'Step added.'));
}

function loadStep(ctx, s, stepId) {
  const st = ctx.db.prepare('SELECT * FROM step WHERE id = ? AND subject_id = ?').get(stepId, s.id);
  if (!st) throw new HttpError(404, 'Step not found.');
  return st;
}

function updateStep(ctx, req, res, { id, stepId }) {
  const s = loadEditable(ctx, req, id);
  const st = loadStep(ctx, s, stepId);
  const title = String(req.form.get('title') || '').trim();
  if (!title) throw new HttpError(400, 'A step title is required.');
  const body = String(req.form.get('body') ?? st.body);
  tx(ctx.db, () => {
    ctx.db.prepare('UPDATE step SET title = ?, body = ? WHERE id = ?').run(title, body, st.id);
    m.logEvent(ctx, req.person.id, 'step.updated', { subject_id: s.id, step_id: st.id, before: { title: st.title, body: st.body }, after: { title, body } });
  });
  redirect(res, withMsg(editorBase(s.id), 'Step saved.'));
}

function renumber(ctx, subjectId) {
  const steps = m.stepsOf(ctx, subjectId);
  steps.forEach((st, i) => ctx.db.prepare('UPDATE step SET position = ? WHERE id = ?').run(i + 1, st.id));
}

function deleteStep(ctx, req, res, { id, stepId }) {
  const s = loadEditable(ctx, req, id);
  const st = loadStep(ctx, s, stepId);
  tx(ctx.db, () => {
    // Section 13: reads of a deleted step stay in step_read (append-only); progress uses the remaining steps.
    ctx.db.prepare('DELETE FROM step WHERE id = ?').run(st.id);
    renumber(ctx, s.id);
    m.logEvent(ctx, req.person.id, 'step.deleted', { subject_id: s.id, step_id: st.id, title: st.title, body: st.body, position: st.position });
  });
  redirect(res, withMsg(editorBase(s.id), 'Step deleted.'));
}

function moveStep(ctx, req, res, { id, stepId }) {
  const s = loadEditable(ctx, req, id);
  const st = loadStep(ctx, s, stepId);
  const steps = m.stepsOf(ctx, s.id);
  const i = steps.findIndex((x) => x.id === st.id);
  const j = req.form.get('dir') === 'up' ? i - 1 : i + 1;
  if (j >= 0 && j < steps.length) {
    tx(ctx.db, () => {
      ctx.db.prepare('UPDATE step SET position = ? WHERE id = ?').run(steps[j].position, st.id);
      ctx.db.prepare('UPDATE step SET position = ? WHERE id = ?').run(st.position, steps[j].id);
      m.logEvent(ctx, req.person.id, 'step.moved', { subject_id: s.id, step_id: st.id, from: i + 1, to: j + 1 });
    });
  }
  redirect(res, editorBase(s.id));
}

const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

function sniffImage(buf) {
  if (buf.length >= 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.slice(0, 6).toString('latin1'))) return 'gif';
  if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

function uploadImage(ctx, req, res, { id, stepId }) {
  const s = loadEditable(ctx, req, id);
  const st = loadStep(ctx, s, stepId);
  const file = (req.files || []).find((f) => f.name === 'image' && f.data.length);
  if (!file) throw new HttpError(400, 'Choose an image to upload.');
  const ext = sniffImage(file.data);
  if (!ext || (file.contentType && IMAGE_TYPES[file.contentType] === undefined)) throw new HttpError(400, 'Images must be PNG, JPEG, GIF or WebP.');
  fs.mkdirSync(ctx.uploadDir, { recursive: true });
  const name = `${crypto.randomUUID().replace(/-/g, '')}.${ext}`;
  fs.writeFileSync(path.join(ctx.uploadDir, name), file.data);
  const alt = path.basename(file.filename || 'image').replace(/\.[^.]+$/, '').replace(/[[\]()]/g, '').slice(0, 60) || 'image';
  const body = `${st.body.replace(/\s+$/, '')}\n\n![${alt}](/uploads/${name})\n`;
  tx(ctx.db, () => {
    ctx.db.prepare('UPDATE step SET body = ? WHERE id = ?').run(body, st.id);
    m.logEvent(ctx, req.person.id, 'step.image_added', { subject_id: s.id, step_id: st.id, file: name });
  });
  redirect(res, withMsg(editorBase(s.id), 'Image added to the step.'));
}

async function saveRoles(ctx, req, res, { id }) {
  const me = req.person;
  const s = loadEditable(ctx, req, id);
  const wanted = new Set(req.form.getAll('role_id'));
  const known = new Set(m.listRoles(ctx).map((r) => r.id));
  for (const rid of wanted) if (!known.has(rid)) throw new HttpError(400, 'Unknown role.');
  const current = new Set(m.roleAssignmentsOf(ctx, s.id).map((r) => r.id));
  const all = req.form.get('assign_to_all') ? 1 : 0;
  let added = 0;
  tx(ctx.db, () => {
    if (all !== s.assign_to_all) {
      ctx.db.prepare('UPDATE subject SET assign_to_all = ? WHERE id = ?').run(all, s.id);
      m.logEvent(ctx, me.id, 'subject.assign_to_all_changed', { subject_id: s.id, assign_to_all: all });
    }
    for (const rid of wanted) {
      if (!current.has(rid)) {
        ctx.db.prepare('INSERT INTO role_assignment (subject_id, role_id) VALUES (?, ?)').run(s.id, rid);
        m.logEvent(ctx, me.id, 'role_assignment.added', { subject_id: s.id, role_id: rid });
      }
    }
    for (const rid of current) {
      if (!wanted.has(rid)) {
        // R1: removing a role assignment does not delete anyone's assignment or progress.
        ctx.db.prepare('DELETE FROM role_assignment WHERE subject_id = ? AND role_id = ?').run(s.id, rid);
        m.logEvent(ctx, me.id, 'role_assignment.removed', { subject_id: s.id, role_id: rid });
      }
    }
    added = m.syncSubjectAssignments(ctx, s.id, me.id);
  });
  await outbox.flush(ctx);
  redirect(res, withMsg(editorBase(s.id), `Assignment saved${added ? `; ${added} ${added === 1 ? 'person' : 'people'} newly assigned` : ''}.`));
}

async function addPerson(ctx, req, res, { id }) {
  const s = loadEditable(ctx, req, id);
  const p = m.getPerson(ctx, req.form.get('person_id'));
  if (!p || !p.active) throw new HttpError(400, 'Choose an active person.');
  if (s.status === 'archived') throw new HttpError(400, 'Archived subjects cannot be assigned.');
  let ok = false;
  tx(ctx.db, () => { ok = m.ensureAssigned(ctx, s, p, req.person.id, 'person'); });
  await outbox.flush(ctx);
  redirect(res, withMsg(editorBase(s.id), ok ? `${p.name} assigned.` : `${p.name} is already assigned.`));
}

function removePerson(ctx, req, res, { id, personId }) {
  const s = loadEditable(ctx, req, id);
  const p = m.getPerson(ctx, personId);
  if (!p || !m.personAssignment(ctx, s.id, p.id)) throw new HttpError(404, 'That person is not assigned.');
  const basis = m.assignmentBasis(ctx, s, p.id);
  if (basis.length) {
    return redirect(res, withMsg(editorBase(s.id), `${p.name} is assigned through ${basis.join(', ')}; change that first.`, 'err'));
  }
  tx(ctx.db, () => {
    // Only the assignment row goes; reads, attempts and signatures stay (R9).
    ctx.db.prepare('DELETE FROM person_assignment WHERE subject_id = ? AND person_id = ?').run(s.id, p.id);
    m.logEvent(ctx, req.person.id, 'assignment.removed', { subject_id: s.id, person_id: p.id });
  });
  return redirect(res, withMsg(editorBase(s.id), `${p.name} unassigned. Their records stay.`));
}

async function changeStatus(ctx, req, res, { id }) {
  const me = req.person;
  const s = loadEditable(ctx, req, id);
  const action = req.form.get('action');
  const note = String(req.form.get('change_note') || '').trim();
  const now = clock.nowIso(ctx);
  let msg;
  if (action === 'publish' && s.status === 'draft' && s.kind === 'policy') {
    const r = policy.publishVersion(ctx, me.id, s.id, { changeNote: note, requiresResign: true });
    await outbox.flush(ctx);
    return redirect(res, withMsg(editorBase(s.id), `Published version ${r.version}.${r.emailed ? ` ${emailedText(r.emailed)}` : ''}`));
  }
  tx(ctx.db, () => {
    if (action === 'publish' && s.status === 'draft') {
      ctx.db.prepare("UPDATE subject SET status = 'published', verified_at = COALESCE(verified_at, ?), verified_by = COALESCE(verified_by, ?) WHERE id = ?")
        .run(now, me.id, s.id);
      m.logEvent(ctx, me.id, 'subject.published', { subject_id: s.id, change_note: note });
      // Due dates count from publishing for people who haven't started; everyone assigned is emailed.
      m.onFirstPublish(ctx, me.id, m.getSubject(ctx, s.id));
      m.syncSubjectAssignments(ctx, s.id, me.id);
      msg = 'Published.';
    } else if (action === 'archive' && s.status === 'published') {
      ctx.db.prepare("UPDATE subject SET status = 'archived' WHERE id = ?").run(s.id);
      m.logEvent(ctx, me.id, 'subject.archived', { subject_id: s.id });
      msg = 'Archived. It has left everyone\'s training; records stay.';
    } else if (action === 'restore' && s.status === 'archived') {
      ctx.db.prepare("UPDATE subject SET status = 'published' WHERE id = ?").run(s.id);
      m.logEvent(ctx, me.id, 'subject.restored', { subject_id: s.id });
      m.syncSubjectAssignments(ctx, s.id, me.id);
      msg = 'Restored and published.';
    } else {
      throw new HttpError(400, 'That status change is not possible.');
    }
  });
  await outbox.flush(ctx);
  return redirect(res, withMsg(editorBase(s.id), msg));
}

function emailedText(n) {
  return `${n} email${n === 1 ? '' : 's'} written to the outbox.`;
}

// Section 7: publish the next version of a policy, with a change note and optional re-signing.
async function publishVersion(ctx, req, res, { id }) {
  const s = loadEditable(ctx, req, id);
  if (s.kind !== 'policy') throw new HttpError(400, 'Only policies have versions.');
  if (s.status !== 'published') throw new HttpError(400, s.status === 'draft' ? 'Publish version 1 first.' : 'Restore the policy before publishing a new version.');
  const r = policy.publishVersion(ctx, req.person.id, s.id, {
    changeNote: req.form.get('change_note'), requiresResign: !!req.form.get('requires_resign'),
  });
  await outbox.flush(ctx);
  const what = req.form.get('requires_resign') ? 'Everyone assigned must sign again.' : 'Existing signatures still count.';
  return redirect(res, withMsg(editorBase(s.id), `Published version ${r.version}. ${what}${r.emailed ? ` ${emailedText(r.emailed)}` : ''}`));
}

// R3: quiz editing. Questions are edited in place; attempts keep their own copy of the questions.
function savePassMark(ctx, req, res, { id }) {
  const s = loadEditable(ctx, req, id);
  const raw = String(req.form.get('pass_mark') ?? '').trim();
  const passMark = raw === '' ? null : int(raw, { min: 0, max: 100, label: 'Pass mark' });
  tx(ctx.db, () => {
    ctx.db.prepare('UPDATE subject SET pass_mark = ? WHERE id = ?').run(passMark, s.id);
    m.logEvent(ctx, req.person.id, 'subject.pass_mark_changed', { subject_id: s.id, from: s.pass_mark, to: passMark });
  });
  redirect(res, withMsg(editorBase(s.id), passMark == null ? 'Pass mark removed: any finished attempt passes.' : `Pass mark set to ${passMark}%.`));
}

function addQuestion(ctx, req, res, { id }) {
  const s = loadEditable(ctx, req, id);
  const q = quiz.readQuestionForm(req.form);
  const qid = m.newId('q');
  tx(ctx.db, () => {
    const pos = ctx.db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM question WHERE subject_id = ?').get(s.id).p;
    ctx.db.prepare('INSERT INTO question (id, subject_id, position, text, options, correct_option) VALUES (?, ?, ?, ?, ?, ?)')
      .run(qid, s.id, pos, q.text, JSON.stringify(q.options), q.correct_option);
    m.logEvent(ctx, req.person.id, 'question.added', { subject_id: s.id, question_id: qid, ...q });
  });
  redirect(res, withMsg(editorBase(s.id), 'Question added.'));
}

function loadQuestion(ctx, s, qid) {
  const q = ctx.db.prepare('SELECT * FROM question WHERE id = ? AND subject_id = ?').get(qid, s.id);
  if (!q) throw new HttpError(404, 'Question not found.');
  return q;
}

function updateQuestion(ctx, req, res, { id, qid }) {
  const s = loadEditable(ctx, req, id);
  const before = loadQuestion(ctx, s, qid);
  const q = quiz.readQuestionForm(req.form);
  tx(ctx.db, () => {
    ctx.db.prepare('UPDATE question SET text = ?, options = ?, correct_option = ? WHERE id = ?')
      .run(q.text, JSON.stringify(q.options), q.correct_option, before.id);
    m.logEvent(ctx, req.person.id, 'question.updated', {
      subject_id: s.id, question_id: before.id,
      before: { text: before.text, options: JSON.parse(before.options), correct_option: before.correct_option }, after: q,
    });
  });
  redirect(res, withMsg(editorBase(s.id), 'Question saved.'));
}

function deleteQuestion(ctx, req, res, { id, qid }) {
  const s = loadEditable(ctx, req, id);
  const q = loadQuestion(ctx, s, qid);
  tx(ctx.db, () => {
    ctx.db.prepare('DELETE FROM question WHERE id = ?').run(q.id);
    ctx.db.prepare('SELECT id FROM question WHERE subject_id = ? ORDER BY position').all(s.id)
      .forEach((row, i) => ctx.db.prepare('UPDATE question SET position = ? WHERE id = ?').run(i + 1, row.id));
    m.logEvent(ctx, req.person.id, 'question.deleted', { subject_id: s.id, question_id: q.id, text: q.text, options: JSON.parse(q.options), correct_option: q.correct_option });
  });
  redirect(res, withMsg(editorBase(s.id), 'Question deleted.'));
}

function verify(ctx, req, res, { id }) {
  const s = loadEditable(ctx, req, id);
  if (s.status !== 'published') throw new HttpError(400, 'Only published subjects can be verified.');
  tx(ctx.db, () => {
    ctx.db.prepare('UPDATE subject SET verified_at = ?, verified_by = ? WHERE id = ?').run(clock.nowIso(ctx), req.person.id, s.id);
    m.logEvent(ctx, req.person.id, 'subject.verified', { subject_id: s.id });
  });
  redirect(res, withMsg(editorBase(s.id), 'Marked as verified.'));
}

function register(r) {
  r.get('/editor', listPage);
  r.post('/editor', createSubject);
  r.get('/editor/:id', editorPage);
  r.post('/editor/:id/details', saveDetails);
  r.post('/editor/:id/steps', addStep);
  r.post('/editor/:id/steps/:stepId', updateStep);
  r.post('/editor/:id/steps/:stepId/delete', deleteStep);
  r.post('/editor/:id/steps/:stepId/move', moveStep);
  r.post('/editor/:id/steps/:stepId/image', uploadImage);
  r.post('/editor/:id/roles', saveRoles);
  r.post('/editor/:id/people/add', addPerson);
  r.post('/editor/:id/people/:personId/remove', removePerson);
  r.post('/editor/:id/status', changeStatus);
  r.post('/editor/:id/verify', verify);
  r.post('/editor/:id/versions', publishVersion);
  r.post('/editor/:id/quiz', savePassMark);
  r.post('/editor/:id/questions', addQuestion);
  r.post('/editor/:id/questions/:qid', updateQuestion);
  r.post('/editor/:id/questions/:qid/delete', deleteQuestion);
}

module.exports = { register, NOT_OWNER };
