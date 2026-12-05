import { html, alertBox } from '../html.js';
import { HttpError } from '../errors.js';
import { layout, send, redirect } from '../app.js';
import { ROLES, ROLE_LABELS, KIND_LABELS, formatOffset } from '../rules.js';
import {
  listTemplates, getTemplate, createTemplate, updateTemplate, setTemplateActive,
  addTemplateTask, updateTemplateTask, deleteTemplateTask, moveTemplateTask,
} from '../services/templates.js';

const R6_NOTE = 'Changes apply to new onboardings only. Existing onboardings keep the tasks they were created with.';

function roleSelect(value) {
  return html`<select name="owner_role" required>
    ${ROLES.map((r) => html`<option value="${r}"${r === value ? html` selected` : ''}>${ROLE_LABELS[r]}</option>`)}
  </select>`;
}

function taskFields(v = {}) {
  return html`
    <label>Task title <input type="text" name="title" value="${v.title ?? ''}" maxlength="200"></label>
    <label>Owner role ${roleSelect(v.owner_role ?? 'manager')}</label>
    <label>Offset in days <input type="number" name="offset_days" value="${v.offset_days ?? '0'}" step="1">
      <span class="muted">0 is the start date, negative is before it; -60 to 120.</span></label>
    <label class="check"><input type="checkbox" name="is_check_in" value="1"${['1', 1, 'on', true].includes(v.is_check_in) ? html` checked` : ''}> Check-in (collects a private note when completed)</label>
    <label>Description (optional) <textarea name="description" rows="2" maxlength="1200">${v.description ?? ''}</textarea></label>`;
}

function tasksTable(t, { editable }) {
  if (!t.tasks.length) return html`<p class="muted">No tasks yet.</p>`;
  return html`<table>
    <thead><tr><th>#</th><th>Task</th><th>Role</th><th>Offset</th><th>Check-in</th>${editable ? html`<th>Actions</th>` : ''}</tr></thead>
    <tbody>${t.tasks.map((tt, i) => html`<tr>
      <td data-label="#">${tt.position}</td>
      <td data-label="Task">${tt.title}${tt.description ? html`<div class="muted">${tt.description}</div>` : ''}</td>
      <td data-label="Role">${ROLE_LABELS[tt.owner_role]}</td>
      <td data-label="Offset">${formatOffset(tt.offset_days)}</td>
      <td data-label="Check-in">${tt.is_check_in ? 'Check-in' : ''}</td>
      ${editable ? html`<td data-label="Actions" class="actions">
        <a href="/templates/${t.id}/tasks/${tt.id}">Edit</a>
        ${i > 0 ? html`<form method="post" action="/templates/${t.id}/tasks/${tt.id}/move"><input type="hidden" name="direction" value="up"><button class="link" type="submit">Up</button></form>` : ''}
        ${i < t.tasks.length - 1 ? html`<form method="post" action="/templates/${t.id}/tasks/${tt.id}/move"><input type="hidden" name="direction" value="down"><button class="link" type="submit">Down</button></form>` : ''}
        <form method="post" action="/templates/${t.id}/tasks/${tt.id}/delete"><button class="link" type="submit">Remove</button></form>
      </td>` : ''}
    </tr>`)}</tbody></table>`;
}

function templateCard(t) {
  return html`<section class="card" id="template-${t.id}">
    <h3>${t.name} <span class="tag">${KIND_LABELS[t.kind]}</span>${t.active ? '' : html`<span class="tag off">Inactive</span>`}
      <span class="tag">${t.tasks.length} task${t.tasks.length === 1 ? '' : 's'}</span></h3>
    ${tasksTable(t, { editable: false })}
    <a href="/templates/${t.id}">Edit ${t.name}</a>
  </section>`;
}

