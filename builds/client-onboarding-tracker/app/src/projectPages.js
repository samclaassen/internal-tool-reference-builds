// Phase 2 screens (section 10): Board, New project with live preview, Project detail,
// My tasks and Projects. Buttons are hidden or disabled here for clarity only; every
// action is checked again on the server (projectService.js).

import { html, raw, flash, errorBox, checked, selected } from './html.js';
import { dateInZone, diffDays, formatDateTime, formatShortDate } from './dates.js';
import {
  PROJECT_LIMITS, STAGES, STAGE_LABEL, STATUS_LABEL, TASK_STAGES, canManage, checkPlanning, checkTaskPlanning, checkTick,
  SHIFT_LIMIT, checkCancel, checkHold, checkResume, checkShift, dueLabel, isFinal, nextStage, overdueTasks, previousStage, stageIndex,
} from './projects.js';
import { describeLinkEvent, linkPanel } from './phase4Pages.js';

const label = (p) => `${p.client_name} · ${p.name}`;
const nameOf = (people, id) => (id ? people.get(id)?.name ?? 'Unknown' : 'System');
const firstName = (people, id) => nameOf(people, id).split(' ')[0];

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function statusText(project) {
  if (project.status === 'cancelled') return 'Cancelled';
  if (project.stage === 'live') return 'Live';
  return STATUS_LABEL[project.status];
}

function progressBar(percent) {
  return html`<div class="progress" role="img" aria-label="${percent}% complete"><span style="width:${percent}%"></span></div><span class="pct">${percent}%</span>`;
}

function ownerSelect({ id, name, people, current, includeBlank = false }) {
  return html`<select id="${id}" name="${name}">
    ${includeBlank ? html`<option value="">Choose…</option>` : ''}
    ${people.map((p) => html`<option value="${p.id}" ${selected(p.id === current)}>${p.name}</option>`)}
  </select>`;
}

// ------------------------------------------------------------------ 1. Board

export function boardPage({ rows, filters, user, people, templates, today, tz, header, msg }) {
  const byStage = Object.fromEntries(STAGES.map((s) => [s, []]));
  for (const r of rows) byStage[r.project.stage].push(r);
  for (const s of STAGES) {
    byStage[s].sort((a, b) => b.stats.overdue.length - a.stats.overdue.length || b.stats.daysInStage - a.stats.daysInStage
      || label(a.project).localeCompare(label(b.project)));
  }
  const card = ({ project: p, owner, stats }) => html`<li class="pcard" data-project="${label(p)}">
    <a href="/projects/${p.id}" class="pcard-link"><strong class="client">${p.client_name}</strong><br><span class="pname">${p.name}</span></a>
    <div class="task-meta">Owner: <span class="owner">${owner ? owner.name : ''}</span></div>
    <div class="progress-row">${progressBar(stats.progress.percent)}</div>
    <div class="card-flags">
      ${stats.overdue.length ? html`<span class="overdue">${stats.overdue.length} overdue</span>`
        : stats.dueToday.length ? html`<span class="duetoday">${stats.dueToday.length} due today</span>` : ''}
      ${p.stage === 'live'
        ? html`<span class="since">Live since ${formatShortDate(stats.liveDate, today)}</span>`
        : html`<span class="since">In ${STAGE_LABEL[p.stage]} ${stats.daysInStage}d</span>`}
      ${p.status === 'on_hold' ? html`<span class="tag hold">On hold</span>` : ''}
      ${p.status === 'cancelled' ? html`<span class="tag inactive">Cancelled</span>` : ''}
    </div>
  </li>`;
  return html`
  ${flash(msg)}
  <div class="actions" style="justify-content:space-between">
    <h1 style="margin:0">Board</h1>
    <a class="button primary" href="/projects/new">New project</a>
  </div>
  <p class="board-header" id="board-header"><strong>${header}</strong></p>
  <form method="get" action="/" class="card filters">
    <div class="row">
      <div><label for="f-q">Search client or project</label><input type="text" id="f-q" name="q" value="${filters.q}"></div>
      <div><label for="f-owner">Owner</label><select id="f-owner" name="owner">
        <option value="">Anyone</option>
        <option value="me" ${selected(filters.owner === 'me')}>Me</option>
        ${people.map((p) => html`<option value="${p.id}" ${selected(filters.owner === p.id)}>${p.name}${p.active ? '' : ' (inactive)'}</option>`)}
      </select></div>
      <div><label for="f-template">Template</label><select id="f-template" name="template">
        <option value="">Any template</option>
        ${templates.map((t) => html`<option value="${t.id}" ${selected(filters.template === t.id)}>${t.name}</option>`)}
      </select></div>
    </div>
    <label class="check"><input type="checkbox" name="cancelled" value="1" ${checked(filters.cancelled)}> Show cancelled</label>
    <label class="check"><input type="checkbox" name="older" value="1" ${checked(filters.older)}> Show older live projects</label>
    <p class="actions"><button>Apply</button> <a href="/">Clear</a></p>
  </form>
  <div class="board">
    ${STAGES.map((s) => html`<section class="col" id="col-${s}" aria-labelledby="col-${s}-h">
      <h2 id="col-${s}-h">${STAGE_LABEL[s]} <span class="muted">(${byStage[s].length})</span></h2>
      ${byStage[s].length ? html`<ul class="cards">${byStage[s].map(card)}</ul>` : html`<p class="muted empty">No projects in ${STAGE_LABEL[s]}.</p>`}
    </section>`)}
  </div>`;
}

