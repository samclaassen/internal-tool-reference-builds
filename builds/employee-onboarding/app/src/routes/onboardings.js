import { html, raw, alertBox } from '../html.js';
import { HttpError } from '../errors.js';
import { getSettings } from '../db.js';
import { formatDate, zonedParts } from '../dates.js';
import { layout, send, redirect } from '../app.js';
import {
  ROLE_LABELS, STATUS_LABELS, TASK_GROUPS, taskGroup, isOverdue, formatOffset, plural,
} from '../rules.js';
import { notify } from '../services/notifications.js';
import { firstWeeksIsHome } from '../services/firstWeeks.js';
import { renderFirstWeeks } from './firstWeeks.js';
import {
  myTasks, listOnboardings, loadVisibleOnboarding, listTasks, listEvents, progress, taskPermissions,
  canSeeCheckInNote, canSeeCancelReason, eligibleNewHires, activeTemplates, selectedAddOnIds, planOnboarding,
  createOnboarding, moveStartDate, cancelOnboarding, completeTask, skipTask, reopenTask, reassignTask,
} from '../services/onboardings.js';

const STATUSES = ['upcoming', 'in_progress', 'completed', 'cancelled'];

function fmtTime(ctx, iso) {
  if (!iso) return '';
  const { clock } = ctx.app;
  const p = zonedParts(Date.parse(iso), clock.timeZone());
  return `${formatDate(p.date, clock.today().slice(0, 4))}, ${p.time}`;
}

const statusTag = (s) => html`<span class="tag status-${s}">${STATUS_LABELS[s]}</span>`;

function activePeople(db) {
  return db.prepare('SELECT id, name FROM person WHERE active = 1 ORDER BY name COLLATE NOCASE').all();
}

// ---------------------------------------------------------------- task actions (shared by My tasks and Onboarding)

function taskActions(ctx, onb, task, { returnTo, people }) {
  const perms = taskPermissions(ctx.person, onb, task);
  const hidden = html`<input type="hidden" name="return_to" value="${returnTo}">`;
  const parts = [];
  if (perms.done) {
    parts.push(task.is_check_in
      ? html`<details class="action"><summary>Done</summary>
          <form method="post" action="/tasks/${task.id}/done" class="stack">${hidden}
            <label>Check-in note <span class="muted">(5 to 2,000 characters; only the manager and the people team can read it)</span>
              <textarea name="note" rows="3" maxlength="2000">${task.check_in_note && canSeeCheckInNote(ctx.person, onb, task) ? task.check_in_note : ''}</textarea></label>
            <button type="submit">Complete check-in</button>
          </form></details>`
      : html`<form method="post" action="/tasks/${task.id}/done">${hidden}<button type="submit">Done</button></form>`);
  }
  if (perms.reopen) {
    parts.push(html`<form method="post" action="/tasks/${task.id}/reopen">${hidden}<button type="submit" class="secondary">Reopen</button></form>`);
  }
  if (perms.skip) {
    parts.push(html`<details class="action"><summary>Skip</summary>
      <form method="post" action="/tasks/${task.id}/skip" class="stack">${hidden}
        <label>Reason for skipping <input type="text" name="reason" maxlength="200" placeholder="e.g. Fully remote"></label>
        <button type="submit" class="secondary">Skip task</button>
      </form></details>`);
  }
  if (perms.reassign && people) {
    const settings = getSettings(ctx.app.db);
    const blocked = task.is_check_in ? [onb.new_hire_id, onb.buddy_id, settings?.it_owner_id] : [];
    const choices = people.filter((p) => p.id !== task.owner_id && !blocked.includes(p.id));
    parts.push(html`<details class="action"><summary>Reassign</summary>
      <form method="post" action="/tasks/${task.id}/reassign" class="stack">${hidden}
        <label>New owner <select name="owner_id">
          <option value="">Choose a person</option>
          ${choices.map((p) => html`<option value="${p.id}">${p.name}</option>`)}
        </select></label>
        <button type="submit" class="secondary">Reassign task</button>
      </form></details>`);
  }
  return parts;
}

// ---------------------------------------------------------------- screen 1: My tasks