function renderList(ctx, { status = 200, errors, values = {} } = {}) {
  const templates = listTemplates(ctx.app.db);
  const base = templates.filter((t) => t.kind === 'base');
  const addOns = templates.filter((t) => t.kind === 'add_on');
  const body = html`<h1>Templates</h1>
    ${alertBox(errors)}
    <p class="muted">An onboarding uses one base template plus any add-ons. ${R6_NOTE}</p>
    <h2>Base templates</h2>
    ${base.length ? base.map(templateCard) : html`<p class="muted">No base templates.</p>`}
    <h2>Add-ons</h2>
    ${addOns.length ? addOns.map(templateCard) : html`<p class="muted">No add-ons.</p>`}
    <h2 id="new-template">New template</h2>
    <form method="post" action="/templates" class="stack card">
      <label>Name <input type="text" name="name" value="${values.name ?? ''}" maxlength="120"></label>
      <label>Kind <select name="kind">
        <option value="base"${values.kind === 'base' ? html` selected` : ''}>Base template</option>
        <option value="add_on"${values.kind !== 'base' ? html` selected` : ''}>Add-on</option>
      </select></label>
      <p class="muted">First task (required for a base template, optional for an add-on):</p>
      ${taskFields(values)}
      <button type="submit">Create template</button>
    </form>`;
  return send(ctx, status, layout(ctx, { title: 'Templates', body }));
}

function renderTemplate(ctx, { status = 200, errors, values, taskValues } = {}) {
  const t = getTemplate(ctx.app.db, ctx.params.id);
  const v = values ?? { name: t.name, kind: t.kind };
  const body = html`<p><a href="/templates">All templates</a></p>
    <h1>Template: ${t.name} <span class="tag">${KIND_LABELS[t.kind]}</span>${t.active ? '' : html`<span class="tag off">Inactive</span>`}</h1>
    ${alertBox(errors)}
    <p class="muted">${R6_NOTE}</p>
    <form method="post" action="/templates/${t.id}" class="stack card">
      <label>Name <input type="text" name="name" value="${v.name}" maxlength="120"></label>
      <label>Kind <select name="kind">
        <option value="base"${v.kind === 'base' ? html` selected` : ''}>Base template</option>
        <option value="add_on"${v.kind === 'add_on' ? html` selected` : ''}>Add-on</option>
      </select></label>
      <button type="submit">Save template</button>
    </form>
    <form method="post" action="/templates/${t.id}/${t.active ? 'deactivate' : 'activate'}">
      <button type="submit" class="${t.active ? 'danger' : 'secondary'}">${t.active ? 'Deactivate template' : 'Activate template'}</button>
      <span class="muted">${t.active ? 'Inactive templates cannot be picked for new onboardings.' : 'This template cannot be picked for new onboardings.'}</span>
    </form>
    <h2>Tasks</h2>
    ${tasksTable(t, { editable: true })}
    <h2 id="add-task">Add a task</h2>
    <form method="post" action="/templates/${t.id}/tasks" class="stack card">
      ${taskFields(taskValues ?? {})}
      <button type="submit">Add task</button>
    </form>`;
  return send(ctx, status, layout(ctx, { title: `Template: ${t.name}`, body }));
}

function renderTaskEdit(ctx, { status = 200, errors, values } = {}) {
  const t = getTemplate(ctx.app.db, ctx.params.id);
  const tt = t.tasks.find((x) => x.id === ctx.params.taskId);
  if (!tt) throw new HttpError(404, 'Not found');
  const body = html`<p><a href="/templates/${t.id}">Back to ${t.name}</a></p>
    <h1>Edit task in ${t.name}</h1>
    ${alertBox(errors)}
    <p class="muted">${R6_NOTE}</p>
    <form method="post" action="/templates/${t.id}/tasks/${tt.id}" class="stack card">
      ${taskFields(values ?? tt)}
      <button type="submit">Save task</button>
    </form>`;
  return send(ctx, status, layout(ctx, { title: 'Edit task', body }));
}

/** Run a mutation; on a validation error re-render the form with the message. */
function attempt(ctx, fn, onError) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof HttpError && (err.status === 422 || err.status === 400)) return onError(err);
    throw err;
  }
}

