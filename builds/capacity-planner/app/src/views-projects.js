'use strict';
// Phase 3 screens: Projects (4), the Project page (5) and Who has time (6).
// Every button calls the JSON API and shows the server's message inline; forms
// keep what was typed when a save is refused. Confirmations are inline panels.

const { esc, slug, jsonScript } = require('./views');

/** Unique keys from slugs: a repeat gets -2, -3. */
function uniqueKeys(items, keyOf) {
  const seen = new Map();
  return items.map((it) => {
    const base = keyOf(it) || 'x';
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  });
}

// ---------------------------------------------------------------- Projects (screen 4)

function projectRows(list) {
  const keys = uniqueKeys(list, (p) => slug(p.name));
  return list
    .map((p, i) => {
      const k = keys[i];
      return `<tr data-testid="project-row-${k}" data-project-id="${esc(p.id)}" data-status="${esc(p.status)}">
  <td data-testid="project-name-${k}"><a data-testid="project-link-${k}" href="/projects/${encodeURIComponent(p.id)}">${esc(p.name)}</a></td>
  <td data-testid="project-client-${k}">${esc(p.client || '')}</td>
  <td data-testid="project-status-${k}">${esc(p.status_text)}</td>
  <td data-testid="project-budget-${k}">${esc(p.budget_text)}</td>
  <td data-testid="project-booked-${k}">${esc(p.booked_text)}</td>
  <td data-testid="project-flag-${k}"${p.flag ? ` class="flag flag-${esc(p.flag)}"` : ''}>${esc(p.flag_text)}</td>
</tr>`;
    })
    .join('\n');
}

function projectTable(list, testid) {
  return `<div class="table-wrap"><table data-testid="${testid}">
<thead><tr><th>Name</th><th>Client</th><th>Status</th><th>Budget</th><th>Booked</th><th>Flag</th></tr></thead>
<tbody>${projectRows(list)}</tbody></table></div>`;
}

function projectsPage(ctx, { list, canPlan }) {
  const active = list.active.length
    ? projectTable(list.active, 'projects-table')
    : `<p class="muted" data-testid="projects-empty">No tentative or confirmed projects.</p>`;
  const closed = list.closed_and_lost.length
    ? projectTable(list.closed_and_lost, 'projects-closed-lost-table')
    : `<p class="muted" data-testid="projects-closed-lost-empty">No closed or lost projects.</p>`;
  const form = canPlan
    ? `<p><button type="button" class="primary" data-testid="project-new" onclick="openNewProject()">New project</button></p>
<form class="panel" id="project-form" data-testid="project-form" hidden novalidate onsubmit="createProject(event)">
  <h2>New project</h2>
  <p class="err" data-testid="project-form-error" id="project-form-error"></p>
  <label for="pf-name">Name</label><input type="text" id="pf-name" data-testid="project-form-name" maxlength="200">
  <label for="pf-client">Client (optional)</label><input type="text" id="pf-client" data-testid="project-form-client" maxlength="200">
  <label for="pf-status">Status</label>
  <select id="pf-status" data-testid="project-form-status"><option value="tentative">Tentative</option><option value="confirmed">Confirmed</option></select>
  <div class="row">
    <div><label for="pf-phase-name">First phase</label><input type="text" id="pf-phase-name" data-testid="project-form-phase-name" maxlength="200"></div>
    <div><label for="pf-phase-budget">Budget (hours, optional)</label><input type="text" inputmode="numeric" class="hours" id="pf-phase-budget" data-testid="project-form-phase-budget"></div>
  </div>
  <div class="actions">
    <button type="submit" class="primary" data-testid="project-form-save">Create project</button>
    <button type="button" data-testid="project-form-cancel" onclick="document.getElementById('project-form').hidden = true">Cancel</button>
  </div>
</form>
<script>
function openNewProject() { showError('project-form-error', ''); const f = document.getElementById('project-form'); f.hidden = false; document.getElementById('pf-name').focus(); }
async function createProject(ev) {
  ev.preventDefault();
  showError('project-form-error', '');
  const v = (id) => document.getElementById(id).value;
  try {
    await api('POST', '/api/projects', {
      name: v('pf-name'), client: v('pf-client'), status: v('pf-status'),
      phase_name: v('pf-phase-name'), phase_budget: v('pf-phase-budget').trim(),
    });
    location.reload();
  } catch (e) { showError('project-form-error', e.message); }
}
</script>`
    : '';
  return `<h1>Projects</h1>
${form}
${active}
<section data-testid="projects-closed-lost">
<h2>Closed and lost</h2>
${closed}
</section>`;
}

