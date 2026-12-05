// Page bodies. Each returns an html`` fragment that the router wraps in layout().

import { html, raw, flash, errorBox, checked, selected } from './html.js';
import { formatDateTime, formatLongDate, formatShortDate, formatTime, timeZoneList, zonedParts } from './dates.js';
import { LIMITS, STAGE_LABEL, TASK_STAGES } from './services.js';

// ------------------------------------------------------------------ sign-in

export function signInPage({ dev, google, activePeople, error, domain }) {
  return html`
  <h1>Sign in</h1>
  ${errorBox(error)}
  ${google
    ? html`<div class="card"><p>Sign in with your ${domain ? html`<strong>@${domain}</strong>` : ''} Google account.</p>
        <a class="button primary" href="/auth/google">Sign in with Google</a></div>`
    : dev
      ? ''
      : html`<div class="card"><p>Sign-in is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ALLOWED_EMAIL_DOMAIN and APP_BASE_URL.</p></div>`}
  ${dev
    ? html`<div class="card">
        <h2 style="margin-top:0"><span class="devtag">DEVELOPMENT</span> Sign in as</h2>
        <p class="muted">Active people only.</p>
        <form method="post" action="/dev/signin-as" class="people-pick">
          ${activePeople.map((p) => html`<button name="person_id" value="${p.id}">${p.name}<br><span class="muted">${p.title || ''}${p.is_admin ? ' · admin' : ''}</span></button>`)}
        </form>
        ${activePeople.length === 0 ? html`<p>No active people. Use "Reload seed data" below.</p>
          <form method="post" action="/dev/reseed"><button class="danger">Reload seed data</button></form>` : ''}
        <h3>Sign in with any email</h3>
        <p class="muted">Simulates the email an identity provider would return.</p>
        <form method="post" action="/dev/signin-email" class="row">
          <div><label for="dev-email">Email</label><input type="email" id="dev-email" name="email" required></div>
          <div><button>Sign in</button></div>
        </form>
      </div>`
    : ''}`;
}

export function notAddedPage({ email }) {
  return html`
  <h1>Ask an admin to add you.</h1>
  <p>You signed in as <strong>${email}</strong>, but that email does not match an active person on this team.</p>
  <form method="post" action="/signout"><button>Sign out</button></form>`;
}

export function adminsOnlyPage() {
  return html`<h1>Admins only.</h1><p>Only admins can open this page. <a href="/">Go home</a></p>`;
}

export function notFoundPage() {
  return html`<h1>Not found</h1><p><a href="/">Go home</a></p>`;
}

// ------------------------------------------------------------------ Admin: People

function yesNo(b) {
  return b ? 'Yes' : 'No';
}

export function peopleListPage({ people, workload, user, msg, error, activePeople = [] }) {
  return html`
  ${flash(msg)}${errorBox(error)}
  <h1>People</h1>
  <p class="actions"><a class="button primary" href="/admin/people/new">Add person</a></p>
  <p class="muted">Someone who owns open tasks, or a project that is active or on hold, can't be deactivated. Use “Reassign all to…” to move their work first.</p>
  <div class="tablewrap"><table id="people-table">
    <thead><tr><th>Name</th><th>Email</th><th>Title</th><th>Admin</th><th>Active</th><th>Open tasks owned</th><th>Projects owned</th><th>Actions</th></tr></thead>
    <tbody>
    ${people.map((p) => {
      const w = workload.get(p.id);
      return html`<tr data-person="${p.email}">
        <td>${p.name}</td>
        <td>${p.email}</td>
        <td>${p.title || ''}</td>
        <td>${yesNo(p.is_admin)}</td>
        <td>${p.active ? 'Active' : html`<span class="tag inactive">Inactive</span>`}</td>
        <td>${w.openTasks}</td>
        <td>${w.projects}</td>
        <td><div class="actions">
          <a class="button small" href="/admin/people/${p.id}/edit">Edit</a>
          ${p.active
            ? p.id === user.id
              ? ''
              : html`<form method="post" action="/admin/people/${p.id}/deactivate" class="inline"><button class="small danger">Deactivate</button></form>`
            : html`<form method="post" action="/admin/people/${p.id}/activate" class="inline"><button class="small">Reactivate</button></form>`}
        </div>
        ${w.openTasks || w.projects ? html`<details class="reassign"><summary class="button small">Reassign all to…</summary>
          <form method="post" action="/admin/people/${p.id}/reassign" class="row">
            <div><label for="ra-${p.id}">Move ${p.name}'s open tasks and projects to</label>
              <select id="ra-${p.id}" name="to_person_id" required>
                <option value="">Choose…</option>
                ${activePeople.filter((x) => x.id !== p.id).map((x) => html`<option value="${x.id}">${x.name}</option>`)}
              </select></div>
            <div><button class="small primary">Reassign all</button></div>
          </form></details>` : ''}
        </td>
      </tr>`;
    })}
    </tbody>
  </table></div>`;
}