function renderHome(ctx, { status = 200, errors } = {}) {
  const { db, clock } = ctx.app;
  const today = clock.today();
  const year = today.slice(0, 4);
  const groups = myTasks(db, ctx.person, today);
  const total = Object.values(groups).reduce((n, g) => n + g.length, 0);
  const sections = [
    ['overdue', 'Overdue'], ['today', 'Today'], ['this_week', 'This week'], ['later', 'Later'],
  ];
  const onbCache = new Map();
  const onbFor = (t) => {
    if (!onbCache.has(t.onboarding_id)) {
      onbCache.set(t.onboarding_id, db.prepare('SELECT * FROM onboarding WHERE id = ?').get(t.onboarding_id));
    }
    return onbCache.get(t.onboarding_id);
  };
  const body = html`<h1>My tasks</h1>
    ${alertBox(errors)}
    <p class="muted">${total ? `You have ${plural(total, 'open task')}.` : 'You have no open onboarding tasks.'} Today is ${formatDate(today, year)}.</p>
    ${sections.map(([key, label]) => html`<section id="group-${key}" class="task-group">
      <h2>${label} <span class="tag">${groups[key].length}</span></h2>
      ${groups[key].length ? html`<table>
        <thead><tr><th>Task</th><th>New hire</th><th>Due date</th><th>Actions</th></tr></thead>
        <tbody>${groups[key].map((t) => {
          const onb = onbFor(t);
          const own = t.new_hire_id === ctx.person.id;
          return html`<tr id="task-${t.id}">
            <td data-label="Task">${t.title}${t.is_check_in ? html` <span class="tag">Check-in</span>` : ''}${t.description ? html`<div class="muted">${t.description}</div>` : ''}</td>
            <td data-label="New hire">${own ? html`<a href="/my-first-weeks">${t.new_hire_name}</a>` : html`<a href="/onboardings/${t.onboarding_id}">${t.new_hire_name}</a>`}<div class="muted">Starts ${formatDate(t.start_date, year)}</div></td>
            <td data-label="Due date">${formatDate(t.due_date, year)}${key === 'overdue' ? html` <span class="tag overdue">Overdue</span>` : ''}</td>
            <td data-label="Actions" class="actions">${taskActions(ctx, onb, t, { returnTo: 'home', people: null })}</td>
          </tr>`;
        })}</tbody></table>` : html`<p class="muted">Nothing here.</p>`}
    </section>`)}`;
  return send(ctx, status, layout(ctx, { title: 'My tasks', body }));
}

// ---------------------------------------------------------------- screen 2: Onboardings

function renderList(ctx) {
  const { db, clock } = ctx.app;
  const today = clock.today();
  const year = today.slice(0, 4);
  const filter = STATUSES.includes(ctx.url.searchParams.get('status')) ? ctx.url.searchParams.get('status') : '';
  const rows = listOnboardings(db, ctx.person, today, filter || null);
  const body = html`<h1>Onboardings</h1>
    ${ctx.person.is_people_team ? html`<p><a href="/onboardings/new">New onboarding</a></p>
    <p id="exports">Export${filter ? ` (${STATUS_LABELS[filter]})` : ''}: <a href="/exports/onboardings.csv${filter ? `?status=${filter}` : ''}" download>Onboardings CSV</a> · <a href="/exports/tasks.csv${filter ? `?status=${filter}` : ''}" download>Tasks CSV</a>
      <span class="muted">(never includes check-in notes or skip reasons)</span></p>` : ''}
    <form method="get" action="/onboardings" class="filter">
      <label>Status <select name="status">
        <option value="">All</option>
        ${STATUSES.map((s) => html`<option value="${s}"${s === filter ? raw(' selected') : ''}>${STATUS_LABELS[s]}</option>`)}
      </select></label>
      <button type="submit" class="secondary">Filter</button>
    </form>
    ${rows.length ? html`<table>
      <thead><tr><th>New hire</th><th>Title</th><th>Manager</th><th>Start date</th><th>Status</th><th>Progress</th><th>Overdue</th></tr></thead>
      <tbody>${rows.map((o) => html`<tr id="onboarding-${o.id}">
        <td data-label="New hire"><a href="/onboardings/${o.id}">${o.new_hire_name}</a></td>
        <td data-label="Title">${o.title ?? ''}</td>
        <td data-label="Manager">${o.manager_name}</td>
        <td data-label="Start date">${formatDate(o.start_date, year)}</td>
        <td data-label="Status">${STATUS_LABELS[o.status]}</td>
        <td data-label="Progress">${o.resolved} of ${o.total}</td>
        <td data-label="Overdue">${o.overdue}</td>
      </tr>`)}</tbody></table>` : html`<p class="muted">No onboardings${filter ? ` with status ${STATUS_LABELS[filter]}` : ''}.</p>`}`;
  return send(ctx, 200, layout(ctx, { title: 'Onboardings', body }));
}