// ---------------------------------------------------------------- Project page (screen 5)

function projectPage(ctx, { project, canPlan, here }) {
  const edit = canPlan && project.editable;
  const pid = encodeURIComponent(project.id);
  const back = encodeURIComponent(here);

  const QUESTIONS = {
    confirm: `Confirm ${project.name}? Every booking on it becomes confirmed.`,
    mark_lost: `Mark ${project.name} lost? Its bookings stay but count nowhere except this page.`,
    close: `Close ${project.name}? Nothing about it can change after that.`,
  };
  const actionButtons = [];
  if (canPlan && project.actions.confirm) actionButtons.push(`<button type="button" class="primary" data-testid="project-confirm" onclick="askAction('confirm')">Confirm</button>`);
  if (canPlan && project.actions.mark_lost) actionButtons.push(`<button type="button" data-testid="project-mark-lost" onclick="askAction('mark_lost')">Mark lost</button>`);
  if (canPlan && project.actions.close) actionButtons.push(`<button type="button" data-testid="project-close" onclick="askAction('close')">Close</button>`);
  if (edit) actionButtons.push(`<button type="button" data-testid="project-edit" onclick="openEditProject()">Edit</button>`);

  const actions = actionButtons.length
    ? `<div class="actions" data-testid="project-actions">${actionButtons.join('')}</div>
<p class="err" data-testid="project-action-error" id="project-action-error"></p>
<div class="confirm" data-testid="project-action-panel" id="project-action-panel" hidden>
  <p data-testid="project-action-question" id="project-action-question"></p>
  <button type="button" class="primary" data-testid="project-action-confirm" onclick="runAction()">Yes</button>
  <button type="button" data-testid="project-action-cancel" onclick="document.getElementById('project-action-panel').hidden = true">Cancel</button>
</div>`
    : '';

  const editForm = edit
    ? `<form class="panel" id="project-edit-form" data-testid="project-edit-form" hidden novalidate onsubmit="saveProject(event)">
  <h2>Edit project</h2>
  <p class="err" data-testid="project-edit-error" id="project-edit-error"></p>
  <label for="pe-name">Name</label><input type="text" id="pe-name" data-testid="project-edit-name" maxlength="200" value="${esc(project.name)}">
  <label for="pe-client">Client (optional)</label><input type="text" id="pe-client" data-testid="project-edit-client" maxlength="200" value="${esc(project.client || '')}">
  <div class="actions">
    <button type="submit" class="primary" data-testid="project-edit-save">Save</button>
    <button type="button" data-testid="project-edit-cancel" onclick="document.getElementById('project-edit-form').hidden = true">Cancel</button>
  </div>
</form>`
    : '';

  const phaseKeys = uniqueKeys(project.phases, (ph) => slug(ph.name));
  const phaseRows = project.phases
    .map((ph, i) => {
      const k = phaseKeys[i];
      const controls = edit
        ? `<td><button type="button" data-testid="phase-edit-${k}" onclick="openEditPhase('${esc(ph.id)}')">Edit</button>
  <button type="button" data-testid="phase-delete-${k}" onclick="askDeletePhase('${esc(ph.id)}')">Delete</button></td>`
        : '';
      return `<tr data-testid="phase-row-${k}" data-phase-id="${esc(ph.id)}">
  <td data-testid="phase-name-${k}">${esc(ph.name)}</td>
  <td data-testid="phase-budget-${k}">${esc(ph.budget_text)}</td>
  <td data-testid="phase-confirmed-${k}">${esc(ph.confirmed_text)}</td>
  <td data-testid="phase-tentative-${k}">${esc(ph.tentative_text)}</td>
  <td data-testid="phase-left-${k}"${ph.left != null && ph.left < 0 ? ' class="neg"' : ''}>${esc(ph.left_text)}</td>
  <td data-testid="phase-used-${k}">${esc(ph.used_text)}</td>
  <td data-testid="phase-flag-${k}"${ph.flag ? ` class="flag flag-${esc(ph.flag)}"` : ''}>${esc(ph.flag_text)}</td>
  ${controls}
</tr>`;
    })
    .join('\n');

  const phaseTools = edit
    ? `<p><button type="button" data-testid="phase-add" onclick="openAddPhase()">Add phase</button></p>
<p class="err" data-testid="phase-error" id="phase-error"></p>
<div class="confirm" data-testid="phase-delete-panel" id="phase-delete-panel" hidden>
  <p data-testid="phase-delete-question" id="phase-delete-question"></p>
  <button type="button" data-testid="phase-delete-confirm" onclick="confirmDeletePhase()">Delete</button>
  <button type="button" data-testid="phase-delete-cancel" onclick="document.getElementById('phase-delete-panel').hidden = true">Cancel</button>
</div>
<form class="panel" id="phase-form" data-testid="phase-form" hidden novalidate onsubmit="savePhase(event)">
  <h2 data-testid="phase-form-heading" id="phase-form-heading">Add phase</h2>
  <p class="err" data-testid="phase-form-error" id="phase-form-error"></p>
  <input type="hidden" id="phf-id">
  <div class="row">
    <div><label for="phf-name">Name</label><input type="text" id="phf-name" data-testid="phase-form-name" maxlength="200"></div>
    <div><label for="phf-budget">Budget (hours, optional)</label><input type="text" inputmode="numeric" class="hours" id="phf-budget" data-testid="phase-form-budget"></div>
  </div>
  <div class="actions">
    <button type="submit" class="primary" data-testid="phase-form-save">Save</button>
    <button type="button" data-testid="phase-form-cancel" onclick="document.getElementById('phase-form').hidden = true">Cancel</button>
  </div>
</form>`
    : '';

  const bookingKeys = uniqueKeys(project.bookings, (b) => `${slug(b.person_name)}-${slug(b.phase_name)}`);
  const bookingRows = project.bookings
    .map((b, i) => {
      const k = bookingKeys[i];
      const editLink =
        canPlan && b.editable
          ? `<td><a class="btn" data-testid="project-booking-edit-${k}" href="/bookings/${encodeURIComponent(b.id)}/edit?back=${back}">Edit</a></td>`
          : canPlan && edit
            ? '<td></td>'
            : '';
      return `<tr data-testid="project-booking-row-${k}" data-booking-id="${esc(b.id)}">
  <td data-testid="project-booking-person-${k}">${esc(b.person_name)}${b.person_active ? '' : ' <span class="muted">(inactive)</span>'}</td>
  <td data-testid="project-booking-phase-${k}">${esc(b.phase_name)}</td>
  <td data-testid="project-booking-weeks-${k}">${esc(b.weeks_text)}</td>
  <td data-testid="project-booking-amount-${k}">${esc(b.amount_text)}</td>
  <td data-testid="project-booking-status-${k}">${esc(b.status_text)}</td>
  <td data-testid="project-booking-total-${k}">${esc(b.total_text)}</td>
  ${editLink}
</tr>`;
    })
    .join('\n');
  const addBooking = edit
    ? `<p><a class="btn primary" data-testid="project-add-booking" href="/bookings/new?project=${pid}&amp;back=${back}">Add booking</a></p>`
    : '';
  const bookingsTable = project.bookings.length
    ? `<div class="table-wrap"><table data-testid="project-bookings-table">
<thead><tr><th>Person</th><th>Phase</th><th>Weeks</th><th>Amount</th><th>Status</th><th>Total</th>${canPlan && edit ? '<th></th>' : ''}</tr></thead>
<tbody>${bookingRows}</tbody></table></div>`
    : `<p class="muted" data-testid="project-bookings-empty">No bookings yet.</p>`;

  const lostNote = project.lost_note ? `<p class="notice" data-testid="project-lost-notice">${esc(project.lost_note)}</p>` : '';

  const phasesData = project.phases.map((ph) => ({ id: ph.id, name: ph.name, budget_hours: ph.budget_hours }));

  return `<p><a href="/projects" data-testid="project-back">← Projects</a></p>
<h1 data-testid="project-heading">${esc(project.name)}</h1>
<p class="project-meta">
  <span>Client: <span data-testid="project-client">${esc(project.client || '')}</span></span> ·
  <span>Status: <span data-testid="project-status">${esc(project.status_text)}</span></span> ·
  <span>Budget: <span data-testid="project-total-budget">${esc(project.budget_text)}</span></span> ·
  <span>Booked: <span data-testid="project-total-booked">${esc(project.booked_text)}</span></span>
  <span data-testid="project-flag"${project.flag ? ` class="flag flag-${esc(project.flag)}"` : ''}>${esc(project.flag_text)}</span>
</p>
${actions}
${editForm}
<h2>Phases</h2>
${lostNote}
<div class="table-wrap"><table data-testid="phases-table">
<thead><tr><th>Phase</th><th>Budget</th><th>Confirmed</th><th>Tentative</th><th>Left</th><th>Used</th><th>Flag</th>${edit ? '<th></th>' : ''}</tr></thead>
<tbody>${phaseRows}</tbody></table></div>
${phaseTools}
<h2>Bookings</h2>
${addBooking}
${bookingsTable}
${jsonScript('project-data', { id: project.id, phases: phasesData, questions: QUESTIONS })}
<script>
const PROJECT = JSON.parse(document.getElementById('project-data').textContent);
const ACTION_PATHS = { confirm: 'confirm', mark_lost: 'mark-lost', close: 'close' };
let pendingAction = null, pendingPhase = null;
const el = (id) => document.getElementById(id);
function askAction(action) {
  showError('project-action-error', '');
  pendingAction = action;
  el('project-action-question').textContent = PROJECT.questions[action];
  el('project-action-panel').hidden = false;
}
async function runAction() {
  showError('project-action-error', '');
  try { await api('POST', '/api/projects/' + encodeURIComponent(PROJECT.id) + '/' + ACTION_PATHS[pendingAction], {}); location.reload(); }
  catch (e) { el('project-action-panel').hidden = true; showError('project-action-error', e.message); }
}
function openEditProject() { showError('project-edit-error', ''); el('project-edit-form').hidden = false; }
async function saveProject(ev) {
  ev.preventDefault();
  showError('project-edit-error', '');
  try { await api('PATCH', '/api/projects/' + encodeURIComponent(PROJECT.id), { name: el('pe-name').value, client: el('pe-client').value }); location.reload(); }
  catch (e) { showError('project-edit-error', e.message); }
}
function openAddPhase() {
  showError('phase-form-error', ''); showError('phase-error', '');
  el('phf-id').value = ''; el('phf-name').value = ''; el('phf-budget').value = '';
  el('phase-form-heading').textContent = 'Add phase';
  el('phase-form').hidden = false;
}
function openEditPhase(id) {
  showError('phase-form-error', ''); showError('phase-error', '');
  const ph = PROJECT.phases.find(p => p.id === id);
  el('phf-id').value = id; el('phf-name').value = ph.name; el('phf-budget').value = ph.budget_hours == null ? '' : ph.budget_hours;
  el('phase-form-heading').textContent = 'Edit phase';
  el('phase-form').hidden = false;
}
async function savePhase(ev) {
  ev.preventDefault();
  showError('phase-form-error', '');
  const body = { name: el('phf-name').value, budget: el('phf-budget').value.trim() };
  try {
    if (el('phf-id').value) await api('PATCH', '/api/phases/' + encodeURIComponent(el('phf-id').value), body);
    else await api('POST', '/api/projects/' + encodeURIComponent(PROJECT.id) + '/phases', body);
    location.reload();
  } catch (e) { showError('phase-form-error', e.message); }
}
function askDeletePhase(id) {
  showError('phase-error', '');
  pendingPhase = id;
  const ph = PROJECT.phases.find(p => p.id === id);
  el('phase-delete-question').textContent = 'Delete the ' + ph.name + ' phase?';
  el('phase-delete-panel').hidden = false;
}
async function confirmDeletePhase() {
  showError('phase-error', '');
  try { await api('DELETE', '/api/phases/' + encodeURIComponent(pendingPhase)); location.reload(); }
  catch (e) { el('phase-delete-panel').hidden = true; showError('phase-error', e.message); }
}
</script>`;
}