// ------------------------------------------------------------------ 2. New project

export function previewFragment({ preview, people }) {
  if (!preview) return html`<p class="muted">Choose a template to see the tasks.</p>`;
  const { plan, template, today } = preview;
  const blocking = plan.errors.filter((e) => ['template_id', 'start_date', 'owner_id'].includes(e.field));
  return html`<div id="preview-body" data-template-version="${template ? template.updated_at : ''}">
    ${blocking.length ? html`<ul class="warn">${blocking.map((e) => html`<li>${e.message}</li>`)}</ul>` : ''}
    ${plan.warnings.length ? html`<ul class="warnings" id="preview-warnings">${plan.warnings.map((w) => html`<li class="warn"><strong>${w}</strong></li>`)}</ul>` : ''}
    ${plan.tasks.length ? TASK_STAGES.map((s) => {
      const list = plan.tasks.filter((t) => t.stage === s);
      return html`<h3>${STAGE_LABEL[s]}</h3><ul class="task-list preview-tasks">
        ${list.map((t) => html`<li data-task="${t.title}" data-due="${t.due_date}" data-owner="${t.owner_name}">
          <strong>${t.title}</strong> ${t.visible_to_client ? '' : html`<span class="tag internal">Internal</span>`}
          <div class="task-meta">${t.owner_name} · due ${formatShortDate(t.due_date, today)}${t.due_date < today ? html` · <span class="overdue">already overdue</span>` : ''}${t.replaced ? html` · <span class="warn">${t.replaced.from_name} is inactive</span>` : ''}</div>
        </li>`)}
      </ul>`;
    }) : ''}
  </div>`;
}

export function newProjectPage({ values, templates, activePeople, people, preview, error, today }) {
  const v = values;
  return html`
  <p><a href="/">← Board</a></p>
  <h1>New project</h1>
  ${errorBox(error)}
  <form method="post" action="/projects" class="card" id="new-project">
    <div class="row">
      <div><label for="np-client">Client name</label><input type="text" id="np-client" name="client_name" value="${v.client_name || ''}" required maxlength="${PROJECT_LIMITS.clientName}"></div>
      <div><label for="np-name">Project name</label><input type="text" id="np-name" name="project_name" value="${v.project_name || ''}" required maxlength="${PROJECT_LIMITS.projectName}" placeholder="e.g. Customer portal"></div>
    </div>
    <label for="np-template">Template</label>
    <select id="np-template" name="template_id" required>
      <option value="">Choose a template…</option>
      ${templates.map(({ template: t, status: st }) => html`<option value="${t.id}" ${selected(v.template_id === t.id)} ${st.usable ? '' : raw('disabled')}>${t.name}${st.usable ? '' : ` (${st.label})`}</option>`)}
    </select>
    <div class="row">
      <div><label for="np-start">Start date</label><input type="date" id="np-start" name="start_date" value="${v.start_date || today}" required></div>
      <div><label for="np-owner">Project owner</label>${ownerSelect({ id: 'np-owner', name: 'owner_id', people: activePeople, current: v.owner_id })}</div>
    </div>
    <input type="hidden" name="template_version" id="np-version" value="${preview && preview.template ? preview.template.updated_at : ''}">
    <h2>Preview</h2>
    <div id="preview" aria-live="polite">${previewFragment({ preview, people })}</div>
    <p class="actions">
      <button class="primary" name="intent" value="create">Create project</button>
      <button name="intent" value="preview" formnovalidate>Refresh preview</button>
    </p>
  </form>
  <script>
  (function () {
    var form = document.getElementById('new-project');
    var box = document.getElementById('preview');
    var version = document.getElementById('np-version');
    var seq = 0;
    function refresh() {
      var q = new URLSearchParams();
      ['template_id', 'start_date', 'owner_id', 'client_name', 'project_name'].forEach(function (k) { q.set(k, form.elements[k].value); });
      var mine = ++seq;
      fetch('/projects/preview?' + q.toString(), { credentials: 'same-origin' }).then(function (r) { return r.text(); }).then(function (t) {
        if (mine !== seq) return;
        box.innerHTML = t;
        var b = document.getElementById('preview-body');
        version.value = b ? b.getAttribute('data-template-version') : '';
      });
    }
    ['np-template', 'np-start', 'np-owner'].forEach(function (id) {
      document.getElementById(id).addEventListener('change', refresh);
      document.getElementById(id).addEventListener('input', refresh);
    });
  })();
  </script>`;
}

