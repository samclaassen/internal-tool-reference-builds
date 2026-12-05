'use strict';
// Server-rendered pages.
const { html, raw, layout } = require('./html');
const A = require('./admin');
const { WEEKDAYS, fmtDateShort, fmtDateLong, dateInZone } = require('./time');
const { fmtMoney, fmtHoursShort, fmtHours } = require('./format');
const { NOT_ADDED } = require('./auth');

/** Value for a form field: the submitted value when re-rendering after an error, else the stored one. */
function val(values, key, fallback) {
  if (values && values[key] !== undefined) return A.one(values[key]);
  return fallback == null ? '' : fallback;
}
function checked(values, key, fallback) {
  const on = values && values[key] !== undefined ? A.flag(values[key], 0) : fallback;
  return raw(on ? ' checked' : '');
}
function selected(a, b) { return raw(String(a) === String(b ?? '') ? ' selected' : ''); }
const centsToInput = (c) => (c == null ? '' : (c / 100).toFixed(2));
const minutesToHoursInput = (m) => (m == null ? '' : String(Number((m / 60).toFixed(2))));

// ---------- general ----------

function signinPage(ctx, { error } = {}) {
  const domain = ctx.cfg.companyDomain;
  const people = ctx.dev ? A.listPeople(ctx.db) : [];
  const body = html`<h1>Sign in</h1>
  <div class="card">
    <p>Sign in with your company Google account (<strong>@${domain}</strong>). Your email must belong to an active person in ${ctx.settings ? ctx.settings.company_name : 'the company'}.</p>
    ${ctx.cfg.trustedEmailHeader
      ? html`<p class="muted">Sign-in is handled by the platform's built-in auth. If you see this page, open the app through your company sign-in.</p>`
      : (ctx.dev ? '' : html`<p class="muted">No sign-in provider is configured on this server. Set TRUSTED_EMAIL_HEADER to the header your platform's auth uses for the verified email.</p>`)}
  </div>
  ${ctx.dev ? html`<div class="card">
    <h2>Development: sign in as</h2>
    <ul class="signin-list">
      ${people.map((p) => html`<li><form method="post" action="/dev/login"><input type="hidden" name="person_id" value="${p.id}">
        <button type="submit">${p.name}<br><span class="muted">${p.email}${p.is_admin ? ' · admin' : ''}${p.active ? '' : ' · inactive'}</span></button></form></li>`)}
    </ul>
    <h2>Development: sign in with a verified email</h2>
    <p class="muted">Simulates the email that Google sign-in returns. It goes through the same check as production.</p>
    <form method="post" action="/dev/login" class="grid">
      <label>Email<input type="email" name="email" required placeholder="name@${domain}"></label>
      <div><button type="submit">Continue</button></div>
    </form>
  </div>` : ''}`;
  return layout(ctx, { title: 'Sign in', body, error });
}

function deniedPage(ctx) {
  const body = html`<h1>Sign in</h1><div class="card"><p>${NOT_ADDED}</p>
    <form method="post" action="/signout"><button type="submit" class="secondary">Sign out</button></form></div>`;
  return layout(ctx, { title: 'Sign in', body, error: NOT_ADDED });
}

function forbiddenPage(ctx) {
  return layout(ctx, { title: 'Admin', body: html`<h1>Admin</h1><p><a href="/">Back to My week</a></p>`, error: 'Only admins can open this page.' });
}

function notFoundPage(ctx) {
  return layout(ctx, { title: 'Not found', body: html`<h1>Not found</h1><p><a href="/">Back to My week</a></p>` });
}

function messagePage(ctx, title, error) {
  return layout(ctx, { title, body: html`<h1>${title}</h1><p><a href="/">Back to My week</a></p>`, error });
}

// ---------- people ----------

function personFields(ctx, values, person) {
  const people = A.listPeople(ctx.db).filter((p) => (p.active || (person && p.id === person.manager_id)) && (!person || p.id !== person.id));
  const managerId = val(values, 'manager_id', person ? person.manager_id : '');
  return html`<div class="grid">
    <label>Name<input type="text" name="name" maxlength="80" required value="${val(values, 'name', person && person.name)}"></label>
    <label>Email<input type="email" name="email" required value="${val(values, 'email', person && person.email)}"></label>
    <label>Manager <span class="hint">(approves their timesheets)</span>
      <select name="manager_id"><option value="">No manager</option>
        ${people.map((p) => html`<option value="${p.id}"${selected(p.id, managerId)}>${p.name}${p.active ? '' : ' (inactive)'}</option>`)}
      </select></label>
    <label>Weekly capacity <span class="hint">(hours)</span>
      <input type="text" inputmode="decimal" name="capacity_hours" required value="${val(values, 'capacity_hours', person ? minutesToHoursInput(person.weekly_capacity_minutes) : '40')}"></label>
    <div>
      <input type="hidden" name="is_admin" value="0">
      <label class="check"><input type="checkbox" name="is_admin" value="1"${checked(values, 'is_admin', person ? person.is_admin : 0)}> Admin</label>
      <input type="hidden" name="active" value="0">
      <label class="check"><input type="checkbox" name="active" value="1"${checked(values, 'active', person ? person.active : 1)}> Active</label>
    </div>
  </div>`;
}

function peoplePage(ctx, { error, values } = {}) {
  const people = A.listPeople(ctx.db);
  const byId = new Map(people.map((p) => [p.id, p]));
  const body = html`<h1>Admin: People</h1>
  <table class="stack" aria-label="People"><thead><tr><th>Name</th><th>Email</th><th>Manager</th><th>Admin</th><th class="num">Capacity</th><th>Active</th><th></th></tr></thead><tbody>
  ${people.map((p) => html`<tr>
    <td data-label="Name"><strong>${p.name}</strong></td>
    <td data-label="Email">${p.email}</td>
    <td data-label="Manager">${p.manager_id ? byId.get(p.manager_id)?.name : html`<span class="muted">None</span>`}</td>
    <td data-label="Admin">${p.is_admin ? html`<span class="badge admin">Admin</span>` : 'No'}</td>
    <td data-label="Capacity" class="num">${fmtHoursShort(p.weekly_capacity_minutes)}</td>
    <td data-label="Active">${p.active ? 'Active' : html`<span class="badge off">Inactive</span>`}</td>
    <td><a href="/admin/people/${p.id}">Edit<span class="muted" style="position:absolute;left:-9999px"> ${p.name}</span></a></td>
  </tr>`)}
  </tbody></table>
  <h2>Add a person</h2>
  <form method="post" action="/admin/people" class="card">
    ${personFields(ctx, values, null)}
    <div class="actions"><button type="submit">Add person</button></div>
  </form>`;
  return layout(ctx, { title: 'Admin: People', body, error });
}

function personEditPage(ctx, person, { error, values } = {}) {
  const { waiting, owned } = A.deactivationBlockers(ctx.db, person.id);
  const reports = ctx.db.prepare('SELECT name FROM person WHERE manager_id = ? ORDER BY name').all(person.id);
  const others = A.listPeople(ctx.db).filter((p) => p.active && p.id !== person.id && !waiting.some((w) => w.person_id === p.id));
  const body = html`<p><a href="/admin/people">← Admin: People</a></p>
  <h1>Edit ${person.name}</h1>
  <form method="post" action="/admin/people/${person.id}" class="card">
    ${personFields(ctx, values, person)}
    <div class="actions"><button type="submit">Save person</button></div>
  </form>
  <p class="muted">Direct reports: ${reports.length ? reports.map((r) => r.name).join(', ') : 'none'}.</p>
  ${waiting.length || owned.length ? html`<h2>Reassign before deactivating</h2>
  <div class="card">
    ${waiting.length ? html`<p>Submitted timesheets waiting for ${person.name}'s approval:</p>
      <ul>${waiting.map((w) => html`<li>${w.name}, week of ${fmtDateShort(w.week_start)}</li>`)}</ul>
      <form method="post" action="/admin/people/${person.id}/reassign" class="grid">
        <label>Reassign these to
          <select name="new_approver_id" required><option value="">Choose a person</option>
            ${others.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></label>
        <div><button type="submit" class="secondary">Reassign approvals</button></div>
      </form>` : ''}
    ${owned.length ? html`<p>Owner of active projects (change the owner on each project):</p>
      <ul>${owned.map((p) => html`<li><a href="/admin/projects/${p.id}">${A.projectLabel(p)}</a></li>`)}</ul>` : ''}
  </div>` : ''}`;
  return layout(ctx, { title: `Edit ${person.name}`, body, error });
}

// ---------- clients and projects ----------

function projectFields(ctx, values, project) {
  const clients = A.listClients(ctx.db).filter((c) => !c.archived || (project && project.client_id === c.id));
  const owners = A.listPeople(ctx.db).filter((p) => p.active || (project && p.id === project.owner_id));
  const clientId = val(values, 'client_id', project ? project.client_id : '');
  const ownerId = val(values, 'owner_id', project ? project.owner_id : '');
  return html`<div class="grid">
    <label>Client<select name="client_id"><option value="">Internal (no client)</option>
      ${clients.map((c) => html`<option value="${c.id}"${selected(c.id, clientId)}>${c.name}${c.archived ? ' (archived)' : ''}</option>`)}</select></label>
    <label>Project name<input type="text" name="name" maxlength="80" required value="${val(values, 'name', project && project.name)}"></label>
    <label>Owner<select name="owner_id" required><option value="">Choose an owner</option>
      ${owners.map((p) => html`<option value="${p.id}"${selected(p.id, ownerId)}>${p.name}${p.active ? '' : ' (inactive)'}</option>`)}</select></label>
    <div><input type="hidden" name="billable" value="0">
      <label class="check"><input type="checkbox" name="billable" value="1" data-billable${checked(values, 'billable', project ? project.billable : 1)}> Billable</label></div>
    <label>Rate <span class="hint">($ per hour, required when billable)</span>
      <input type="text" inputmode="decimal" name="rate" data-rate placeholder="150.00" value="${val(values, 'rate', project ? centsToInput(project.rate_cents) : '')}"></label>
    <label>Budget <span class="hint">(hours; empty for no budget)</span>
      <input type="text" inputmode="decimal" name="budget_hours" placeholder="120" value="${val(values, 'budget_hours', project ? minutesToHoursInput(project.budget_minutes) : '')}"></label>
  </div>`;
}

const BILLABLE_JS = raw(`<script>
document.querySelectorAll('form').forEach(function(f){var b=f.querySelector('[data-billable]'),r=f.querySelector('[data-rate]');
if(!b||!r)return;function s(){r.disabled=!b.checked;r.closest('label').style.opacity=b.checked?1:.5}b.addEventListener('change',s);s();});
</script>`);

function projectRow(ctx, p) {
  const people = A.assignedPeople(ctx.db, p.id);
  return html`<tr>
    <td data-label="Project"><strong>${p.name}</strong>${p.archived ? html` <span class="badge off">Archived</span>` : ''}</td>
    <td data-label="Billing">${p.billable ? html`Billable · ${fmtMoney(p.rate_cents)}/h` : 'Non-billable'}</td>
    <td data-label="Budget">${p.budget_minutes == null ? html`<span class="muted">No budget</span>` : fmtHoursShort(p.budget_minutes)}</td>
    <td data-label="Owner">${p.owner_name}</td>
    <td data-label="Assigned">${people.length ? people.map((x) => x.name).join(', ') : html`<span class="muted">Nobody</span>`}</td>
    <td><a href="/admin/projects/${p.id}">Edit<span style="position:absolute;left:-9999px"> ${p.name}</span></a></td>
  </tr>`;
}

function projectTable(ctx, projects) {
  if (!projects.length) return html`<p class="muted">No projects yet.</p>`;
  return html`<table class="stack"><thead><tr><th>Project</th><th>Billing</th><th>Budget</th><th>Owner</th><th>Assigned</th><th></th></tr></thead>
    <tbody>${projects.map((p) => projectRow(ctx, p))}</tbody></table>`;
}

function clientsPage(ctx, { error, values, form } = {}) {
  const clients = A.listClients(ctx.db);
  const projects = A.listProjects(ctx.db);
  const active = A.listPeople(ctx.db).filter((p) => p.active);
  const assignValues = values && form === 'project' ? A.many(values.assign) : [];
  const internal = projects.filter((p) => !p.client_id);
  const body = html`<h1>Admin: Clients and projects</h1>
  ${clients.map((c) => html`<section class="client" aria-label="${c.name}">
    <h2>${c.name}${c.archived ? html` <span class="badge off">Archived</span>` : ''} <a href="/admin/clients/${c.id}" style="font-size:.9rem;font-weight:400">Edit client</a></h2>
    ${projectTable(ctx, projects.filter((p) => p.client_id === c.id))}
  </section>`)}
  <section class="client" aria-label="Internal">
    <h2>Internal <span class="muted" style="font-size:.9rem;font-weight:400">(no client)</span></h2>
    ${projectTable(ctx, internal)}
  </section>
  <h2 id="add-project">Add a project</h2>
  <form method="post" action="/admin/projects" class="card">
    ${projectFields(ctx, form === 'project' ? values : undefined, null)}
    <fieldset style="border:none;padding:0;margin:.75rem 0 0"><legend style="font-weight:600;font-size:.9rem">Assign people</legend>
      <div class="chips">${active.map((p) => html`<label class="check" style="min-height:36px"><input type="checkbox" name="assign" value="${p.id}"${raw(assignValues.includes(p.id) ? ' checked' : '')}> ${p.name}</label>`)}</div>
    </fieldset>
    <div class="actions"><button type="submit">Add project</button></div>
  </form>
  <h2 id="add-client">Add a client</h2>
  <form method="post" action="/admin/clients" class="card">
    <div class="grid"><label>Client name<input type="text" name="name" maxlength="80" required value="${form === 'client' ? val(values, 'name', '') : ''}"></label>
    <div><button type="submit">Add client</button></div></div>
  </form>
  ${BILLABLE_JS}`;
  return layout(ctx, { title: 'Admin: Clients and projects', body, error });
}

function clientEditPage(ctx, client, { error, values } = {}) {
  const projects = A.listProjects(ctx.db).filter((p) => p.client_id === client.id);
  const body = html`<p><a href="/admin/clients">← Admin: Clients and projects</a></p>
  <h1>Edit client ${client.name}</h1>
  <form method="post" action="/admin/clients/${client.id}" class="card">
    <div class="grid"><label>Client name<input type="text" name="name" maxlength="80" required value="${val(values, 'name', client.name)}"></label>
    <div><input type="hidden" name="archived" value="0">
      <label class="check"><input type="checkbox" name="archived" value="1"${checked(values, 'archived', client.archived)}> Archived <span class="muted">(its projects are hidden from pickers)</span></label></div></div>
    <div class="actions"><button type="submit">Save client</button></div>
  </form>
  <h2>Projects</h2>
  ${projectTable(ctx, projects)}`;
  return layout(ctx, { title: `Edit ${client.name}`, body, error });
}

function projectEditPage(ctx, project, { error, values } = {}) {
  const assigned = A.assignedPeople(ctx.db, project.id);
  const assignedIds = new Set(assigned.map((p) => p.id));
  const candidates = A.listPeople(ctx.db).filter((p) => p.active && !assignedIds.has(p.id));
  const tz = ctx.settings.time_zone;
  const used = A.usedMinutes(ctx.db, project.id);
  const warned = [project.warned_80_at && `80% warning sent ${fmtDateLong(dateInZone(Date.parse(project.warned_80_at), tz))}`,
    project.warned_100_at && `100% warning sent ${fmtDateLong(dateInZone(Date.parse(project.warned_100_at), tz))}`].filter(Boolean);
  const body = html`<p><a href="/admin/clients">← Admin: Clients and projects</a></p>
  <h1>Edit ${A.projectLabel(project)}</h1>
  <form method="post" action="/admin/projects/${project.id}" class="card">
    ${projectFields(ctx, values, project)}
    <div><input type="hidden" name="archived" value="0">
      <label class="check"><input type="checkbox" name="archived" value="1"${checked(values, 'archived', project.archived)}> Archived <span class="muted">(no new time; hours stay in reports)</span></label></div>
    <p class="muted">Submitted and approved: ${fmtHours(used)}${project.budget_minutes ? ` of ${fmtHoursShort(project.budget_minutes)}` : ''}.${warned.length ? ' ' + warned.join('; ') + '.' : ''}</p>
    <div class="actions"><button type="submit">Save project</button></div>
  </form>
  <h2>Assigned people</h2>
  <div class="card">
    ${assigned.length ? html`<div class="chips" aria-label="Assigned people">${assigned.map((p) => html`<span class="chip">${p.name}${p.active ? '' : ' (inactive)'}
      <form method="post" action="/admin/projects/${project.id}/assignments/${p.id}/delete"><button type="submit" aria-label="Remove ${p.name}">Remove</button></form></span>`)}</div>`
      : html`<p class="muted">Nobody is assigned.</p>`}
    ${candidates.length ? html`<form method="post" action="/admin/projects/${project.id}/assignments" class="grid" style="margin-top:1rem">
      <label>Assign a person<select name="person_id" required><option value="">Choose a person</option>
        ${candidates.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></label>
      <div><button type="submit">Assign</button></div></form>` : ''}
    <p class="muted">Only assigned people can log time to this project. Removing someone keeps the hours they already logged.</p>
  </div>
  ${BILLABLE_JS}`;
  return layout(ctx, { title: `Edit ${project.name}`, body, error });
}

// ---------- settings ----------

function settingsPage(ctx, { error, values } = {}) {
  const s = ctx.settings;
  const tz = val(values, 'time_zone', s.time_zone);
  const zones = Intl.supportedValuesOf('timeZone');
  if (!zones.includes(tz)) zones.unshift(tz);
  const weekday = val(values, 'reminder_weekday', s.reminder_weekday);
  const body = html`<h1>Admin: Settings</h1>
  <form method="post" action="/admin/settings" class="card">
    <div class="grid">
      <label>Company name<input type="text" name="company_name" maxlength="80" required value="${val(values, 'company_name', s.company_name)}"></label>
      <label>Team time zone <span class="hint">(weeks run Monday to Sunday here)</span>
        <select name="time_zone">${zones.map((z) => html`<option${selected(z, tz)}>${z}</option>`)}</select></label>
      <label>Reminder day<select name="reminder_weekday">${WEEKDAYS.map((d) => html`<option${selected(d, weekday)}>${d}</option>`)}</select></label>
      <label>Reminder time<input type="time" name="reminder_time" required value="${val(values, 'reminder_time', s.reminder_time)}"></label>
    </div>
    <div class="actions"><button type="submit">Save settings</button></div>
  </form>`;
  return layout(ctx, { title: 'Admin: Settings', body, error });
}

module.exports = {
  signinPage, deniedPage, forbiddenPage, notFoundPage, messagePage,
  peoplePage, personEditPage, clientsPage, clientEditPage, projectEditPage, settingsPage,
};