// ---------------------------------------------------------------- screen 3: Onboarding

function describeEvent(ctx, e, year) {
  const d = e.data ? JSON.parse(e.data) : {};
  const q = (s) => `"${s}"`;
  switch (e.type) {
    case 'created': return `created the onboarding${d.template_names ? ` from ${d.template_names.join(' + ')}` : ''}${d.start_date ? `, starting ${formatDate(d.start_date, year)}` : ''}.`;
    case 'start_date_moved': return `moved the start date from ${formatDate(d.from, year)} to ${formatDate(d.to, year)}${d.open_tasks_moved !== undefined ? ` (${plural(d.open_tasks_moved, 'open task')} moved)` : ''}.`;
    case 'task_done': return `completed ${q(d.title)}.`;
    case 'task_reopened': return `reopened ${q(d.title)}.`;
    case 'task_skipped': return `skipped ${q(d.title)}${d.reason ? `: ${d.reason}` : ''}.`;
    case 'task_reassigned': return `reassigned ${q(d.title)} from ${d.from_name ?? 'someone'} to ${d.to_name ?? 'someone'}.`;
    case 'buddy_set': return 'set the buddy.';
    case 'cancelled': return 'cancelled the onboarding.';
    case 'completed': return 'completed the last task: the onboarding is completed.';
    case 'reminded': return d.kind === 'pre_start'
      ? `sent the pre-start check (${plural(d.open_tasks ?? 0, 'open task')} before day one)${d.to_names?.length ? ` to ${d.to_names.join(' and ')}` : ''}.`
      : 'sent a reminder.';
    default: return e.type;
  }
}