// ------------------------------------------------------------------ 3. Project detail

function describeEvent(e, people, today, tz) {
  const d = e.data || {};
  const actor = nameOf(people, e.actor_id);
  const taskTitle = d.title ? `“${d.title}”` : 'a task';
  const forOwner = d.task_owner_id && d.task_owner_id !== e.actor_id ? ` for ${nameOf(people, d.task_owner_id)}` : '';
  switch (e.type) {
    case 'project_created': {
      const repl = (d.replaced_owners || []).map((r) => `${r.from_name} is inactive; ${r.title} assigned to ${r.to_name}.`).join(' ');
      return `${actor} created the project from ${d.template_name || 'a template'}, starting ${formatShortDate(d.start_date, today)}, owner ${nameOf(people, d.owner_id)}.${repl ? ` ${repl}` : ''}`;
    }
    case 'project_updated': {
      const parts = [];
      if (d.client_name) parts.push(`client “${d.client_name.from}” → “${d.client_name.to}”`);
      if (d.name) parts.push(`project “${d.name.from}” → “${d.name.to}”`);
      return `${actor} edited details: ${parts.join(', ')}.`;
    }
    case 'owner_changed': return `${actor} changed the owner from ${nameOf(people, d.from_owner_id)} to ${nameOf(people, d.to_owner_id)}.`;
    case 'task_added': return `${actor} added ${taskTitle} to ${STAGE_LABEL[d.stage] || ''} (${nameOf(people, d.owner_id)}, due ${formatShortDate(d.due_date, today)}).`;
    case 'task_updated': {
      const c = d.changes || {};
      const parts = [];
      if (c.title) parts.push(`title “${c.title.from}” → “${c.title.to}”`);
      if (c.owner_id) parts.push(`owner ${nameOf(people, c.owner_id.from)} → ${nameOf(people, c.owner_id.to)}`);
      if (c.due_date) parts.push(`due ${formatShortDate(c.due_date.from, today)} → ${formatShortDate(c.due_date.to, today)}`);
      if (c.visible_to_client) parts.push(c.visible_to_client.to ? 'now shared with the client' : 'now Internal');
      return `${actor} edited ${taskTitle}: ${parts.join(', ')}.`;
    }
    case 'task_completed': return `Completed by ${actor}${forOwner}: ${taskTitle}.`;
    case 'task_reopened': return `Reopened by ${actor}${forOwner}: ${taskTitle}.`;
    case 'task_skipped': return `Skipped by ${actor}: ${taskTitle}.`;
    case 'task_unskipped': return `Unskipped by ${actor}: ${taskTitle}.`;
    case 'handed_off': return `${actor} handed off ${STAGE_LABEL[d.from_stage]} → ${STAGE_LABEL[d.to_stage]}, owner ${nameOf(people, d.from_owner_id)} → ${nameOf(people, d.to_owner_id)}.`;
    case 'commented': return `${actor} commented.`;
    case 'put_on_hold': return `${actor} put the project on hold.`;
    case 'resumed': {
      const n = d.shift_days || 0;
      const moved = (d.moved || []).length;
      const held = d.on_hold_since ? ` (on hold since ${formatShortDate(dateInZone(new Date(d.on_hold_since), tz), today)})` : '';
      return `${actor} resumed the project${held}; ${n === 0 || moved === 0 ? 'due dates did not move' : `open due dates moved ${plural(Math.abs(n), 'day')} ${n > 0 ? 'later' : 'earlier'} (${plural(moved, 'task')})`}${d.proposed_days !== undefined && d.proposed_days !== n ? `, instead of the proposed ${d.proposed_days}` : ''}.`;
    }
    case 'dates_shifted': {
      const n = d.days || 0;
      return `${actor} shifted open due dates ${plural(Math.abs(n), 'day')} ${n > 0 ? 'later' : 'earlier'} (${plural((d.moved || []).length, 'task')}).`;
    }
    case 'cancelled': return `${actor} cancelled the project.`;
    case 'link_created':
    case 'link_revoked': return describeLinkEvent(e, actor);
    case 'reassigned': {
      const titles = (d.tasks || []).map((t) => `“${t.title}”`).join(', ');
      const parts = [];
      if (titles) parts.push(`${plural(d.tasks.length, 'task')} (${titles})`);
      if (d.project_owner) parts.push('project ownership');
      return `${actor} reassigned all of ${nameOf(people, d.from_owner_id)}'s work to ${nameOf(people, d.to_owner_id)}: ${parts.join(' and ')}.`;
    }
    default: return `${actor}: ${e.type.replace(/_/g, ' ')}.`;
  }
}