export function personFormPage({ person, values, error, isNew }) {
  const v = values || person || {};
  const action = isNew ? '/admin/people' : `/admin/people/${person.id}`;
  return html`
  <p><a href="/admin/people">← People</a></p>
  <h1>${isNew ? 'Add person' : `Edit ${person.name}`}</h1>
  ${errorBox(error)}
  <form method="post" action="${action}" class="card">
    <label for="name">Name</label>
    <input type="text" id="name" name="name" value="${v.name || ''}" required maxlength="${LIMITS.personName}">
    <label for="email">Email</label>
    <input type="email" id="email" name="email" value="${v.email || ''}" required>
    <label for="title">Title <span class="muted">(optional)</span></label>
    <input type="text" id="title" name="title" value="${v.title || ''}" maxlength="${LIMITS.personTitle}" placeholder="e.g. Customer success lead">
    <label class="check"><input type="checkbox" name="is_admin" value="1" ${checked(v.is_admin === 1 || v.is_admin === true || v.is_admin === '1' || v.is_admin === 'on')}> Admin</label>
    ${!isNew ? html`<p class="muted">Status: ${person.active ? 'Active' : 'Inactive'}. Use Deactivate or Reactivate on the People list.</p>` : ''}
    <p class="actions"><button class="primary">${isNew ? 'Add person' : 'Save'}</button> <a href="/admin/people">Cancel</a></p>
  </form>`;
}

// ------------------------------------------------------------------ Admin: Templates

export function statusTag(st) {
  return html`<span class="tag ${st.status}">${st.label}</span>${st.status === 'inactive' && st.incompleteLabel ? html` <span class="tag incomplete">${st.incompleteLabel}</span>` : ''}`;
}

export function templateListPage({ templates, msg, error }) {
  return html`
  ${flash(msg)}${errorBox(error)}
  <h1>Templates</h1>
  <p class="note">Changes apply to new projects only.</p>
  <p class="actions"><a class="button primary" href="/admin/templates/new">New template</a></p>
  <div class="tablewrap"><table id="templates-table">
    <thead><tr><th>Name</th><th>Kickoff</th><th>Setup</th><th>Training</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody>
    ${templates.length === 0 ? html`<tr><td colspan="6">No templates yet.</td></tr>` : ''}
    ${templates.map(({ template: t, status: st, inactiveOwners = [] }) => html`<tr data-template="${t.name}">
      <td><a href="/admin/templates/${t.id}">${t.name}</a>${t.description ? html`<div class="task-meta">${t.description}</div>` : ''}
        ${inactiveOwners.map((o) => html`<div class="warn inactive-owner">Warning: ${o.name} is inactive; “${o.title}” will go to the project owner.</div>`)}</td>
      <td>${st.counts.kickoff}</td><td>${st.counts.setup}</td><td>${st.counts.training}</td>
      <td class="template-status">${statusTag(st)}</td>
      <td><div class="actions">
        <a class="button small" href="/admin/templates/${t.id}">Edit</a>
        <form method="post" action="/admin/templates/${t.id}/${t.active ? 'deactivate' : 'activate'}" class="inline">
          <button class="small ${t.active ? 'danger' : ''}">${t.active ? 'Deactivate' : 'Activate'}</button>
        </form>
      </div></td>
    </tr>`)}
    </tbody>
  </table></div>`;
}