// ---------------------------------------------------------------- Who has time (screen 6)

function whoHasTimeUrl(q) {
  const p = new URLSearchParams();
  if (q.skill) p.set('skill', q.skill);
  if (q.first_week) p.set('first_week', q.first_week);
  if (q.last_week) p.set('last_week', q.last_week);
  p.set('count_tentative', q.count_tentative ? '1' : '0');
  return `/who-has-time?${p.toString()}`;
}

/**
 * values: what was typed ({skill, first_week, last_week, count_tentative});
 * result: whohastime.search() or null; error: the server's message or null.
 */
function whoHasTimePage(ctx, { skills, values, result, error, canBook }) {
  const skillOptions = [`<option value="">Any skill</option>`]
    .concat(skills.map((s) => `<option value="${esc(s.id)}"${s.id === values.skill ? ' selected' : ''}>${esc(s.name)}</option>`))
    .join('');

  let results = '';
  if (result) {
    const here = whoHasTimeUrl({
      skill: result.skill ? result.skill.id : '',
      first_week: result.first_week,
      last_week: result.last_week,
      count_tentative: result.count_tentative,
    });
    const weekHeads = result.weeks
      .map((w) => `<th data-testid="wht-week-header-${esc(w.week)}">${esc(w.label)}</th>`)
      .join('');
    const keys = uniqueKeys(result.rows, (r) => slug(r.name));
    const rows = result.rows
      .map((r, i) => {
        const k = keys[i];
        const weekCells = r.weeks
          .map(
            (w) =>
              `<td class="wk${w.free < 0 ? ' neg' : ''}" data-testid="wht-week-${k}-${esc(w.week)}" data-negative="${w.free < 0}">${esc(w.text)}</td>`
          )
          .join('');
        const book = canBook
          ? `<td><a class="btn" data-testid="wht-book-${k}" href="/bookings/new?person=${encodeURIComponent(r.person_id)}&amp;first_week=${esc(result.first_week)}&amp;last_week=${esc(result.last_week)}&amp;back=${encodeURIComponent(here)}">Book</a></td>`
          : '';
        return `<tr data-testid="wht-row-${k}" data-person-id="${esc(r.person_id)}">
  <td data-testid="wht-name-${k}">${esc(r.name)}</td>
  <td data-testid="wht-title-${k}">${esc(r.title || '')}</td>
  <td data-testid="wht-skills-${k}">${esc(r.skills_text)}</td>
  <td data-testid="wht-capacity-${k}">${esc(r.capacity_text)}</td>
  <td data-testid="wht-confirmed-${k}">${esc(r.confirmed_text)}</td>
  <td data-testid="wht-tentative-${k}">${esc(r.tentative_text)}</td>
  <td data-testid="wht-free-${k}"${r.free < 0 ? ' class="neg"' : ''}>${esc(r.free_text)}</td>
  ${weekCells}
  ${book}
</tr>`;
      })
      .join('\n');
    const summary = `${result.skill ? result.skill.name : 'Any skill'} · ${result.weeks_label}${result.count_tentative ? '' : ' · tentative bookings not counted as busy'}`;
    results = result.rows.length
      ? `<p data-testid="wht-summary" class="muted">${esc(summary)}</p>
<div class="table-wrap"><table data-testid="wht-table">
<thead><tr><th>Name</th><th>Title</th><th>Skills</th><th>Capacity</th><th>Confirmed</th><th>Tentative</th><th>Free</th>${weekHeads}${canBook ? '<th></th>' : ''}</tr></thead>
<tbody>${rows}</tbody></table></div>`
      : `<p data-testid="wht-summary" class="muted">${esc(summary)}</p>
<p class="notice" data-testid="wht-empty">${esc(result.empty_text)}</p>`;
  }

  return `<h1>Who has time</h1>
<form class="panel" data-testid="wht-form" id="wht-form" method="get" action="/who-has-time" novalidate>
  <p class="err" data-testid="wht-error" id="wht-error">${esc(error || '')}</p>
  <input type="hidden" name="searched" value="1">
  <label for="wht-skill">Skill</label>
  <select id="wht-skill" name="skill" data-testid="wht-skill">${skillOptions}</select>
  <div class="row">
    <div><label for="wht-first">First week (Monday)</label><input type="date" id="wht-first" name="first_week" data-testid="wht-first-week" value="${esc(values.first_week || '')}"></div>
    <div><label for="wht-last">Last week (Monday)</label><input type="date" id="wht-last" name="last_week" data-testid="wht-last-week" value="${esc(values.last_week || '')}"></div>
  </div>
  <label><input type="checkbox" id="wht-tentative" name="count_tentative" value="1" data-testid="wht-count-tentative"${values.count_tentative ? ' checked' : ''}> Count tentative bookings as busy</label>
  <div class="actions"><button type="submit" class="primary" data-testid="wht-search">Search</button></div>
</form>
${results}
<script>
document.getElementById('wht-first').addEventListener('change', () => {
  const f = document.getElementById('wht-first').value, l = document.getElementById('wht-last');
  if (f && (!l.value || l.value < f)) l.value = f;
});
</script>`;
}

module.exports = { projectsPage, projectPage, whoHasTimePage, whoHasTimeUrl };