function taskItem({ task: t, project, user, people, today, tz, manage }) {
  const action = t.status === 'done' ? 'reopen' : 'complete';
  const tickRefusal = t.status === 'skipped' ? { message: 'Skipped' } : checkTick(user, project, t, action);
  const editRefusal = checkTaskPlanning(user, project, t, 'edit');
  const skipRefusal = checkTaskPlanning(user, project, t, t.status === 'skipped' ? 'unskip' : 'skip');
  const due = dueLabel(t, project, today);
  const later = stageIndex(t.stage) > stageIndex(project.stage);
  const cbId = `cb-${t.id}`;
  return html`<li class="task task-${t.status}" data-task="${t.title}" data-status="${t.status}">
    <form method="post" action="/projects/${project.id}/tasks/${t.id}/${action}" class="tick">
      <input type="checkbox" id="${cbId}" ${checked(t.status !== 'open')} ${tickRefusal ? raw('disabled') : ''} onchange="this.form.submit()" aria-describedby="${cbId}-meta">
      <label for="${cbId}" class="check-label">${t.status === 'skipped' ? html`<s>${t.title}</s>` : t.title}</label>
      ${!tickRefusal ? html`<noscript><button class="small">${action === 'complete' ? 'Mark done' : 'Reopen'}</button></noscript>` : ''}
    </form>
    <div class="task-meta" id="${cbId}-meta">
      <span class="t-owner">${nameOf(people, t.owner_id)}</span> · due ${formatShortDate(t.due_date, today)}${due ? html` · <span class="${due === 'due today' ? 'duetoday' : 'overdue'}">${due}</span>` : ''}
      ${t.visible_to_client ? '' : html` <span class="tag internal">Internal</span>`}
      ${later ? html` · <span class="starts-after">Starts after ${STAGE_LABEL[previousStage(t.stage)]}</span>` : ''}
    </div>
    ${t.status === 'done' ? html`<div class="task-meta closed-by">Done by ${nameOf(people, t.closed_by_id)}, ${formatDateTime(t.closed_at, tz)}</div>` : ''}
    ${t.status === 'skipped' ? html`<div class="task-meta closed-by">Skipped by ${nameOf(people, t.closed_by_id)}, ${formatDateTime(t.closed_at, tz)} · Reason: <span class="skip-reason">${t.skip_reason}</span></div>` : ''}
    ${manage && (!editRefusal || !skipRefusal || t.status === 'done') && !isFinal(project) && stageIndex(t.stage) >= stageIndex(project.stage) ? html`<div class="actions task-actions">
      ${!editRefusal ? html`<a class="button small" href="/projects/${project.id}/tasks/${t.id}/edit">Edit</a>` : ''}
      ${t.status === 'skipped' && !skipRefusal ? html`<form method="post" action="/projects/${project.id}/tasks/${t.id}/unskip" class="inline"><button class="small">Unskip</button></form>` : ''}
      ${t.status === 'open' && !skipRefusal ? html`<details class="skip"><summary class="button small">Skip</summary>
        <form method="post" action="/projects/${project.id}/tasks/${t.id}/skip" class="row">
          <div><label for="skip-${t.id}">Reason (at least 3 characters)</label><input type="text" id="skip-${t.id}" name="reason" required minlength="3" maxlength="1000"></div>
          <div><button class="small">Skip task</button></div>
        </form></details>` : ''}
      ${t.status === 'done' ? html`<span class="muted small-text">Reopen the task to edit it.</span>` : ''}
    </div>` : ''}
  </li>`;
}