function renderOnboarding(ctx, { status = 200, errors, values = {} } = {}) {
  const { db, clock } = ctx.app;
  const onb = loadVisibleOnboarding(db, ctx.person, ctx.params.id);
  const today = clock.today();
  const year = today.slice(0, 4);
  const tasks = listTasks(db, onb.id);
  const prog = progress(tasks, onb.status, today);
  const events = listEvents(db, onb.id);
  const people = activePeople(db);
  const pt = !!ctx.person.is_people_team;
  const live = ['upcoming', 'in_progress'].includes(onb.status);
  const templateNames = JSON.parse(onb.template_names);

  const statusCell = (t) => {
    if (t.status === 'done') return html`Done<div class="muted">by ${t.done_by_name ?? 'someone'}, ${fmtTime(ctx, t.done_at)}</div>`;
    if (t.status === 'skipped') return html`Skipped<div class="muted">by ${t.done_by_name ?? 'someone'}, ${fmtTime(ctx, t.done_at)}</div><div class="skip-reason">Reason: ${t.skip_reason}</div>`;
    return isOverdue(t, onb.status, today) ? html`Open <span class="tag overdue">Overdue</span>` : 'Open';
  };

  const body = html`<p><a href="/onboardings">All onboardings</a></p>
    <h1>${onb.new_hire_name} ${statusTag(onb.status)}</h1>
    ${alertBox(errors)}
    ${onb.status === 'cancelled' ? html`<div class="card cancelled" role="status"><strong>Cancelled.</strong> This onboarding is read-only.
      ${canSeeCancelReason(ctx.person, onb) && onb.cancel_reason ? html`<div>Reason: <span class="cancel-reason">${onb.cancel_reason}</span></div>` : ''}</div>` : ''}
    <section class="card">
      <dl class="facts">
        <dt>New hire</dt><dd>${onb.new_hire_name}${onb.title ? `, ${onb.title}` : ''}</dd>
        <dt>Manager</dt><dd>${onb.manager_name}</dd>
        <dt>Buddy</dt><dd>${onb.buddy_name ?? 'None'}</dd>
        <dt>Start date</dt><dd id="start-date">${formatDate(onb.start_date, year)}</dd>
        <dt>Templates</dt><dd>${templateNames.join(' + ')}</dd>
        <dt>Progress</dt><dd id="progress">${prog.resolved} of ${prog.total} done or skipped</dd>
        <dt>Overdue</dt><dd id="overdue-count">${prog.overdue}</dd>
      </dl>
      ${pt && live ? html`<form method="post" action="/onboardings/${onb.id}/start-date" class="inline">
        <label>New start date <input type="date" name="start_date" value="${values.start_date ?? onb.start_date}"></label>
        <button type="submit" class="secondary">Move start date</button>
        <span class="muted">Every open task moves with it; done and skipped tasks keep their dates.</span>
      </form>` : ''}
    </section>
    ${TASK_GROUPS.map((g) => {
      const list = tasks.filter((t) => taskGroup(t.offset_days) === g.key)
        .sort((x, y) => x.due_date.localeCompare(y.due_date) || x.offset_days - y.offset_days);
      if (!list.length) return '';
      return html`<section class="task-group" id="group-${g.key}"><h2>${g.label}</h2>
        <table><thead><tr><th>Task</th><th>Owner</th><th>Due date</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>${list.map((t) => html`<tr id="task-${t.id}">
          <td data-label="Task">${t.title}${t.is_check_in ? html` <span class="tag">Check-in</span>` : ''}${t.description ? html`<div class="muted">${t.description}</div>` : ''}
            ${t.is_check_in && t.check_in_note && canSeeCheckInNote(ctx.person, onb, t) ? html`<div class="check-in-note"><strong>Check-in note (private):</strong> ${t.check_in_note}</div>` : ''}</td>
          <td data-label="Owner">${t.owner_name}<div class="muted">${ROLE_LABELS[t.owner_role]}</div></td>
          <td data-label="Due date">${formatDate(t.due_date, year)}<div class="muted">${formatOffset(t.offset_days)}</div></td>
          <td data-label="Status">${statusCell(t)}</td>
          <td data-label="Actions" class="actions">${taskActions(ctx, onb, t, { returnTo: 'onboarding', people })}</td>
        </tr>`)}</tbody></table></section>`;
    })}
    ${pt && live ? html`<section class="card" id="cancel">
      <h2>Cancel this onboarding</h2>
      <p class="muted">For when an offer falls through. Everyone with open tasks is emailed (without the reason), and the onboarding becomes read-only.</p>
      <form method="post" action="/onboardings/${onb.id}/cancel" class="stack">
        <label>Reason <input type="text" name="reason" maxlength="200" value="${values.reason ?? ''}"></label>
        <button type="submit" class="danger">Cancel onboarding</button>
      </form>
    </section>` : ''}
    <section id="activity"><h2>Activity</h2>
      ${events.length ? html`<ol class="activity">${events.map((e) => html`<li><span class="muted">${fmtTime(ctx, e.created_at)}</span> ${e.actor_name ?? 'System'} ${describeEvent(ctx, e, year)}</li>`)}</ol>` : html`<p class="muted">No activity yet.</p>`}
    </section>`;
  return send(ctx, status, layout(ctx, { title: onb.new_hire_name, body }));
}

// ---------------------------------------------------------------- screen 4: New onboarding