export function newTemplatePage({ values, error }) {
  const v = values || { active: '1' };
  return html`
  <p><a href="/admin/templates">← Templates</a></p>
  <h1>New template</h1>
  <p class="note">Changes apply to new projects only.</p>
  ${errorBox(error)}
  <form method="post" action="/admin/templates" class="card">
    ${templateDetailFields(v)}
    <p class="actions"><button class="primary">Create template</button> <a href="/admin/templates">Cancel</a></p>
  </form>`;
}

function templateDetailFields(v) {
  const active = v.active === undefined ? true : v.active === 1 || v.active === '1' || v.active === 'on' || v.active === true;
  return html`
    <label for="tpl-name">Name</label>
    <input type="text" id="tpl-name" name="name" value="${v.name || ''}" required maxlength="${LIMITS.templateName}">
    <label for="tpl-description">Description <span class="muted">(optional, up to ${LIMITS.templateDescription} characters)</span></label>
    <textarea id="tpl-description" name="description" maxlength="${LIMITS.templateDescription}">${v.description || ''}</textarea>
    <input type="hidden" name="active" value="0">
    <label class="check"><input type="checkbox" name="active" value="1" ${checked(active)}> Active (inactive templates are hidden from New project)</label>`;
}

function ownerOptions(activePeople, currentId, allPeople) {
  const current = currentId ? allPeople.find((p) => p.id === currentId) : null;
  return html`
    <option value="">Project owner</option>
    ${activePeople.map((p) => html`<option value="${p.id}" ${selected(p.id === currentId)}>${p.name}</option>`)}
    ${current && !current.active ? html`<option value="${current.id}" selected>${current.name} (inactive)</option>` : ''}`;
}

function taskFields({ v, activePeople, allPeople, idPrefix, showStage }) {
  const internal = v.internal !== undefined
    ? v.internal === '1' || v.internal === 'on' || v.internal === true
    : v.visible_to_client !== undefined ? !(v.visible_to_client === 1 || v.visible_to_client === true || v.visible_to_client === '1') : false;
  return html`
    ${showStage
      ? html`<label for="${idPrefix}-stage">Stage</label>
        <select id="${idPrefix}-stage" name="stage">${TASK_STAGES.map((s) => html`<option value="${s}" ${selected(v.stage === s)}>${STAGE_LABEL[s]}</option>`)}</select>`
      : html`<input type="hidden" name="stage" value="${v.stage}">`}
    <div class="row">
      <div style="flex:3 1 260px"><label for="${idPrefix}-title">Title</label>
        <input type="text" id="${idPrefix}-title" name="title" value="${v.title || ''}" required maxlength="${LIMITS.taskTitle}"></div>
      <div><label for="${idPrefix}-owner">Default owner</label>
        <select id="${idPrefix}-owner" name="default_owner_id" class="owner-picker">${ownerOptions(activePeople, v.default_owner_id || '', allPeople)}</select></div>
      <div style="flex:0 1 140px"><label for="${idPrefix}-offset">Offset days</label>
        <input type="number" id="${idPrefix}-offset" name="offset_days" value="${v.offset_days ?? ''}" required min="${LIMITS.offsetMin}" max="${LIMITS.offsetMax}" step="1" inputmode="numeric"></div>
    </div>
    <input type="hidden" name="internal" value="0">
    <label class="check"><input type="checkbox" name="internal" value="1" ${checked(internal)}> Internal (hidden from the client)</label>
    <label for="${idPrefix}-description">Description <span class="muted">(optional)</span></label>
    <textarea id="${idPrefix}-description" name="description" maxlength="${LIMITS.taskDescription}">${v.description || ''}</textarea>`;
}