function lifecyclePanel({ project, tasks, user, today, tz, resumeDays, values }) {
  const openCount = tasks.filter((t) => t.status === 'open').length;
  const canShift = !checkShift(user, project);
  const canHold = !checkHold(user, project);
  const canResume = !checkResume(user, project);
  const canCancel = !checkCancel(user, project);
  if (!canShift && !canHold && !canResume && !canCancel) return '';
  const heldDays = project.on_hold_since ? diffDays(today, dateInZone(new Date(project.on_hold_since), tz)) : 0;
  return html`<section class="card lifecycle" id="lifecycle">
    <h2 style="margin-top:0">Schedule and status</h2>
    ${canResume ? html`<form method="post" action="/projects/${project.id}/resume" id="resume">
      <h3 style="margin-top:0">Resume</h3>
      <p>On hold for ${plural(heldDays, 'day')}. Resuming proposes moving every open due date (${plural(openCount, 'task')}) by the days on hold. Change it to any number, or 0 to keep the dates.</p>
      <div class="row">
        <div style="flex:0 1 220px"><label for="rs-days">Move open due dates by (days)</label>
          <input type="number" id="rs-days" name="days" value="${values._form === 'resume' ? values.days : resumeDays}" min="-${SHIFT_LIMIT}" max="${SHIFT_LIMIT}" step="1" required inputmode="numeric"></div>
        <div><button class="primary">Resume</button></div>
      </div>
      <input type="hidden" name="_form" value="resume">
    </form>` : ''}
    ${canShift ? html`<form method="post" action="/projects/${project.id}/shift" id="shift">
      <h3>Shift dates</h3>
      <p class="muted">Moves the due date of every open task (${plural(openCount, 'task')}) by the same number of days. Negative numbers move them earlier. If any task would land before the start date, nothing moves.</p>
      <div class="row">
        <div style="flex:0 1 220px"><label for="sh-days">Days (−${SHIFT_LIMIT} to ${SHIFT_LIMIT}, not 0)</label>
          <input type="number" id="sh-days" name="days" value="${values._form === 'shift' ? values.days : ''}" min="-${SHIFT_LIMIT}" max="${SHIFT_LIMIT}" step="1" required inputmode="numeric"></div>
        <div><button>Shift dates</button></div>
      </div>
      <input type="hidden" name="_form" value="shift">
    </form>` : ''}
    ${canHold ? html`<details id="hold" ${values._form === 'hold' ? raw('open') : ''}><summary>Put on hold</summary>
      <form method="post" action="/projects/${project.id}/hold">
        <p class="muted">While on hold, tasks can't be completed, the project can't be handed off, nothing is overdue and it is left out of digests. Planning still works.</p>
        <label for="hold-reason">Reason (at least 3 characters)</label>
        <input type="text" id="hold-reason" name="reason" required minlength="3" maxlength="1000" value="${values._form === 'hold' ? values.reason || '' : ''}">
        <input type="hidden" name="_form" value="hold">
        <p class="actions"><button>Put on hold</button></p>
      </form></details>` : ''}
    ${canCancel ? html`<details id="cancel" ${values._form === 'cancel' ? raw('open') : ''}><summary>Cancel project</summary>
      <form method="post" action="/projects/${project.id}/cancel" onsubmit="return confirm('Cancel this project? This is final.')">
        <p class="muted">Admins only. Cancelling is final: the tasks lock and the client link stops working.</p>
        <label for="cancel-reason">Reason (at least 3 characters)</label>
        <input type="text" id="cancel-reason" name="reason" required minlength="3" maxlength="1000" value="${values._form === 'cancel' ? values.reason || '' : ''}">
        <input type="hidden" name="_form" value="cancel">
        <p class="actions"><button class="danger">Cancel project</button></p>
      </form></details>` : ''}
  </section>`;
}

