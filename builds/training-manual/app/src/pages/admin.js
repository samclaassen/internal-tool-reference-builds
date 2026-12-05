'use strict';
// Screen 7 (admins): People and roles, Settings.
const m = require('../model');
const clock = require('../clock');
const outbox = require('../outbox');
const { tx } = require('../db');
const { HttpError, redirect, withMsg } = require('../http');
const { h, slug, statusBadge, layout, fmtDate } = require('../views');
const { isYmd, isValidTimeZone } = require('../dates');

function requireAdmin(req) {
  if (!req.person.is_admin) throw new HttpError(403, 'Only admins can do that.');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Validate and normalise the person form. Returns the fields plus the chosen role ids.
function readPersonForm(ctx, req, existing) {
  const name = m.normalizeName(req.form.get('name'));
  if (!name) throw new HttpError(400, 'A name is required.');
  const email = m.normalizeEmail(req.form.get('email'));
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (!email.endsWith('@' + ctx.emailDomain)) throw new HttpError(400, `Email must be a company address (@${ctx.emailDomain}).`);
  const clash = m.getPersonByEmail(ctx, email);
  if (clash && (!existing || clash.id !== existing.id)) throw new HttpError(400, `${email} already belongs to ${clash.name}.`);
  const startDate = String(req.form.get('start_date') || '').trim() || clock.today(ctx);
  if (!isYmd(startDate)) throw new HttpError(400, 'Start date must be a date.');
  let managerId = req.form.get('manager_id') || null;
  if (managerId) {
    const mgr = m.getPerson(ctx, managerId);
    if (!mgr) throw new HttpError(400, 'Unknown manager.');
    if (existing && mgr.id === existing.id) throw new HttpError(400, 'A person cannot manage themselves.');
    // No cycles: the chosen manager must not report (directly or indirectly) to this person.
    let cur = mgr;
    const seen = new Set();
    while (existing && cur && cur.manager_id && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.manager_id === existing.id) throw new HttpError(400, `${mgr.name} reports to ${existing.name}, so can't be their manager.`);
      cur = m.getPerson(ctx, cur.manager_id);
    }
  } else managerId = null;
  const roleIds = req.form.getAll('role_id');
  const known = new Set(m.listRoles(ctx).map((r) => r.id));
  for (const r of roleIds) if (!known.has(r)) throw new HttpError(400, 'Unknown role.');
  return {
    name, email, start_date: startDate, manager_id: managerId,
    is_admin: req.form.get('is_admin') ? 1 : 0,
    active: req.form.get('active') ? 1 : 0,
    roleIds: new Set(roleIds),
  };
}

function personFields(ctx, p, { isNew }) {
  const people = m.listPeople(ctx).filter((x) => !p || x.id !== p.id);
  const roles = m.listRoles(ctx);
  const mine = new Set(p ? m.rolesOfPerson(ctx, p.id).map((r) => r.id) : []);
  const pre = isNew ? 'np' : 'ep';
  return `<div class="grid2">
    <div><label for="${pre}-name">Name</label><input type="text" id="${pre}-name" name="name" value="${h(p ? p.name : '')}" required data-testid="person-name"></div>
    <div><label for="${pre}-email">Email</label><input type="email" id="${pre}-email" name="email" value="${h(p ? p.email : '')}" required placeholder="name@${h(ctx.emailDomain)}" data-testid="person-email"></div>
    <div><label for="${pre}-manager">Manager</label><select id="${pre}-manager" name="manager_id" data-testid="person-manager">
      <option value="">No manager</option>
      ${people.filter((x) => x.active).map((x) => `<option value="${h(x.id)}"${p && p.manager_id === x.id ? ' selected' : ''}>${h(x.name)}</option>`).join('')}</select></div>
    <div><label for="${pre}-start">Start date</label><input type="date" id="${pre}-start" name="start_date" value="${h(p ? p.start_date : clock.today(ctx))}" data-testid="person-start-date"></div>
  </div>
  <div style="margin-top:.6rem"><strong>Roles</strong><br>
    ${roles.map((r) => `<label class="inline"><input type="checkbox" name="role_id" value="${h(r.id)}"${mine.has(r.id) ? ' checked' : ''} data-testid="person-role-${slug(r.name)}"> ${h(r.name)}</label>`).join('') || '<span class="muted">No roles yet.</span>'}
  </div>
  <div style="margin-top:.4rem">
    <label class="inline"><input type="checkbox" name="is_admin" value="1"${p && p.is_admin ? ' checked' : ''} data-testid="person-is-admin"> Admin</label>
    <label class="inline"><input type="checkbox" name="active" value="1"${!p || p.active ? ' checked' : ''} data-testid="person-active"> Active</label>
  </div>`;
}

