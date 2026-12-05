import { html, alertBox } from '../html.js';
import { HttpError } from '../errors.js';
import { getSettings } from '../db.js';
import { formatDate } from '../dates.js';
import { layout, send, redirect } from '../app.js';
import { openTasksOwnedBy } from '../rules.js';
import { listPeople, getPerson, createPerson, updatePerson, deactivatePerson, activatePerson } from '../services/people.js';
import { updateSettings } from '../services/settings.js';

function attempt(fn, onError) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof HttpError && (err.status === 422 || err.status === 400)) return onError(err);
    throw err;
  }
}

function personFields(db, v, selfId) {
  const managers = db.prepare('SELECT id, name, active FROM person WHERE id IS NOT ? ORDER BY name COLLATE NOCASE').all(selfId ?? null)
    .filter((m) => m.active || m.id === v.manager_id);
  const checked = ['1', 1, 'on', true].includes(v.is_people_team);
  return html`
    <label>Name <input type="text" name="name" value="${v.name ?? ''}" maxlength="120" required></label>
    <label>Email <input type="email" name="email" value="${v.email ?? ''}" required></label>
    <label>Title (optional) <input type="text" name="title" value="${v.title ?? ''}" maxlength="120"></label>
    <label>Manager <select name="manager_id">
      <option value="">No manager</option>
      ${managers.map((m) => html`<option value="${m.id}"${m.id === v.manager_id ? html` selected` : ''}>${m.name}${m.active ? '' : ' (inactive)'}</option>`)}
    </select></label>
    <label>Start date (new hires only) <input type="date" name="start_date" value="${v.start_date ?? ''}">
      <span class="muted">A new hire can sign in from this date.</span></label>
    <label class="check"><input type="checkbox" name="is_people_team" value="1"${checked ? html` checked` : ''}> People team (manages templates, people, settings and onboardings)</label>`;
}

function statusButton(p, returnTo) {
  return html`<form method="post" action="/admin/people/${p.id}/${p.active ? 'deactivate' : 'activate'}">
    <input type="hidden" name="return_to" value="${returnTo}">
    <button type="submit" class="${p.active ? 'danger' : 'secondary'}">${p.active ? 'Deactivate' : 'Activate'}</button>
  </form>`;
}

function renderPeople(ctx, { status = 200, errors, values } = {}) {
  const { db, clock } = ctx.app;
  const year = clock.today().slice(0, 4);
  const people = listPeople(db);
  const body = html`<h1>Admin: People</h1>
    ${alertBox(errors)}
    <table>
      <thead><tr><th>Name</th><th>Email</th><th>Title</th><th>Manager</th><th>People team</th><th>Start date</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>${people.map((p) => html`<tr id="person-${p.id}">
        <td data-label="Name"><a href="/admin/people/${p.id}">${p.name}</a></td>
        <td data-label="Email">${p.email}</td>
        <td data-label="Title">${p.title ?? ''}</td>
        <td data-label="Manager">${p.manager_name ?? ''}</td>
        <td data-label="People team">${p.is_people_team ? 'Yes' : ''}</td>
        <td data-label="Start date">${p.start_date ? formatDate(p.start_date, year) : ''}</td>
        <td data-label="Status">${p.active ? 'Active' : 'Inactive'}</td>
        <td data-label="Actions" class="actions"><a href="/admin/people/${p.id}">Edit</a> ${statusButton(p, 'list')}</td>
      </tr>`)}</tbody>
    </table>
    <h2 id="add-person">Add a person</h2>
    <form method="post" action="/admin/people" class="stack card">
      ${personFields(db, values ?? {}, null)}
      <button type="submit">Add person</button>
    </form>`;
  return send(ctx, status, layout(ctx, { title: 'Admin: People', body }));
}

function renderPerson(ctx, { status = 200, errors, values } = {}) {
  const { db, clock } = ctx.app;
  const p = getPerson(db, ctx.params.id);
  const year = clock.today().slice(0, 4);
  const open = openTasksOwnedBy(db, p.id);
  const body = html`<p><a href="/admin/people">All people</a></p>
    <h1>${p.name} ${p.active ? '' : html`<span class="tag off">Inactive</span>`}</h1>
    ${alertBox(errors)}
    <form method="post" action="/admin/people/${p.id}" class="stack card">
      ${personFields(db, values ?? p, p.id)}
      <button type="submit">Save person</button>
    </form>
    <section class="card">
      <h2>Status: ${p.active ? 'Active' : 'Inactive'}</h2>
      <p class="muted">${p.active ? 'Deactivated people cannot sign in or be given tasks. People who own open tasks must have them reassigned first.' : 'Activate to let them sign in again.'}</p>
      ${statusButton(p, 'person')}
    </section>
    <h2>Open tasks owned</h2>
    ${open.length ? html`<table><thead><tr><th>Task</th><th>New hire</th><th>Due date</th></tr></thead><tbody>
      ${open.map((t) => html`<tr><td data-label="Task">${t.title}</td><td data-label="New hire">${t.new_hire_name}</td><td data-label="Due date">${formatDate(t.due_date, year)}</td></tr>`)}
    </tbody></table>` : html`<p class="muted">None.</p>`}`;
  return send(ctx, status, layout(ctx, { title: p.name, body }));
}