export function templateRoutes(app) {
  const { db } = app;
  const P = { peopleTeam: true };
  return [
    { method: 'GET', pattern: /^\/templates$/, ...P, handler: (ctx) => renderList(ctx) },
    { method: 'POST', pattern: /^\/templates$/, ...P, handler: (ctx) => attempt(ctx, () => {
      const id = createTemplate(db, ctx.form);
      return redirect(ctx, `/templates/${id}`, 'Template created.');
    }, (err) => renderList(ctx, { status: err.status, errors: err.messages, values: ctx.form })) },

    { method: 'GET', pattern: /^\/templates\/(?<id>[^/]+)$/, ...P, handler: (ctx) => renderTemplate(ctx) },
    { method: 'POST', pattern: /^\/templates\/(?<id>[^/]+)$/, ...P, handler: (ctx) => attempt(ctx, () => {
      updateTemplate(db, ctx.params.id, ctx.form);
      return redirect(ctx, `/templates/${ctx.params.id}`, 'Template saved.');
    }, (err) => renderTemplate(ctx, { status: err.status, errors: err.messages, values: ctx.form })) },
    { method: 'POST', pattern: /^\/templates\/(?<id>[^/]+)\/deactivate$/, ...P, handler: (ctx) => {
      setTemplateActive(db, ctx.params.id, false);
      return redirect(ctx, `/templates/${ctx.params.id}`, 'Template deactivated. Existing onboardings are unchanged.');
    } },
    { method: 'POST', pattern: /^\/templates\/(?<id>[^/]+)\/activate$/, ...P, handler: (ctx) => {
      setTemplateActive(db, ctx.params.id, true);
      return redirect(ctx, `/templates/${ctx.params.id}`, 'Template activated.');
    } },

    { method: 'POST', pattern: /^\/templates\/(?<id>[^/]+)\/tasks$/, ...P, handler: (ctx) => attempt(ctx, () => {
      addTemplateTask(db, ctx.params.id, ctx.form);
      return redirect(ctx, `/templates/${ctx.params.id}`, 'Task added.');
    }, (err) => renderTemplate(ctx, { status: err.status, errors: err.messages, taskValues: ctx.form })) },
    { method: 'GET', pattern: /^\/templates\/(?<id>[^/]+)\/tasks\/(?<taskId>[^/]+)$/, ...P, handler: (ctx) => renderTaskEdit(ctx) },
    { method: 'POST', pattern: /^\/templates\/(?<id>[^/]+)\/tasks\/(?<taskId>[^/]+)$/, ...P, handler: (ctx) => attempt(ctx, () => {
      updateTemplateTask(db, ctx.params.id, ctx.params.taskId, ctx.form);
      return redirect(ctx, `/templates/${ctx.params.id}`, 'Task saved.');
    }, (err) => renderTaskEdit(ctx, { status: err.status, errors: err.messages, values: ctx.form })) },
    { method: 'POST', pattern: /^\/templates\/(?<id>[^/]+)\/tasks\/(?<taskId>[^/]+)\/delete$/, ...P, handler: (ctx) => attempt(ctx, () => {
      deleteTemplateTask(db, ctx.params.id, ctx.params.taskId);
      return redirect(ctx, `/templates/${ctx.params.id}`, 'Task removed.');
    }, (err) => renderTemplate(ctx, { status: err.status, errors: err.messages })) },
    { method: 'POST', pattern: /^\/templates\/(?<id>[^/]+)\/tasks\/(?<taskId>[^/]+)\/move$/, ...P, handler: (ctx) => attempt(ctx, () => {
      moveTemplateTask(db, ctx.params.id, ctx.params.taskId, ctx.form.direction);
      return redirect(ctx, `/templates/${ctx.params.id}`);
    }, (err) => renderTemplate(ctx, { status: err.status, errors: err.messages })) },
  ];
}