function peoplePage(ctx, req) {
  requireAdmin(req);
  const today = clock.today(ctx);
  const people = m.listPeople(ctx);
  const byId = new Map(people.map((p) => [p.id, p]));
  const roles = m.listRoles(ctx);
  const rows = people.map((p) => {
    const k = slug(p.name);
    const rs = m.rolesOfPerson(ctx, p.id).map((r) => r.name).join(', ');
    const mgr = p.manager_id ? byId.get(p.manager_id) : null;
    return `<tr data-testid="person-row-${k}" data-active="${p.active}">
      <td data-label="Name"><a href="/admin/people/${h(p.id)}" data-testid="edit-person-${k}">${h(p.name)}</a>${p.is_admin ? ' <span class="badge">Admin</span>' : ''}${p.active ? '' : ' <span class="badge archived">Inactive</span>'}</td>
      <td data-label="Email">${h(p.email)}</td>
      <td data-label="Roles" data-testid="person-roles-${k}">${h(rs)}</td>
      <td data-label="Manager">${h(mgr ? mgr.name : '')}</td>
      <td data-label="Started">${h(fmtDate(p.start_date, today))}</td></tr>`;
  }).join('');
  const roleRows = roles.map((r) => {
    const k = slug(r.name);
    const count = m.peopleWithRole(ctx, r.id).length;
    const subjects = m.listSubjects(ctx).filter((s) => m.roleAssignmentsOf(ctx, s.id).some((x) => x.id === r.id)).map((s) => s.title);
    return `<tr data-testid="role-row-${k}">
      <td data-label="Role"><form method="post" action="/admin/roles/${h(r.id)}" class="row">
        <input type="text" name="name" value="${h(r.name)}" required style="max-width:14rem" aria-label="Role name" data-testid="role-name-${k}">
        <button class="small secondary" data-testid="rename-role-${k}">Rename</button></form></td>
      <td data-label="People">${count}</td>
      <td data-label="Subjects">${h(subjects.join(', '))}</td>
      <td><form method="post" action="/admin/roles/${h(r.id)}/delete" onsubmit="return confirm('Delete the ${h(r.name)} role? Existing assignments and progress stay.')">
        <button class="small danger" data-testid="delete-role-${k}">Delete</button></form></td></tr>`;
  }).join('');
  return layout(ctx, req, {
    title: 'People & roles',
    body: `<h1>People &amp; roles</h1>
    <table class="stack" data-testid="people-table"><thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Manager</th><th>Started</th></tr></thead>
    <tbody>${rows}</tbody></table>
    <h2>Add a person</h2>
    <form method="post" action="/admin/people" class="card" data-testid="add-person-form">${personFields(ctx, null, { isNew: true })}
      <p><button type="submit" data-testid="add-person-submit">Add person</button></p></form>
    <h2>Roles</h2>
    <table class="stack" data-testid="roles-table"><thead><tr><th>Role</th><th>People</th><th>Assigned subjects</th><th></th></tr></thead>
    <tbody>${roleRows || '<tr><td colspan="4">No roles yet.</td></tr>'}</tbody></table>
    <form method="post" action="/admin/roles" class="card row" style="margin-top:1rem" data-testid="add-role-form">
      <input type="text" name="name" required placeholder="New role name" style="flex:1" aria-label="New role name" data-testid="new-role-name">
      <button type="submit" data-testid="add-role">Add role</button></form>`,
  });
}

function applyRoles(ctx, actorId, personId, wanted) {
  const current = new Set(m.rolesOfPerson(ctx, personId).map((r) => r.id));
  for (const rid of wanted) {
    if (!current.has(rid)) {
      ctx.db.prepare('INSERT INTO person_role (person_id, role_id) VALUES (?, ?)').run(personId, rid);
      m.logEvent(ctx, actorId, 'person_role.added', { person_id: personId, role_id: rid });
    }
  }
  for (const rid of current) {
    if (!wanted.has(rid)) {
      // Losing a role keeps existing assignments and progress (R1).
      ctx.db.prepare('DELETE FROM person_role WHERE person_id = ? AND role_id = ?').run(personId, rid);
      m.logEvent(ctx, actorId, 'person_role.removed', { person_id: personId, role_id: rid });
    }
  }
}