function renderNew(ctx, { status = 200, errors, values = {}, plan } = {}) {
  const { db, clock } = ctx.app;
  const today = clock.today();
  const year = today.slice(0, 4);
  const eligible = eligibleNewHires(db);
  const templates = activeTemplates(db);
  const bases = templates.filter((t) => t.kind === 'base');
  const addOns = templates.filter((t) => t.kind === 'add_on');
  const people = activePeople(db);
  const mode = values.new_hire_mode ?? (eligible.length ? 'existing' : 'new');
  const addOnIds = selectedAddOnIds(values);
  const sel = (a, b) => (a === b ? raw(' selected') : '');
  const chk = (c) => (c ? raw(' checked') : '');

  const body = html`<p><a href="/onboardings">All onboardings</a></p>
    <h1>New onboarding</h1>
    ${alertBox(errors)}
    <form method="post" action="/onboardings" class="stack card" id="new-onboarding">
      <fieldset><legend>New hire</legend>
        <label class="check"><input type="radio" name="new_hire_mode" value="existing"${chk(mode === 'existing')}> An existing person with a start date</label>
        <label>Person <select name="new_hire_id">
          <option value="">Choose a person</option>
          ${eligible.map((p) => html`<option value="${p.id}"${sel(p.id, values.new_hire_id)}>${p.name} (starts ${formatDate(p.start_date, year)}${p.manager_name ? `, manager ${p.manager_name}` : ', no manager'})</option>`)}
        </select></label>
        ${eligible.length ? '' : html`<p class="muted">Nobody is waiting for an onboarding. Add a new person below.</p>`}
        <label class="check"><input type="radio" name="new_hire_mode" value="new"${chk(mode === 'new')}> A new person</label>
        <label>Name <input type="text" name="name" value="${values.name ?? ''}" maxlength="100"></label>
        <label>Email <input type="email" name="email" value="${values.email ?? ''}"></label>
        <label>Title <input type="text" name="title" value="${values.title ?? ''}" maxlength="100"></label>
        <label>Manager <select name="manager_id">
          <option value="">Choose a manager</option>
          ${people.map((p) => html`<option value="${p.id}"${sel(p.id, values.manager_id)}>${p.name}</option>`)}
        </select></label>
        <label>Start date <input type="date" name="start_date" value="${values.start_date ?? ''}"></label>
      </fieldset>
      <label>Base template <select name="base_template_id">
        <option value="">Choose a base template</option>
        ${bases.map((t) => html`<option value="${t.id}"${sel(t.id, values.base_template_id)}>${t.name} (${plural(t.tasks.length, 'task')})</option>`)}
      </select></label>
      <fieldset><legend>Add-ons</legend>
        ${addOns.length ? addOns.map((t) => html`<label class="check"><input type="checkbox" name="add_on_${t.id}" value="1"${chk(addOnIds.includes(t.id))}> ${t.name} (${plural(t.tasks.length, 'task')})</label>`) : html`<p class="muted">No active add-ons.</p>`}
      </fieldset>
      <label>Buddy (optional) <select name="buddy_id">
        <option value="">No buddy</option>
        ${people.map((p) => html`<option value="${p.id}"${sel(p.id, values.buddy_id)}>${p.name}</option>`)}
      </select></label>
      <div class="buttons">
        <button type="submit" name="action" value="preview" class="secondary">${plan ? 'Update preview' : 'Preview tasks'}</button>
        <button type="submit" name="action" value="create">Create onboarding</button>
      </div>
    </form>
    ${plan ? html`<section id="preview" class="card">
      <h2>Preview: ${plan.hire.name}, starting ${formatDate(plan.startDate, year)}</h2>
      <p>${plural(plan.tasks.length, 'task')} from ${plan.templateNames.join(' + ')}. Manager ${plan.manager.name}${plan.buddy ? `, buddy ${plan.buddy.name}` : ''}. Status will be ${STATUS_LABELS[plan.status]}.</p>
      ${plan.warning ? html`<div class="warning" role="status">${plan.warning}</div>` : ''}
      <table><thead><tr><th>Task</th><th>Template</th><th>Owner</th><th>Offset</th><th>Due date</th></tr></thead>
      <tbody>${plan.tasks.map((t) => html`<tr>
        <td data-label="Task">${t.title}${t.is_check_in ? html` <span class="tag">Check-in</span>` : ''}</td>
        <td data-label="Template">${t.template_name}</td>
        <td data-label="Owner">${t.owner_name}<div class="muted">${ROLE_LABELS[t.owner_role]}</div></td>
        <td data-label="Offset">${formatOffset(t.offset_days)}</td>
        <td data-label="Due date">${formatDate(t.due_date, year)}${t.overdue ? html` <span class="tag overdue">Overdue</span>` : ''}</td>
      </tr>`)}</tbody></table>
    </section>` : ''}`;
  return send(ctx, status, layout(ctx, { title: 'New onboarding', body }));
}

// ---------------------------------------------------------------- routes

/** Run a mutation; a validation error (400/422) re-renders the page with the message. */
function attempt(fn, onError) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof HttpError && (err.status === 422 || err.status === 400)) return onError(err);
    throw err;
  }
}