export function templateEditorPage({
  template, status, tasks, example, today, activePeople, allPeople, msg, error, errorStage, values,
}) {
  const people = new Map(allPeople.map((p) => [p.id, p]));
  const detailValues = values && values._form === 'details' ? values : template;
  return html`
  <p><a href="/admin/templates">← Templates</a></p>
  <p class="note"><strong>Changes apply to new projects only.</strong> Existing projects keep the tasks they copied.</p>
  ${flash(msg)}
  <h1>${template.name} ${statusTag(status)}</h1>
  ${error && !errorStage ? errorBox(error) : ''}
  <form method="post" action="/admin/templates/${template.id}" class="card" id="template-details">
    <input type="hidden" name="_form" value="details">
    ${templateDetailFields(detailValues)}
    <p class="actions"><button class="primary">Save template</button></p>
  </form>

  <h2>Tasks</h2>
  ${TASK_STAGES.map((stage) => {
    const list = tasks.filter((t) => t.stage === stage);
    const addValues = values && values._form === 'add' && values.stage === stage ? values : { stage, offset_days: '' };
    return html`<section class="card" id="stage-${stage}">
      <h3 style="margin-top:0">${STAGE_LABEL[stage]} <span class="muted">(${list.length} ${list.length === 1 ? 'task' : 'tasks'})</span></h3>
      ${list.length === 0 ? html`<p class="warn">No ${STAGE_LABEL[stage]} tasks yet.</p>` : ''}
      <ul class="task-list">
      ${list.map((t, i) => {
        const owner = t.default_owner_id ? people.get(t.default_owner_id) : null;
        return html`<li data-task="${t.title}">
          <div><strong>${t.title}</strong> ${t.visible_to_client ? '' : html`<span class="tag internal">Internal</span>`}</div>
          <div class="task-meta">Default owner: <span class="default-owner">${owner ? owner.name : 'Project owner'}</span>${owner && !owner.active ? ' (inactive)' : ''} · Offset: <span class="offset">${t.offset_days}</span> ${t.offset_days === 1 ? 'day' : 'days'}</div>
          ${owner && !owner.active ? html`<p class="warn inactive-owner" role="note"><strong>Warning: ${owner.name} is inactive.</strong> New projects give this task to their project owner. Choose an active default owner to change that.</p>` : ''}
          ${t.description ? html`<div class="task-meta">${t.description}</div>` : ''}
          <div class="actions" style="margin-top:6px">
            <a class="button small" href="/admin/templates/${template.id}/tasks/${t.id}/edit">Edit</a>
            <form method="post" action="/admin/templates/${template.id}/tasks/${t.id}/move" class="inline"><input type="hidden" name="direction" value="up"><button class="small" ${i === 0 ? raw('disabled') : ''} aria-label="Move ${t.title} up">Move up</button></form>
            <form method="post" action="/admin/templates/${template.id}/tasks/${t.id}/move" class="inline"><input type="hidden" name="direction" value="down"><button class="small" ${i === list.length - 1 ? raw('disabled') : ''} aria-label="Move ${t.title} down">Move down</button></form>
            <form method="post" action="/admin/templates/${template.id}/tasks/${t.id}/remove" class="inline" onsubmit="return confirm('Remove this task from the template? Existing projects keep their copy.')"><button class="small danger">Remove</button></form>
          </div>
        </li>`;
      })}
      </ul>
      <details ${error && errorStage === stage ? raw('open') : ''}>
        <summary>Add a ${STAGE_LABEL[stage]} task</summary>
        ${error && errorStage === stage ? errorBox(error) : ''}
        <form method="post" action="/admin/templates/${template.id}/tasks">
          <input type="hidden" name="_form" value="add">
          ${taskFields({ v: addValues, activePeople, allPeople, idPrefix: `add-${stage}`, showStage: false })}
          <p class="actions"><button class="primary">Add task</button></p>
        </form>
      </details>
    </section>`;
  })}

  <h2>Live example</h2>
  <div class="card" id="live-example">
    ${example.length === 0
      ? html`<p class="muted">Add tasks to see an example.</p>`
      : html`<p>A project starting today (${formatShortDate(today)}) gets:</p>
        <ul class="example">
          ${example.map((e) => html`<li data-due="${e.due_date}">${e.title} (${e.ownerName || 'project owner'}), due ${e.dueLabel}${e.internal ? html` <span class="tag internal">Internal</span>` : ''} <span class="muted">· ${STAGE_LABEL[e.stage]}</span></li>`)}
        </ul>`}
  </div>`;
}