async function createPerson(ctx, req, res) {
  requireAdmin(req);
  const f = readPersonForm(ctx, req, null);
  const id = m.newId('p');
  let added = 0;
  tx(ctx.db, () => {
    ctx.db.prepare('INSERT INTO person (id, name, email, is_admin, manager_id, start_date, active) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, f.name, f.email, f.is_admin, f.manager_id, f.start_date, f.active);
    m.logEvent(ctx, req.person.id, 'person.created', { person_id: id, name: f.name, email: f.email, is_admin: f.is_admin, manager_id: f.manager_id, start_date: f.start_date, active: f.active });
    applyRoles(ctx, req.person.id, id, f.roleIds);
    added = m.syncPersonAssignments(ctx, id, req.person.id);
  });
  await outbox.flush(ctx);
  redirect(res, withMsg('/admin/people', `${f.name} added${added ? ` and assigned ${added} subject${added === 1 ? '' : 's'}` : ''}.`));
}

function personPage(ctx, req, res, { id }) {
  requireAdmin(req);
  const p = m.getPerson(ctx, id);
  if (!p) throw new HttpError(404, 'Person not found.');
  const today = clock.today(ctx);
  const { assigned } = m.myTraining(ctx, p.id);
  const rows = assigned.map((s) => {
    const k = slug(s.title);
    return `<tr data-testid="person-assignment-${k}" data-status="${h(s.progress.status)}">
      <td data-label="Subject">${h(s.title)}</td><td data-label="Status">${statusBadge(s.progress.status)}</td>
      <td data-label="Read">${s.progress.percent}%</td><td data-label="Due" data-testid="person-assignment-due-${k}">${h(fmtDate(s.due_on, today))}</td></tr>`;
  }).join('');
  return layout(ctx, req, {
    title: p.name,
    body: `<p><a href="/admin/people">← People &amp; roles</a></p>
    <h1 data-testid="person-title">${h(p.name)}</h1>
    <p><a href="/history/${h(p.id)}" data-testid="person-history-link">Training history (reads, quiz attempts, signatures)</a></p>
    <form method="post" action="/admin/people/${h(p.id)}" class="card" data-testid="edit-person-form">${personFields(ctx, p, { isNew: false })}
      <p><button type="submit" data-testid="save-person">Save</button></p>
      <p class="muted">Giving someone a role assigns its subjects with due dates from today (or their start date, if later). Deactivated people keep their records.</p>
    </form>
    <h2>Current training</h2>
    <table class="stack" data-testid="person-assignments"><thead><tr><th>Subject</th><th>Status</th><th>Read</th><th>Due</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="4">Nothing assigned.</td></tr>'}</tbody></table>`,
  });
}

async function updatePerson(ctx, req, res, { id }) {
  requireAdmin(req);
  const p = m.getPerson(ctx, id);
  if (!p) throw new HttpError(404, 'Person not found.');
  const f = readPersonForm(ctx, req, p);
  const otherAdmins = ctx.db.prepare('SELECT COUNT(*) AS n FROM person WHERE is_admin = 1 AND active = 1 AND id != ?').get(p.id).n;
  if ((!f.is_admin || !f.active) && p.is_admin && p.active && otherAdmins === 0) {
    throw new HttpError(400, 'There must be at least one active admin.');
  }
  let added = 0;
  tx(ctx.db, () => {
    ctx.db.prepare('UPDATE person SET name = ?, email = ?, is_admin = ?, manager_id = ?, start_date = ?, active = ? WHERE id = ?')
      .run(f.name, f.email, f.is_admin, f.manager_id, f.start_date, f.active, p.id);
    m.logEvent(ctx, req.person.id, 'person.updated', {
      person_id: p.id,
      before: { name: p.name, email: p.email, is_admin: p.is_admin, manager_id: p.manager_id, start_date: p.start_date, active: p.active },
      after: { name: f.name, email: f.email, is_admin: f.is_admin, manager_id: f.manager_id, start_date: f.start_date, active: f.active },
    });
    applyRoles(ctx, req.person.id, p.id, f.roleIds);
    added = m.syncPersonAssignments(ctx, p.id, req.person.id);
  });
  await outbox.flush(ctx);
  redirect(res, withMsg(`/admin/people/${encodeURIComponent(p.id)}`, `Saved${added ? `; ${added} subject${added === 1 ? '' : 's'} newly assigned` : ''}.`));
}

function createRole(ctx, req, res) {
  requireAdmin(req);
  const name = m.normalizeName(req.form.get('name'));
  if (!name) throw new HttpError(400, 'A role name is required.');
  if (ctx.db.prepare('SELECT 1 FROM role WHERE name = ?').get(name)) throw new HttpError(400, `A role called ${name} already exists.`);
  const id = m.newId('r');
  tx(ctx.db, () => {
    ctx.db.prepare('INSERT INTO role (id, name) VALUES (?, ?)').run(id, name);
    m.logEvent(ctx, req.person.id, 'role.created', { role_id: id, name });
  });
  redirect(res, withMsg('/admin/people', `Role ${name} added.`));
}

function renameRole(ctx, req, res, { id }) {
  requireAdmin(req);
  const role = ctx.db.prepare('SELECT * FROM role WHERE id = ?').get(id);
  if (!role) throw new HttpError(404, 'Role not found.');
  const name = m.normalizeName(req.form.get('name'));
  if (!name) throw new HttpError(400, 'A role name is required.');
  const clash = ctx.db.prepare('SELECT id FROM role WHERE name = ?').get(name);
  if (clash && clash.id !== role.id) throw new HttpError(400, `A role called ${name} already exists.`);
  tx(ctx.db, () => {
    ctx.db.prepare('UPDATE role SET name = ? WHERE id = ?').run(name, role.id);
    m.logEvent(ctx, req.person.id, 'role.renamed', { role_id: role.id, from: role.name, to: name });
  });
  redirect(res, withMsg('/admin/people', 'Role renamed.'));
}

function deleteRole(ctx, req, res, { id }) {
  requireAdmin(req);
  const role = ctx.db.prepare('SELECT * FROM role WHERE id = ?').get(id);
  if (!role) throw new HttpError(404, 'Role not found.');
  tx(ctx.db, () => {
    ctx.db.prepare('DELETE FROM person_role WHERE role_id = ?').run(role.id);
    ctx.db.prepare('DELETE FROM role_assignment WHERE role_id = ?').run(role.id);
    ctx.db.prepare('DELETE FROM role WHERE id = ?').run(role.id);
    m.logEvent(ctx, req.person.id, 'role.deleted', { role_id: role.id, name: role.name });
  });
  redirect(res, withMsg('/admin/people', `Role ${role.name} deleted; existing assignments and progress stay.`));
}

function settingsPage(ctx, req) {
  requireAdmin(req);
  const s = m.getSettings(ctx);
  return layout(ctx, req, {
    title: 'Settings',
    body: `<h1>Settings</h1>
    <form method="post" action="/admin/settings" class="card" data-testid="settings-form">
      <label for="company">Company name</label><input type="text" id="company" name="company_name" value="${h(s.company_name)}" required data-testid="settings-company">
      <label for="tz">Time zone (IANA, e.g. America/New_York)</label><input type="text" id="tz" name="time_zone" value="${h(s.time_zone)}" required data-testid="settings-time-zone">
      <div class="grid2">
        <div><label for="dsd">Due soon (days before the due date)</label><input type="number" id="dsd" name="due_soon_days" value="${s.due_soon_days}" min="0" max="60" data-testid="settings-due-soon"></div>
        <div><label for="vdd">Default verification period (days)</label><input type="number" id="vdd" name="verification_default_days" value="${s.verification_default_days}" min="1" max="3650" data-testid="settings-verification-default"></div>
      </div>
      <p><button type="submit" data-testid="save-settings">Save settings</button></p>
    </form>`,
  });
}

function saveSettings(ctx, req, res) {
  requireAdmin(req);
  const before = m.getSettings(ctx);
  const company = String(req.form.get('company_name') || '').trim();
  const tz = String(req.form.get('time_zone') || '').trim();
  const dueSoon = Number(req.form.get('due_soon_days'));
  const verifyDefault = Number(req.form.get('verification_default_days'));
  if (!company) throw new HttpError(400, 'A company name is required.');
  if (!isValidTimeZone(tz)) throw new HttpError(400, 'Unknown time zone.');
  if (!Number.isInteger(dueSoon) || dueSoon < 0 || dueSoon > 60) throw new HttpError(400, 'Due soon must be 0 to 60 days.');
  if (!Number.isInteger(verifyDefault) || verifyDefault < 1 || verifyDefault > 3650) throw new HttpError(400, 'Verification period must be 1 to 3650 days.');
  tx(ctx.db, () => {
    ctx.db.prepare('UPDATE settings SET company_name = ?, time_zone = ?, due_soon_days = ?, verification_default_days = ? WHERE id = 1')
      .run(company, tz, dueSoon, verifyDefault);
    m.logEvent(ctx, req.person.id, 'settings.updated', { before, after: { company_name: company, time_zone: tz, due_soon_days: dueSoon, verification_default_days: verifyDefault } });
  });
  redirect(res, withMsg('/admin/settings', 'Settings saved.'));
}

function register(r) {
  r.get('/admin/people', peoplePage);
  r.post('/admin/people', createPerson);
  r.get('/admin/people/:id', personPage);
  r.post('/admin/people/:id', updatePerson);
  r.post('/admin/roles', createRole);
  r.post('/admin/roles/:id', renameRole);
  r.post('/admin/roles/:id/delete', deleteRole);
  r.get('/admin/settings', settingsPage);
  r.post('/admin/settings', saveSettings);
}

module.exports = { register };
