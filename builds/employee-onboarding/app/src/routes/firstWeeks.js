import { html, raw, alertBox } from '../html.js';
import { getSettings } from '../db.js';
import { formatDate, zonedParts } from '../dates.js';
import { notFound, forbidden } from '../errors.js';
import { layout, send, sendJson } from '../app.js';
import { plural } from '../rules.js';
import { firstWeeksView } from '../services/firstWeeks.js';
import { getOnboarding, accessTo, canSeeCheckInNote } from '../services/onboardings.js';

// Screen 5: My first weeks, the new hire's home from their start date (R10).

export const NO_OWN_ONBOARDING = 'You have no onboarding checklist of your own.';
export const NOTE_PRIVATE = 'Check-in notes are private to the manager and the people team.';

export function renderFirstWeeks(ctx, { status = 200, errors } = {}) {
  const { db, clock } = ctx.app;
  const today = clock.today();
  const year = today.slice(0, 4);
  const view = firstWeeksView(db, ctx.person, today);
  if (!view) throw notFound(NO_OWN_ONBOARDING);
  const company = getSettings(db)?.company_name;
  const { my_tasks: mine, others } = view;
  const openCount = mine.overdue.length + mine.upcoming.length;
  const hidden = html`<input type="hidden" name="return_to" value="first-weeks">`;

  const who = [
    view.manager ? html`your manager is <strong class="manager">${view.manager.name}</strong>` : null,
    view.buddy ? html`your buddy is <strong class="buddy">${view.buddy.name}</strong>` : null,
  ].filter(Boolean);
  const welcome = html`Welcome${company ? ` to ${company}` : ''}, ${view.new_hire.first_name}!${who.length
    ? html` Y${raw(String(who[0]).slice(1))}${who[1] ? html` and ${who[1]}` : ''}.` : ''}`;
  const when = view.status === 'completed'
    ? 'Your onboarding is complete. Well done!'
    : `${view.started ? 'You started on' : 'You start on'} ${formatDate(view.new_hire.start_date, year)}${view.new_hire.title ? ` as ${view.new_hire.title}` : ''}.`;

  const openTable = (list, key) => (list.length ? html`<table>
      <thead><tr><th>Task</th><th>Due date</th><th>Actions</th></tr></thead>
      <tbody>${list.map((t) => html`<tr id="task-${t.id}">
        <td data-label="Task">${t.title}${t.description ? html`<div class="muted">${t.description}</div>` : ''}</td>
        <td data-label="Due date">${formatDate(t.due_date, year)}${key === 'overdue' ? html` <span class="tag overdue">Overdue</span>` : t.due_date === today ? html` <span class="tag">Today</span>` : ''}</td>
        <td data-label="Actions" class="actions">${t.can_complete ? html`<form method="post" action="/tasks/${t.id}/done">${hidden}<button type="submit">Done</button></form>` : ''}</td>
      </tr>`)}</tbody></table>` : html`<p class="muted">Nothing here.</p>`);

  const body = html`<h1>My first weeks</h1>
    ${alertBox(errors)}
    <section id="welcome" class="card">
      <p><strong>${welcome}</strong></p>
      <p class="muted">${when}</p>
    </section>
    <section id="my-own-tasks">
      <h2>Your tasks</h2>
      <p class="muted">${openCount ? `You have ${plural(openCount, 'task')} to do.` : 'You have nothing left to do.'} Today is ${formatDate(today, year)}.</p>
      <section id="group-overdue" class="task-group"><h3>Overdue <span class="tag">${mine.overdue.length}</span></h3>${openTable(mine.overdue, 'overdue')}</section>
      <section id="group-to-do" class="task-group"><h3>To do <span class="tag">${mine.upcoming.length}</span></h3>${openTable(mine.upcoming, 'to_do')}</section>
      <section id="group-done" class="task-group"><h3>Done <span class="tag">${mine.done.length}</span></h3>
        ${mine.done.length ? html`<table>
          <thead><tr><th>Task</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${mine.done.map((t) => html`<tr id="task-${t.id}">
            <td data-label="Task">${t.title}</td>
            <td data-label="Status">${t.status === 'skipped' ? 'Skipped' : 'Done'}${t.done_on ? html`<div class="muted">${formatDate(zonedParts(Date.parse(t.done_on), clock.timeZone()).date, year)}</div>` : ''}</td>
            <td data-label="Actions" class="actions">${t.can_reopen ? html`<form method="post" action="/tasks/${t.id}/reopen">${hidden}<button type="submit" class="secondary">Reopen</button></form>` : ''}</td>
          </tr>`)}</tbody></table>` : html`<p class="muted">Nothing yet.</p>`}
      </section>
    </section>
    <section id="others">
      <h2>What others are doing for you</h2>
      ${others.length ? html`<table>
        <thead><tr><th>Task</th><th>Who</th><th>Done</th></tr></thead>
        <tbody>${others.map((t) => html`<tr class="other-task">
          <td data-label="Task">${t.title}</td>
          <td data-label="Who">${t.owner_first_name}</td>
          <td data-label="Done">${t.done ? 'Done' : 'Not yet'}</td>
        </tr>`)}</tbody></table>` : html`<p class="muted">Nothing here.</p>`}
    </section>`;
  return send(ctx, status, layout(ctx, { title: 'My first weeks', body }));
}

export function firstWeeksRoutes(app) {
  const { db, clock } = app;
  return [
    { method: 'GET', pattern: /^\/my-first-weeks$/, handler: (ctx) => renderFirstWeeks(ctx) },

    // The screen's data as JSON: exactly the R10 view the page is rendered from.
    { method: 'GET', pattern: /^\/api\/my-first-weeks$/, handler: (ctx) => {
      const view = firstWeeksView(db, ctx.person, clock.today());
      if (!view) throw notFound(NO_OWN_ONBOARDING);
      return sendJson(ctx, 200, view);
    } },

    // A check-in note, for the people allowed to read it (R8). The new hire is always refused (R10).
    { method: 'GET', pattern: /^\/api\/tasks\/(?<id>[^/]+)\/check-in-note$/, handler: (ctx) => {
      const task = db.prepare('SELECT id, onboarding_id, title, status, is_check_in, check_in_note, done_by FROM task WHERE id = ?').get(ctx.params.id);
      const onb = task ? getOnboarding(db, task.onboarding_id) : null;
      const access = accessTo(db, ctx.person, onb);
      if (access === 'none') throw notFound();
      if (access === 'own') throw forbidden(NOTE_PRIVATE);
      if (!task.is_check_in) throw notFound('This task is not a check-in.');
      if (!canSeeCheckInNote(ctx.person, onb, task)) throw forbidden(NOTE_PRIVATE);
      return sendJson(ctx, 200, { task_id: task.id, title: task.title, status: task.status, check_in_note: task.check_in_note });
    } },
  ];
}