export function templateTaskEditPage({ template, task, values, error, activePeople, allPeople }) {
  const v = values || task;
  return html`
  <p><a href="/admin/templates/${template.id}">← ${template.name}</a></p>
  <p class="note">Changes apply to new projects only.</p>
  <h1>Edit task</h1>
  ${errorBox(error)}
  <form method="post" action="/admin/templates/${template.id}/tasks/${task.id}" class="card">
    ${taskFields({ v, activePeople, allPeople, idPrefix: 'edit', showStage: true })}
    <p class="muted">Moving a task to another stage places it at the end of that stage.</p>
    <p class="actions"><button class="primary">Save task</button> <a href="/admin/templates/${template.id}">Cancel</a></p>
  </form>`;
}

// ------------------------------------------------------------------ Admin: Settings

export function settingsPage({ settings, values, error, msg, dev, clock, today }) {
  const v = values || settings;
  const tz = settings.time_zone;
  const now = clock.now();
  const p = zonedParts(now, tz);
  const offsetH = clock.offsetMs() / 3600000;
  const zones = timeZoneList();
  return html`
  ${flash(msg)}
  <h1>Settings</h1>
  ${errorBox(error)}
  <form method="post" action="/admin/settings" class="card">
    <label for="company_name">Company name <span class="muted">(shown on the client progress page)</span></label>
    <input type="text" id="company_name" name="company_name" value="${v.company_name || ''}" required maxlength="${LIMITS.companyName}">
    <label for="time_zone">Team time zone <span class="muted">(decides what "today" is)</span></label>
    <select id="time_zone" name="time_zone">
      ${zones.map((z) => html`<option value="${z}" ${selected(z === v.time_zone)}>${z}</option>`)}
    </select>
    <p class="muted">Today in this time zone: ${formatLongDate(today)}.</p>
    <p class="actions"><button class="primary">Save settings</button></p>
  </form>
  ${dev
    ? html`<section class="card" id="dev">
      <h2 style="margin-top:0"><span class="devtag">DEVELOPMENT</span> Clock</h2>
      <p>App now: <strong id="app-now">${formatLongDate(p.date)} · ${formatTime(now, tz)}</strong> (${tz})
        ${clock.isMoved()
          ? html`<br><span class="clockmoved">Moved ${offsetH >= 0 ? '+' : '−'}${formatOffset(Math.abs(clock.offsetMs()))} from real time</span>`
          : html`<br><span class="muted">Following real time.</span>`}</p>
      <form method="post" action="/dev/clock" class="actions">
        <button name="action" value="back-day">− 1 day</button>
        <button name="action" value="forward-day">+ 1 day</button>
        <button name="action" value="back-hour">− 1 hour</button>
        <button name="action" value="forward-hour">+ 1 hour</button>
        <button name="action" value="reset" ${clock.isMoved() ? '' : raw('disabled')}>Back to real time</button>
      </form>
      <form method="post" action="/dev/clock" class="row" style="margin-top:8px">
        <input type="hidden" name="action" value="set">
        <div><label for="clock-date">Date (team time)</label><input type="date" id="clock-date" name="date" value="${p.date}" required></div>
        <div><label for="clock-time">Time (team time)</label><input type="time" id="clock-time" name="time" value="${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}" required></div>
        <div><button>Set clock</button></div>
      </form>
      <h2>Seed data</h2>
      <p>Deletes all data and rebuilds the seed (section 15) relative to the app's today. Sets the time zone to America/New_York and the company to Copperline.</p>
      <form method="post" action="/dev/reseed" onsubmit="return confirm('Delete ALL data and reload the seed?')">
        <button class="danger">Reload seed data</button>
      </form>
    </section>`
    : ''}`;
}