function taskRoute(app, action, run) {
  return {
    method: 'POST', pattern: new RegExp(`^/tasks/(?<id>[^/]+)/${action}$`), handler: (ctx) => {
      const firstWeeks = ctx.form.return_to === 'first-weeks';
      const back = (onbId) => {
        if (firstWeeks) return firstWeeksIsHome(app.db, ctx.person) ? '/' : '/my-first-weeks';
        if (ctx.form.return_to === 'home') return firstWeeksIsHome(app.db, ctx.person) ? '/my-tasks' : '/';
        return `/onboardings/${onbId}`;
      };
      return attempt(() => {
        const result = run(ctx);
        if (result.drafts) notify(app, result.drafts);
        const flash = {
          done: `Done: ${result.task.title}.`,
          skip: `Skipped: ${result.task.title}.`,
          reopen: `Reopened: ${result.task.title}.`,
          reassign: `Reassigned "${result.task.title}" to ${result.to?.name}. They have been emailed.`,
        }[action] + (result.status === 'completed' ? ' Every task is done or skipped: the onboarding is completed.' : '');
        return redirect(ctx, back(result.onb.id), flash);
      }, (err) => {
        const task = app.db.prepare('SELECT onboarding_id FROM task WHERE id = ?').get(ctx.params.id);
        if (firstWeeks) return renderFirstWeeks(ctx, { status: err.status, errors: err.messages });
        if (ctx.form.return_to === 'home' || !task) return renderHome(ctx, { status: err.status, errors: err.messages });
        ctx.params = { id: task.onboarding_id };
        return renderOnboarding(ctx, { status: err.status, errors: err.messages });
      });
    },
  };
}

export function onboardingRoutes(app) {
  const P = { peopleTeam: true };
  return [
    // Home: My first weeks for a new hire whose onboarding is upcoming or in progress (screen 5), My tasks for everyone else.
    { method: 'GET', pattern: /^\/$/, handler: (ctx) => (firstWeeksIsHome(app.db, ctx.person) ? renderFirstWeeks(ctx) : renderHome(ctx)) },
    { method: 'GET', pattern: /^\/my-tasks$/, handler: (ctx) => renderHome(ctx) },
    { method: 'GET', pattern: /^\/onboardings$/, handler: (ctx) => renderList(ctx) },
    { method: 'GET', pattern: /^\/onboardings\/new$/, ...P, handler: (ctx) => renderNew(ctx) },
    { method: 'POST', pattern: /^\/onboardings$/, ...P, handler: (ctx) => {
      if (ctx.form.action === 'preview') {
        const { errors, plan } = planOnboarding(app.db, ctx.form, app.clock.today());
        return renderNew(ctx, { status: errors.length ? 422 : 200, errors, values: ctx.form, plan });
      }
      return attempt(() => {
        const { id, warning, drafts } = createOnboarding(app, ctx.form, ctx.person);
        notify(app, drafts);
        return redirect(ctx, `/onboardings/${id}`, `Onboarding created.${warning ? ' ' + warning : ''}`);
      }, (err) => renderNew(ctx, { status: err.status, errors: err.messages, values: ctx.form }));
    } },
    { method: 'GET', pattern: /^\/onboardings\/(?<id>[^/]+)$/, handler: (ctx) => renderOnboarding(ctx) },
    { method: 'POST', pattern: /^\/onboardings\/(?<id>[^/]+)\/start-date$/, handler: (ctx) => attempt(() => {
      const r = moveStartDate(app, ctx.params.id, ctx.form, ctx.person);
      const year = app.clock.today().slice(0, 4);
      return redirect(ctx, `/onboardings/${ctx.params.id}`,
        `Start date moved from ${formatDate(r.from, year)} to ${formatDate(r.to, year)}. ${plural(r.moved, 'open task')} moved.`);
    }, (err) => renderOnboarding(ctx, { status: err.status, errors: err.messages, values: ctx.form })) },
    { method: 'POST', pattern: /^\/onboardings\/(?<id>[^/]+)\/cancel$/, handler: (ctx) => attempt(() => {
      const { drafts } = cancelOnboarding(app, ctx.params.id, ctx.form, ctx.person);
      notify(app, drafts);
      return redirect(ctx, `/onboardings/${ctx.params.id}`, `Onboarding cancelled. ${plural(drafts.length, 'person', 'people')} with open tasks ${drafts.length === 1 ? 'was' : 'were'} emailed.`);
    }, (err) => renderOnboarding(ctx, { status: err.status, errors: err.messages, values: ctx.form })) },
    taskRoute(app, 'done', (ctx) => completeTask(app, ctx.params.id, ctx.form, ctx.person)),
    taskRoute(app, 'skip', (ctx) => skipTask(app, ctx.params.id, ctx.form, ctx.person)),
    taskRoute(app, 'reopen', (ctx) => reopenTask(app, ctx.params.id, ctx.person)),
    taskRoute(app, 'reassign', (ctx) => reassignTask(app, ctx.params.id, ctx.form, ctx.person)),
  ];
}