export function projectPage({
  project, tasks, stats, user, people, activePeople, handoffs, events, starts, today, tz, msg, error, values = {}, resumeDays = 0, link = null,
}) {
  const manage = canManage(user, project);
  const final = isFinal(project);
  const next = nextStage(project.stage);
  const nextOverdue = next && next !== 'live' ? overdueTasks(project, tasks.filter((t) => t.stage === next), today) : [];
  const addStages = TASK_STAGES.filter((s) => !checkPlanning(user, project, s));
  const comments = events.filter((e) => e.type === 'commented');
  const owner = people.get(project.owner_id);
  return html`
  <p><a href="/">← Board</a></p>
  ${flash(msg)}${errorBox(error)}
  <header class="card project-head">
    <h1 style="margin-top:0" id="project-title">${label(project)}</h1>
    <dl class="facts">
      <div><dt>Template</dt><dd>${project.template_name}</dd></div>
      <div><dt>Owner</dt><dd id="project-owner">${owner ? owner.name : ''}</dd></div>
      <div><dt>Status</dt><dd id="project-status">${statusText(project)}${project.status === 'on_hold' ? html` <span class="tag hold">On hold</span>` : ''}</dd></div>
      <div><dt>Start date</dt><dd id="project-start">${formatShortDate(project.start_date)}, ${project.start_date.slice(0, 4)}</dd></div>
      <div><dt>Progress</dt><dd id="project-progress">${progressBar(stats.progress.percent)} <span class="muted">(${stats.progress.closed} of ${stats.progress.total} closed)</span></dd></div>
      <div><dt>Overdue</dt><dd id="project-overdue">${stats.overdue.length ? html`<span class="overdue">${plural(stats.overdue.length, 'overdue task')}</span>` : 'None overdue'}</dd></div>
    </dl>
    ${project.status === 'on_hold' ? html`<p class="note" id="hold-banner"><strong>On hold</strong> since ${formatDateTime(project.on_hold_since, tz)}. Reason: ${project.hold_reason}</p>` : ''}
    ${project.status === 'cancelled' ? html`<p class="note" id="cancel-banner"><strong>Cancelled</strong> ${formatDateTime(project.cancelled_at, tz)}. Reason: ${project.cancel_reason}</p>` : ''}
    <ol class="tracker" aria-label="Stages">
      ${STAGES.map((s) => {
        const cur = s === project.stage;
        const state = stageIndex(s) < stageIndex(project.stage) ? 'done' : cur ? 'current' : 'todo';
        return html`<li class="stage-${state}" ${cur ? raw('aria-current="step"') : ''} data-stage="${s}">
          <strong>${STAGE_LABEL[s]}</strong>
          <span class="task-meta">${starts[s] ? `${s === 'live' ? 'Live since' : 'Started'} ${formatShortDate(dateInZone(new Date(starts[s]), tz), today)}` : 'Not started'}</span>
        </li>`;
      })}
    </ol>
  </header>

  ${TASK_STAGES.map((s) => {
    const list = tasks.filter((t) => t.stage === s);
    const idx = stageIndex(s);
    const cur = idx === stageIndex(project.stage);
    const earlier = idx < stageIndex(project.stage);
    const open = cur || (!earlier) || final;
    return html`<section class="card checklist" id="stage-${s}">
      <details ${open ? raw('open') : ''}>
        <summary><h2 style="display:inline;margin:0">${STAGE_LABEL[s]}</h2>
          <span class="muted"> · ${earlier ? 'Finished, locked' : cur ? (project.stage === 'live' ? '' : 'Current stage') : `Starts after ${STAGE_LABEL[previousStage(s)]}`}</span></summary>
        ${list.length ? html`<ul class="task-list">${list.map((t) => taskItem({ task: t, project, user, people, today, tz, manage }))}</ul>` : html`<p class="muted">No tasks in ${STAGE_LABEL[s]}.</p>`}
      </details>
    </section>`;
  })}

  ${manage && addStages.length ? html`<section class="card" id="add-task">
    <details ${values._form === 'add' ? raw('open') : ''}><summary>Add task</summary>
    <form method="post" action="/projects/${project.id}/tasks">
      <div class="row">
        <div><label for="at-stage">Stage</label><select id="at-stage" name="stage">${addStages.map((s) => html`<option value="${s}" ${selected(values.stage === s)}>${STAGE_LABEL[s]}</option>`)}</select></div>
        <div style="flex:3 1 260px"><label for="at-title">Title</label><input type="text" id="at-title" name="title" required maxlength="${PROJECT_LIMITS.taskTitle}" value="${values._form === 'add' ? values.title || '' : ''}"></div>
      </div>
      <div class="row">
        <div><label for="at-owner">Owner</label>${ownerSelect({ id: 'at-owner', name: 'owner_id', people: activePeople, current: values.owner_id || project.owner_id })}</div>
        <div><label for="at-due">Due date</label><input type="date" id="at-due" name="due_date" min="${project.start_date}" required value="${values._form === 'add' ? values.due_date || '' : (today < project.start_date ? project.start_date : today)}"></div>
      </div>
      <input type="hidden" name="internal" value="0">
      <label class="check"><input type="checkbox" name="internal" value="1"> Internal (hidden from the client)</label>
      <label for="at-desc">Description <span class="muted">(optional)</span></label>
      <textarea id="at-desc" name="description" maxlength="${PROJECT_LIMITS.taskDescription}"></textarea>
      <input type="hidden" name="_form" value="add">
      <p class="actions"><button class="primary">Add task</button> <span class="muted">Added at the end of its stage.</span></p>
    </form></details>
  </section>` : ''}

  ${manage && !final ? html`<section class="card" id="handoff">
    <h2 style="margin-top:0">Hand off to ${STAGE_LABEL[next]}</h2>
    ${nextOverdue.length ? html`<p class="warn" id="next-overdue">${STAGE_LABEL[next]} already has ${plural(nextOverdue.length, 'overdue task')}. Consider <a href="#shift">shifting dates</a>; the handoff is not blocked.</p>` : ''}
    ${project.status === 'on_hold' ? html`<p class="muted">This project is on hold. Resume it before handing off.</p>` : ''}
    <form method="post" action="/projects/${project.id}/handoff">
      <input type="hidden" name="from_stage" value="${project.stage}">
      <label for="ho-owner">Next owner</label>${ownerSelect({ id: 'ho-owner', name: 'to_owner_id', people: activePeople, current: values.to_owner_id || project.owner_id })}
      <label for="ho-note">Note <span class="muted">(optional)</span></label>
      <textarea id="ho-note" name="note" maxlength="${PROJECT_LIMITS.note}">${values.note || ''}</textarea>
      <p class="actions"><button class="primary">Hand off</button></p>
    </form>
  </section>
  <section class="card" id="owner-details">
    <h2 style="margin-top:0">Project settings</h2>
    <form method="post" action="/projects/${project.id}/owner" class="row">
      <div><label for="co-owner">Change owner</label>${ownerSelect({ id: 'co-owner', name: 'owner_id', people: activePeople, current: project.owner_id })}</div>
      <div><button>Change owner</button></div>
    </form>
    <form method="post" action="/projects/${project.id}/details">
      <div class="row">
        <div><label for="ed-client">Client name</label><input type="text" id="ed-client" name="client_name" required maxlength="${PROJECT_LIMITS.clientName}" value="${values._form === 'details' ? values.client_name : project.client_name}"></div>
        <div><label for="ed-name">Project name</label><input type="text" id="ed-name" name="project_name" required maxlength="${PROJECT_LIMITS.projectName}" value="${values._form === 'details' ? values.project_name : project.name}"></div>
      </div>
      <input type="hidden" name="_form" value="details">
      <p class="actions"><button>Edit details</button></p>
    </form>
  </section>` : ''}

  ${lifecyclePanel({ project, tasks, user, today, tz, resumeDays, values })}

  ${link ? linkPanel({ project, state: link.state, url: link.url, manage: link.manage, createRefusal: link.createRefusal, people, tz }) : ''}

  <section class="card" id="comments">
    <h2 style="margin-top:0">Comments</h2>
    ${comments.length ? html`<ul class="task-list">${comments.map((c) => html`<li><div class="task-meta">${nameOf(people, c.actor_id)} · ${formatDateTime(c.created_at, tz)}</div><div class="comment-text">${c.comment}</div></li>`)}</ul>` : html`<p class="muted">No comments yet.</p>`}
    <form method="post" action="/projects/${project.id}/comments">
      <label for="cm-text">Add a comment</label>
      <textarea id="cm-text" name="comment" required maxlength="${PROJECT_LIMITS.comment}"></textarea>
      <p class="actions"><button>Comment</button></p>
    </form>
  </section>

  <section class="card" id="activity">
    <details><summary>Activity log (${events.length})</summary>
      <ol class="task-list activity">
        ${[...events].reverse().map((e) => html`<li data-type="${e.type}">
          <div>${describeEvent(e, people, today, tz)}</div>
          ${e.comment ? html`<div class="comment-text">${['task_skipped', 'put_on_hold', 'cancelled'].includes(e.type) ? 'Reason: ' : e.type === 'handed_off' ? 'Note: ' : ''}${e.comment}</div>` : ''}
          <div class="task-meta">${nameOf(people, e.actor_id)} · <time datetime="${e.created_at}">${formatDateTime(e.created_at, tz)}</time></div>
        </li>`)}
      </ol>
    </details>
  </section>`;
}