function renderSettings(ctx, { status = 200, errors, values } = {}) {
  const { db } = ctx.app;
  const s = getSettings(db);
  const v = values ?? s;
  const active = db.prepare('SELECT id, name FROM person WHERE active = 1 ORDER BY name COLLATE NOCASE').all();
  const personSelect = (name, selected) => html`<select name="${name}" required>
    <option value="">Choose a person</option>
    ${active.map((p) => html`<option value="${p.id}"${p.id === selected ? html` selected` : ''}>${p.name}</option>`)}
  </select>`;
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const body = html`<h1>Admin: Settings</h1>
    ${alertBox(errors)}
    <form method="post" action="/admin/settings" class="stack card">
      <label>Company name <input type="text" name="company_name" value="${v.company_name ?? ''}" maxlength="120" required></label>
      <label>Team time zone <input type="text" name="time_zone" value="${v.time_zone ?? ''}" required>
        <span class="muted">An IANA name such as America/New_York. Due dates and start dates are calendar dates in this zone.</span></label>
      <label>IT owner (receives IT tasks) ${personSelect('it_owner_id', v.it_owner_id)}</label>
      <label>People owner (receives people-team tasks) ${personSelect('people_owner_id', v.people_owner_id)}</label>
      <label>Digest hour (team time) <select name="digest_hour">
        ${hours.map((h) => html`<option value="${h}"${String(h) === String(v.digest_hour) ? html` selected` : ''}>${String(h).padStart(2, '0')}:00</option>`)}
      </select></label>
      <p class="muted">Changing the IT owner or people owner applies to new onboardings; existing tasks keep their owner.</p>
      <button type="submit">Save settings</button>
    </form>`;
  return send(ctx, status, layout(ctx, { title: 'Admin: Settings', body }));
}

export function adminRoutes(app) {
  const { db } = app;
  const P = { peopleTeam: true };
  return [
    { method: 'GET', pattern: /^\/admin\/people$/, ...P, handler: (ctx) => renderPeople(ctx) },
    { method: 'POST', pattern: /^\/admin\/people$/, ...P, handler: (ctx) => attempt(() => {
      const id = createPerson(db, ctx.form);
      return redirect(ctx, '/admin/people', `Added ${getPerson(db, id).name}.`);
    }, (err) => renderPeople(ctx, { status: err.status, errors: err.messages, values: ctx.form })) },
    { method: 'GET', pattern: /^\/admin\/people\/(?<id>[^/]+)$/, ...P, handler: (ctx) => renderPerson(ctx) },
    { method: 'POST', pattern: /^\/admin\/people\/(?<id>[^/]+)$/, ...P, handler: (ctx) => attempt(() => {
      updatePerson(db, ctx.params.id, ctx.form, ctx.person);
      return redirect(ctx, `/admin/people/${ctx.params.id}`, 'Saved.');
    }, (err) => renderPerson(ctx, { status: err.status, errors: err.messages, values: ctx.form })) },
    { method: 'POST', pattern: /^\/admin\/people\/(?<id>[^/]+)\/deactivate$/, ...P, handler: (ctx) => attempt(() => {
      deactivatePerson(db, ctx.params.id, ctx.person);
      const p = getPerson(db, ctx.params.id);
      return redirect(ctx, ctx.form.return_to === 'person' ? `/admin/people/${p.id}` : '/admin/people', `${p.name} is now inactive.`);
    }, (err) => (ctx.form.return_to === 'person'
      ? renderPerson(ctx, { status: err.status, errors: err.messages })
      : renderPeople(ctx, { status: err.status, errors: err.messages }))) },
    { method: 'POST', pattern: /^\/admin\/people\/(?<id>[^/]+)\/activate$/, ...P, handler: (ctx) => {
      activatePerson(db, ctx.params.id);
      const p = getPerson(db, ctx.params.id);
      return redirect(ctx, ctx.form.return_to === 'person' ? `/admin/people/${p.id}` : '/admin/people', `${p.name} is active again.`);
    } },
    { method: 'GET', pattern: /^\/admin\/settings$/, ...P, handler: (ctx) => renderSettings(ctx) },
    { method: 'POST', pattern: /^\/admin\/settings$/, ...P, handler: (ctx) => attempt(() => {
      updateSettings(db, ctx.form);
      return redirect(ctx, '/admin/settings', 'Settings saved.');
    }, (err) => renderSettings(ctx, { status: err.status, errors: err.messages, values: ctx.form })) },
  ];
}