function formatOffset(ms) {
  const totalMin = Math.round(ms / 60000);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m || parts.length === 0) parts.push(`${m}m`);
  return parts.join(' ');
}

export { formatDateTime };

// ------------------------------------------------------------------ Admin: Outbox (screen 10)

const STATUS_TAG = { queued: 'incomplete', sent: 'usable', logged: 'inactive', failed: 'internal' };

export function outboxPage({ rows, total, all, dev, provider, settings, msg, cronConfigured }) {
  const tz = settings.time_zone;
  return html`
  ${flash(msg)}
  <h1>Outbox</h1>
  <p class="note">${provider
    ? html`Email provider: <strong>${provider}</strong>.`
    : html`No email provider is configured, so notifications are marked <strong>logged</strong> instead of being sent.`}
    Failed sends are retried by the scheduled job, up to 5 attempts in total.
    Last digest: <strong id="last-digest">${settings.last_digest_on ? formatLongDate(settings.last_digest_on) : 'never'}</strong>.
    ${cronConfigured ? '' : html`<br><span class="warn">CRON_SECRET is not set, so /api/cron/tick refuses every call.</span>`}</p>
  ${dev ? html`<section class="card" id="run-job">
    <h2 style="margin-top:0"><span class="devtag">DEVELOPMENT</span> Scheduled job</h2>
    <p>Runs the hourly job (section 13) at the development clock's time: the 08:00 daily digest, then delivery and retries.</p>
    <form method="post" action="/admin/outbox/run"><button class="primary">Run job now</button></form>
  </section>` : ''}
  <p class="muted">${all || rows.length >= total ? `${total} ${total === 1 ? 'notification' : 'notifications'}, newest first.` : html`Newest ${rows.length} of ${total}. <a href="/admin/outbox?all=1">Show all</a>`}</p>
  <div class="tablewrap"><table id="outbox-table">
    <thead><tr><th>Created</th><th>Recipient</th><th>Kind</th><th>Subject</th><th>Status</th><th>Attempts</th><th>Error</th></tr></thead>
    <tbody>
      ${rows.length === 0 ? html`<tr><td colspan="7">The outbox is empty.</td></tr>` : ''}
      ${rows.map((n) => html`<tr data-id="${n.id}" data-kind="${n.kind}" data-status="${n.status}" data-to="${n.person_name}">
        <td>${formatDateTime(n.created_at, tz)}</td>
        <td>${n.person_name}<div class="task-meta">${n.person_email}</div></td>
        <td>${n.kind}</td>
        <td><a href="/admin/outbox/${n.id}">${n.subject}</a></td>
        <td><span class="tag ${STATUS_TAG[n.status]}">${n.status}</span></td>
        <td>${n.attempts}</td>
        <td>${n.error || ''}</td>
      </tr>`)}
    </tbody>
  </table></div>`;
}

export function outboxDetailPage({ n, settings }) {
  const tz = settings.time_zone;
  return html`
  <p><a href="/admin/outbox">← Outbox</a></p>
  <h1>${n.subject}</h1>
  <dl class="facts card">
    <div><dt>To</dt><dd>${n.person_name} &lt;${n.person_email}&gt;</dd></div>
    <div><dt>Kind</dt><dd>${n.kind}</dd></div>
    <div><dt>Project</dt><dd>${n.project_id ? html`<a href="/projects/${n.project_id}">${n.client_name} · ${n.project_name}</a>` : '—'}</dd></div>
    <div><dt>Status</dt><dd id="n-status">${n.status}</dd></div>
    <div><dt>Attempts</dt><dd>${n.attempts}</dd></div>
    <div><dt>Created</dt><dd>${formatDateTime(n.created_at, tz)}</dd></div>
    <div><dt>${n.status === 'logged' ? 'Logged' : 'Sent'}</dt><dd>${n.sent_at ? formatDateTime(n.sent_at, tz) : '—'}</dd></div>
    ${n.error ? html`<div><dt>Error</dt><dd class="error">${n.error}</dd></div>` : ''}
  </dl>
  <h2>Body</h2>
  <pre class="card mail-body" id="n-body">${n.body}</pre>`;
}