export function taskEditPage({ project, task, activePeople, people, values, error }) {
  const v = values || task;
  const internal = values ? values.internal === '1' : !task.visible_to_client;
  const currentOwner = people.get(task.owner_id);
  return html`
  <p><a href="/projects/${project.id}">← ${label(project)}</a></p>
  <h1>Edit task</h1>
  ${errorBox(error)}
  <form method="post" action="/projects/${project.id}/tasks/${task.id}" class="card">
    <p class="muted">${STAGE_LABEL[task.stage]} · ${task.status}</p>
    <label for="et-title">Title</label>
    <input type="text" id="et-title" name="title" value="${v.title}" required maxlength="${PROJECT_LIMITS.taskTitle}">
    <div class="row">
      <div><label for="et-owner">Owner</label><select id="et-owner" name="owner_id">
        ${activePeople.map((p) => html`<option value="${p.id}" ${selected(p.id === v.owner_id)}>${p.name}</option>`)}
        ${currentOwner && !currentOwner.active ? html`<option value="${currentOwner.id}" ${selected(v.owner_id === currentOwner.id)}>${currentOwner.name} (inactive)</option>` : ''}
      </select></div>
      <div><label for="et-due">Due date</label><input type="date" id="et-due" name="due_date" value="${v.due_date}" min="${project.start_date}" required></div>
    </div>
    <input type="hidden" name="internal" value="0">
    <label class="check"><input type="checkbox" name="internal" value="1" ${checked(internal)}> Internal (hidden from the client)</label>
    <p class="actions"><button class="primary">Save task</button> <a href="/projects/${project.id}">Cancel</a></p>
  </form>`;
}

// ------------------------------------------------------------------ 4. My tasks

const GROUPS = [
  ['overdue', 'Overdue'], ['today', 'Due today'], ['next7', 'Next 7 days'], ['later', 'Later'],
  ['waiting', 'Waiting for an earlier stage'], ['paused', 'Paused (project on hold)'],
];

export function myTasksPage({ data, user, today, msg, error }) {
  const { groups, total } = data;
  const item = (t, group) => {
    const project = { id: t.project_id, stage: t.project_stage, status: t.project_status, owner_id: null };
    const can = !checkTick(user, project, t, 'complete');
    const d = dueLabel(t, project, today);
    const cbId = `my-${t.id}`;
    return html`<li data-task="${t.title}" data-project="${t.client_name} · ${t.project_name}">
      <form method="post" action="/projects/${t.project_id}/tasks/${t.id}/complete" class="tick">
        <input type="hidden" name="back" value="/my-tasks">
        <input type="checkbox" id="${cbId}" ${can ? '' : raw('disabled')} onchange="this.form.submit()">
        <label for="${cbId}" class="check-label">${t.title}</label>
        ${can ? html`<noscript><button class="small">Mark done</button></noscript>` : ''}
      </form>
      <div class="task-meta"><a href="/projects/${t.project_id}">${t.client_name} · ${t.project_name}</a> · ${STAGE_LABEL[t.stage]} · due ${formatShortDate(t.due_date, today)}${d ? html` · <span class="${d === 'due today' ? 'duetoday' : 'overdue'}">${d}</span>` : ''}${group === 'waiting' ? html` · <span class="starts-after">Starts after ${STAGE_LABEL[previousStage(t.stage)]}</span>` : ''}</div>
    </li>`;
  };
  return html`
  ${flash(msg)}${errorBox(error)}
  <h1>My tasks</h1>
  ${total === 0 ? html`<p class="card" id="my-empty">Nothing assigned to you.</p>` : GROUPS.filter(([k]) => groups[k].length).map(([k, title]) => html`<section class="card" id="group-${k}">
    <h2 style="margin-top:0">${title} <span class="muted">(${groups[k].length})</span></h2>
    <ul class="task-list">${groups[k].map((t) => item(t, k))}</ul>
  </section>`)}`;
}

// ------------------------------------------------------------------ 6. Projects

export function projectsPage({ rows, filters, people, templates, today, user = null, exportHref = '/projects/export.csv' }) {
  return html`
  <div class="actions" style="justify-content:space-between"><h1 style="margin:0">Projects</h1>
    <span class="actions">${user && user.is_admin ? html`<a class="button" id="export-csv" href="${exportHref}" download>Export CSV</a>` : ''}<a class="button primary" href="/projects/new">New project</a></span></div>
  <form method="get" action="/projects" class="card filters">
    <div class="row">
      <div><label for="pf-q">Search client or project</label><input type="text" id="pf-q" name="q" value="${filters.q}"></div>
      <div><label for="pf-stage">Stage</label><select id="pf-stage" name="stage"><option value="">Any stage</option>
        ${STAGES.map((s) => html`<option value="${s}" ${selected(filters.stage === s)}>${STAGE_LABEL[s]}</option>`)}</select></div>
      <div><label for="pf-status">Status</label><select id="pf-status" name="status"><option value="">Any status</option>
        ${Object.entries(STATUS_LABEL).map(([k, v]) => html`<option value="${k}" ${selected(filters.status === k)}>${v}</option>`)}</select></div>
      <div><label for="pf-owner">Owner</label><select id="pf-owner" name="owner"><option value="">Anyone</option>
        <option value="me" ${selected(filters.owner === 'me')}>Me</option>
        ${people.map((p) => html`<option value="${p.id}" ${selected(filters.owner === p.id)}>${p.name}${p.active ? '' : ' (inactive)'}</option>`)}</select></div>
      <div><label for="pf-template">Template</label><select id="pf-template" name="template"><option value="">Any template</option>
        ${templates.map((t) => html`<option value="${t.id}" ${selected(filters.template === t.id)}>${t.name}</option>`)}</select></div>
    </div>
    <p class="actions"><button>Apply</button> <a href="/projects">Clear</a></p>
  </form>
  <div class="tablewrap"><table id="projects-table">
    <thead><tr><th>Client</th><th>Project</th><th>Template</th><th>Stage</th><th>Status</th><th>Owner</th><th>Start date</th><th>Progress</th><th>Overdue</th><th>Days in stage</th><th>Live date</th></tr></thead>
    <tbody>
      ${rows.length === 0 ? html`<tr><td colspan="11">No projects match.</td></tr>` : ''}
      ${rows.map(({ project: p, owner, stats }) => html`<tr data-project="${label(p)}">
        <td>${p.client_name}</td><td><a href="/projects/${p.id}">${p.name}</a></td><td>${p.template_name}</td>
        <td>${STAGE_LABEL[p.stage]}</td><td>${STATUS_LABEL[p.status]}</td><td>${owner ? owner.name : ''}</td>
        <td>${p.start_date}</td><td>${stats.progress.percent}%</td>
        <td>${stats.overdue.length ? html`<span class="overdue">${stats.overdue.length} overdue</span>` : '0'}</td>
        <td>${stats.daysInStage}</td><td>${stats.liveDate || ''}</td>
      </tr>`)}
    </tbody>
  </table></div>`;
}
