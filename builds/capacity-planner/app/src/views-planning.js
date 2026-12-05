'use strict';
// Phase 2 screens: Schedule (1) with the week detail panel (2), the booking
// form (3) and Time off (7). Every button calls the JSON API and shows the
// server's message inline; forms keep what was typed when a save is refused.

const { esc, slug, jsonScript } = require('./views');

function scheduleUrl({ start, skill, person, week }) {
  const q = new URLSearchParams();
  if (start) q.set('start', start);
  if (skill) q.set('skill', skill);
  if (person) q.set('person', person);
  if (week) q.set('week', week);
  const s = q.toString();
  return `/${s ? `?${s}` : ''}${person ? '#week-detail' : ''}`;
}

/** Unique testid suffixes for booking lines: project-phase, then -2, -3 for repeats. */
function lineKeys(items, keyOf) {
  const seen = new Map();
  return items.map((it) => {
    const base = keyOf(it);
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  });
}

// ---------------------------------------------------------------- Schedule

function weekDetailPanel(detail, { canBook, back, closeUrl }) {
  const days = detail.days
    .map((d) => `<li data-testid="week-detail-day-${esc(d.date)}">${esc(d.text)}</li>`)
    .join('');
  const keys = lineKeys(detail.bookings, (b) => `${slug(b.project_name)}-${slug(b.phase_name)}`);
  const bookings = detail.bookings
    .map((b, i) => {
      const k = keys[i];
      const edit =
        canBook && b.editable
          ? ` <a class="btn" data-testid="week-detail-edit-${k}" href="/bookings/${encodeURIComponent(b.id)}/edit?back=${encodeURIComponent(back)}">Edit</a>`
          : '';
      return `<li data-testid="week-detail-booking-row-${k}" data-booking-id="${esc(b.id)}"><span data-testid="week-detail-booking-${k}">${esc(b.text)}</span>${edit}</li>`;
    })
    .join('');
  const add = canBook
    ? `<a class="btn primary" data-testid="week-detail-add-booking" href="/bookings/new?person=${encodeURIComponent(detail.person.id)}&amp;week=${esc(detail.week)}&amp;back=${encodeURIComponent(back)}">Add booking</a>`
    : '';
  return `<section class="panel" id="week-detail" data-testid="week-detail" data-person-id="${esc(detail.person.id)}" data-week="${esc(detail.week)}">
  <h2 data-testid="week-detail-heading">${esc(detail.heading)}</h2>
  <ul class="lines" data-testid="week-detail-days">${days}</ul>
  <p data-testid="week-detail-capacity"><strong>${esc(detail.capacity_text)}</strong></p>
  <ul class="lines" data-testid="week-detail-bookings">${bookings || '<li class="muted" data-testid="week-detail-no-bookings">No bookings this week.</li>'}</ul>
  <p data-testid="week-detail-booked"><strong>${esc(detail.booked_text)}</strong></p>
  <p><span data-testid="week-detail-status" class="st ${detail.status ? `st-${detail.status}` : ''}" style="display:inline-block">${esc(detail.status_text)}</span></p>
  <div class="actions">${add}<a class="btn" data-testid="week-detail-close" href="${esc(closeUrl)}">Close</a></div>
</section>`;
}

function schedulePage(ctx, { viewer, grid, skills, skillId, detail, canBook, params }) {
  const base = { start: params.start, skill: skillId };
  const prev = scheduleUrl({ ...base, start: shiftWeeks(grid.start, -4) });
  const next = scheduleUrl({ ...base, start: shiftWeeks(grid.start, 4) });
  const thisWeek = scheduleUrl({ skill: skillId });
  const here = scheduleUrl({ start: params.start, skill: skillId, person: params.person, week: params.week });
  const backHere = scheduleUrl({ start: params.start, skill: skillId });

  const skillOptions = [`<option value="">Any skill</option>`]
    .concat(skills.map((s) => `<option value="${esc(s.id)}"${s.id === skillId ? ' selected' : ''}>${esc(s.name)}</option>`))
    .join('');

  const headCells = grid.weeks
    .map((w) => `<th class="${w.current ? 'current' : ''}" data-testid="schedule-week-${esc(w.week)}" data-current="${w.current}">${esc(w.label)}</th>`)
    .join('');

  const rows = grid.rows
    .map((r) => {
      const s = slug(r.person.name);
      const me = r.person.id === viewer.id;
      const cells = r.cells
        .map((c, i) => {
          const href = scheduleUrl({ start: params.start, skill: skillId, person: r.person.id, week: c.week });
          return `<td class="${grid.weeks[i].current ? 'current' : ''}" data-testid="cell-${s}-${esc(c.week)}" data-status="${esc(c.status || '')}">
<a class="cell" href="${esc(href)}" data-testid="cell-link-${s}-${esc(c.week)}"><span data-testid="cell-hours-${s}-${esc(c.week)}">${esc(c.text)}</span>
<span class="st ${c.status ? `st-${c.status}` : ''}" data-testid="cell-status-${s}-${esc(c.week)}">${esc(c.status_label)}</span></a></td>`;
        })
        .join('');
      const tent = r.eight_weeks.tentative_text
        ? `<span class="sub" data-testid="cell-8w-tentative-${s}">${esc(r.eight_weeks.tentative_text)}</span>`
        : '';
      return `<tr class="${me ? 'me' : ''}" data-testid="schedule-row-${s}" data-person-id="${esc(r.person.id)}" data-me="${me}">
<td class="person"><span data-testid="schedule-person-name-${s}">${esc(r.person.name)}</span><span class="sub" data-testid="schedule-person-sub-${s}">${esc(r.subtitle)}</span></td>
${cells}
<td data-testid="cell-8w-${s}"><span data-testid="cell-8w-util-${s}">${esc(r.eight_weeks.text)}</span>${tent}</td></tr>`;
    })
    .join('\n');

  const teamCells = grid.team.cells
    .map(
      (c, i) => `<td class="${grid.weeks[i].current ? 'current' : ''}" data-testid="team-cell-${esc(c.week)}"><span data-testid="team-hours-${esc(c.week)}">${esc(c.text)}</span>
<span class="sub" data-testid="team-util-${esc(c.week)}">${esc(c.utilization_text)}</span></td>`
    )
    .join('');
  const teamRow = `<tr class="team" data-testid="team-row"><td class="person">Team</td>${teamCells}
<td data-testid="team-8w"><span data-testid="team-8w-util">${esc(grid.team.eight_weeks.text)}</span><span class="sub" data-testid="team-8w-tentative">${esc(grid.team.eight_weeks.tentative_text)}</span></td></tr>`;

  const table = grid.rows.length
    ? `<div class="table-wrap"><table class="grid" data-testid="schedule-table">
<thead><tr><th class="person">Person</th>${headCells}<th data-testid="schedule-8w-header">8 weeks</th></tr></thead>
<tbody>${rows}
${teamRow}</tbody></table></div>`
    : `<p class="notice" data-testid="schedule-empty">Nobody on the schedule has this skill.</p>`;

  const addBooking = canBook
    ? `<a class="btn primary" data-testid="schedule-add-booking" href="/bookings/new?back=${encodeURIComponent(backHere)}">Add booking</a>`
    : '';

  return `<h1>Schedule</h1>
<div class="controls">
  <a class="btn" data-testid="schedule-prev" href="${esc(prev)}">Previous 4 weeks</a>
  <a class="btn" data-testid="schedule-this-week" href="${esc(thisWeek)}">This week</a>
  <a class="btn" data-testid="schedule-next" href="${esc(next)}">Next 4 weeks</a>
  <label>Skill <select data-testid="schedule-skill-filter" onchange="filterSkill(this.value)">${skillOptions}</select></label>
  ${addBooking}
</div>
${detail ? weekDetailPanel(detail, { canBook, back: here, closeUrl: backHere }) : ''}
${table}
<script>
function filterSkill(id) {
  const q = new URLSearchParams(location.search);
  q.delete('person'); q.delete('week');
  if (id) q.set('skill', id); else q.delete('skill');
  const s = q.toString();
  location.href = '/' + (s ? '?' + s : '');
}
</script>`;
}

function shiftWeeks(monday, n) {
  const [y, m, d] = monday.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 7 * n));
  return dt.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- Booking form

function bookingFormPage(ctx, { mode, options, initial, back, readOnlyMessage, booking }) {
  const backUrl = back || '/';
  if (readOnlyMessage) {
    return `<h1>Edit booking</h1>
<p class="err" data-testid="page-error">${esc(readOnlyMessage)}</p>
${booking ? `<p data-testid="booking-summary">${esc(`${booking.person_name} · ${booking.project_name} (${booking.phase_name}) · ${booking.amount} · ${booking.tentative ? 'Tentative' : 'Confirmed'}`)}</p>` : ''}
<p><a class="btn" data-testid="booking-cancel" href="${esc(backUrl)}">Back</a></p>`;
  }
  const people = options.people.slice();
  if (initial.person_id && !people.some((p) => p.id === initial.person_id) && initial.person_name) {
    people.push({ id: initial.person_id, name: `${initial.person_name} (not on the schedule)` });
  }
  const personOptions = [`<option value="">Pick a person</option>`]
    .concat(people.map((p) => `<option value="${esc(p.id)}"${p.id === initial.person_id ? ' selected' : ''}>${esc(p.name)}</option>`))
    .join('');
  const projectOptions = [`<option value="">Pick a project</option>`]
    .concat(
      options.projects.map(
        (p) => `<option value="${esc(p.id)}" data-status="${esc(p.status)}"${p.id === initial.project_id ? ' selected' : ''}>${esc(p.name)}${p.status === 'tentative' ? ' (tentative)' : ''}</option>`
      )
    )
    .join('');
  const heading = mode === 'edit' ? 'Edit booking' : 'Add booking';
  const del =
    mode === 'edit'
      ? `<button type="button" data-testid="booking-delete" onclick="askDelete()">Delete</button>`
      : '';
  return `<h1 data-testid="booking-form-heading">${heading}</h1>
<form class="panel" id="booking-form" data-testid="booking-form" novalidate onsubmit="saveBooking(event)">
  <p class="err" data-testid="booking-form-error" id="booking-form-error"></p>
  <input type="hidden" id="bf-id" data-testid="booking-id" value="${esc(initial.id || '')}">
  <input type="hidden" id="bf-updated-at" data-testid="booking-updated-at" value="${esc(initial.updated_at || '')}">
  <label for="bf-person">Person</label>
  <select id="bf-person" data-testid="booking-person">${personOptions}</select>
  <div class="row">
    <div><label for="bf-project">Project</label><select id="bf-project" data-testid="booking-project">${projectOptions}</select></div>
    <div><label for="bf-phase">Phase</label><select id="bf-phase" data-testid="booking-phase"></select></div>
  </div>
  <div class="row">
    <div><label for="bf-first">First week (Monday)</label><input type="date" id="bf-first" data-testid="booking-first-week" value="${esc(initial.first_week || '')}"></div>
    <div><label for="bf-last">Last week (Monday)</label><input type="date" id="bf-last" data-testid="booking-last-week" value="${esc(initial.last_week || '')}"></div>
  </div>
  <div class="row">
    <div><label for="bf-hours">Hours</label><input type="text" inputmode="decimal" class="hours" id="bf-hours" data-testid="booking-hours" value="${esc(initial.hours == null ? '' : initial.hours)}"></div>
    <div><label for="bf-unit">&nbsp;</label><select id="bf-unit" data-testid="booking-unit">
      <option value="per_day"${initial.unit === 'per_day' ? ' selected' : ''}>a day</option>
      <option value="per_week"${initial.unit === 'per_week' ? ' selected' : ''}>a week</option></select></div>
  </div>
  <label><input type="checkbox" id="bf-tentative" data-testid="booking-tentative"${initial.tentative ? ' checked' : ''}> Tentative</label>
  <span class="muted" id="bf-tentative-note" data-testid="booking-tentative-note"></span>
  <label for="bf-note">Note (optional)</label>
  <textarea id="bf-note" data-testid="booking-note" rows="2" maxlength="400">${esc(initial.note || '')}</textarea>

  <div class="preview" data-testid="booking-preview" aria-live="polite">
    <strong>Preview</strong>
    <p class="muted" data-testid="booking-preview-hint" id="bf-preview-hint">Pick a person, phase, weeks and hours to see the preview.</p>
    <p class="err" data-testid="booking-preview-error" id="booking-preview-error"></p>
    <ul class="lines" data-testid="booking-preview-weeks" id="bf-preview-weeks"></ul>
    <p data-testid="booking-preview-phase" id="bf-preview-phase"></p>
  </div>

  <div class="actions">
    <button type="submit" class="primary" data-testid="booking-save">Save</button>
    <a class="btn" data-testid="booking-cancel" href="${esc(backUrl)}">Cancel</a>
    ${del}
  </div>
  <div class="confirm" data-testid="booking-delete-panel" id="bf-delete-panel" hidden>
    <p data-testid="booking-delete-question">Delete this booking?</p>
    <button type="button" data-testid="booking-delete-confirm" onclick="confirmDelete()">Delete</button>
    <button type="button" data-testid="booking-delete-cancel" onclick="document.getElementById('bf-delete-panel').hidden = true">Cancel</button>
  </div>
</form>
${jsonScript('booking-options', options)}
${jsonScript('booking-initial', { phase_id: initial.phase_id || '', back: backUrl, mode })}
<script>
const OPTIONS = JSON.parse(document.getElementById('booking-options').textContent);
const INITIAL = JSON.parse(document.getElementById('booking-initial').textContent);
const $ = (id) => document.getElementById(id);
let userTentative = $('bf-tentative').checked;
let previewTimer = null, previewSeq = 0;

function currentProject() { return OPTIONS.projects.find(p => p.id === $('bf-project').value) || null; }
function fillPhases(selectId) {
  const project = currentProject();
  const sel = $('bf-phase');
  sel.innerHTML = '';
  const phases = project ? project.phases : [];
  if (!project) sel.appendChild(new Option('Pick a project first', ''));
  for (const ph of phases) sel.appendChild(new Option(ph.name, ph.id));
  if (selectId && phases.some(ph => ph.id === selectId)) sel.value = selectId;
  syncTentative();
}
function syncTentative() {
  const project = currentProject();
  const box = $('bf-tentative');
  if (project && project.status === 'tentative') {
    box.checked = true; box.disabled = true;
    $('bf-tentative-note').textContent = project.name + ' is tentative, so its bookings are too.';
  } else {
    box.disabled = false; box.checked = userTentative;
    $('bf-tentative-note').textContent = '';
  }
}
function body() {
  return {
    booking_id: $('bf-id').value || undefined,
    person_id: $('bf-person').value,
    phase_id: $('bf-phase').value,
    first_week: $('bf-first').value,
    last_week: $('bf-last').value,
    hours: $('bf-hours').value.trim(),
    unit: $('bf-unit').value,
    tentative: $('bf-tentative').checked,
    note: $('bf-note').value,
    updated_at: $('bf-updated-at').value || undefined,
  };
}
function clearPreview() {
  $('bf-preview-weeks').innerHTML = '';
  $('bf-preview-phase').textContent = '';
  showError('booking-preview-error', '');
}
function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(runPreview, 200); }
async function runPreview() {
  const b = body();
  const ready = b.person_id && b.phase_id && b.first_week && b.hours;
  $('bf-preview-hint').hidden = !!ready;
  if (!ready) { clearPreview(); return; }
  const seq = ++previewSeq;
  try {
    const p = await api('POST', '/api/bookings/preview', b);
    if (seq !== previewSeq) return;
    clearPreview();
    for (const w of p.weeks) {
      const li = document.createElement('li');
      li.setAttribute('data-testid', 'booking-preview-week-' + w.week);
      li.setAttribute('data-status', w.status || '');
      li.textContent = w.text;
      $('bf-preview-weeks').appendChild(li);
    }
    $('bf-preview-phase').textContent = p.phase.text;
  } catch (e) {
    if (seq !== previewSeq) return;
    clearPreview();
    showError('booking-preview-error', e.message);
  }
}
async function saveBooking(ev) {
  ev.preventDefault();
  showError('booking-form-error', '');
  const b = body();
  delete b.booking_id;
  try {
    if ($('bf-id').value) await api('PATCH', '/api/bookings/' + encodeURIComponent($('bf-id').value), b);
    else await api('POST', '/api/bookings', b);
    location.href = INITIAL.back;
  } catch (e) { showError('booking-form-error', e.message); }
}
function askDelete() { showError('booking-form-error', ''); $('bf-delete-panel').hidden = false; }
async function confirmDelete() {
  showError('booking-form-error', '');
  try { await api('DELETE', '/api/bookings/' + encodeURIComponent($('bf-id').value)); location.href = INITIAL.back; }
  catch (e) { $('bf-delete-panel').hidden = true; showError('booking-form-error', e.message); }
}
$('bf-project').addEventListener('change', () => { fillPhases(''); schedulePreview(); });
$('bf-tentative').addEventListener('change', () => { if (!$('bf-tentative').disabled) userTentative = $('bf-tentative').checked; schedulePreview(); });
$('bf-first').addEventListener('change', () => { if (!$('bf-last').value || $('bf-last').value < $('bf-first').value) $('bf-last').value = $('bf-first').value; schedulePreview(); });
for (const id of ['bf-person', 'bf-phase', 'bf-last', 'bf-unit']) $(id).addEventListener('change', schedulePreview);
for (const id of ['bf-hours', 'bf-note', 'bf-first', 'bf-last']) $(id).addEventListener('input', schedulePreview);
fillPhases(INITIAL.phase_id);
runPreview();
</script>`;
}

// ---------------------------------------------------------------- Time off

function timeOffRows(list, kind) {
  const keys = lineKeys(list, (t) => `${slug(t.person_name)}-${t.start_date}`);
  const items = list
    .map((t, i) => {
      const k = keys[i];
      const del = t.can_remove
        ? ` <button type="button" data-testid="time-off-delete-${k}" onclick="askRemove('${esc(t.id)}', ${esc(JSON.stringify(`Remove ${t.person_name}'s time off, ${t.range}?`))})">Delete</button>`
        : '';
      return `<li data-testid="time-off-row-${k}" data-time-off-id="${esc(t.id)}"><span data-testid="time-off-text-${k}">${esc(t.text)}</span>${del}</li>`;
    })
    .join('');
  return items || `<li class="muted" data-testid="time-off-${kind}-empty">${kind === 'upcoming' ? 'No upcoming time off.' : 'No time off in the last 365 days.'}</li>`;
}

function timeOffPage(ctx, { viewer, list, people, isPlanner }) {
  const personOptions = people
    .map((p) => `<option value="${esc(p.id)}"${p.id === viewer.id ? ' selected' : ''}>${esc(p.name)}</option>`)
    .join('');
  return `<h1>Time off</h1>
<p class="err" data-testid="time-off-error" id="time-off-error"></p>
<div class="confirm" data-testid="time-off-delete-panel" id="to-delete-panel" hidden>
  <p data-testid="time-off-delete-question" id="to-delete-question"></p>
  <button type="button" data-testid="time-off-delete-confirm" onclick="confirmRemove()">Remove</button>
  <button type="button" data-testid="time-off-delete-cancel" onclick="document.getElementById('to-delete-panel').hidden = true">Cancel</button>
</div>
<h2>Upcoming</h2>
<ul class="lines panel" data-testid="time-off-upcoming">${timeOffRows(list.upcoming, 'upcoming')}</ul>
<h2>Past</h2>
<ul class="lines panel" data-testid="time-off-past">${timeOffRows(list.past, 'past')}</ul>

<form class="panel" id="time-off-form" data-testid="time-off-form" novalidate onsubmit="addTimeOff(event)">
  <h2>Add time off</h2>
  <p class="err" data-testid="time-off-form-error" id="time-off-form-error"></p>
  <label for="to-person">Person</label>
  <select id="to-person" data-testid="time-off-person"${isPlanner ? '' : ' disabled'}>${personOptions}</select>
  <div class="row">
    <div><label for="to-start">First day</label><input type="date" id="to-start" data-testid="time-off-start"></div>
    <div><label for="to-end">Last day</label><input type="date" id="to-end" data-testid="time-off-end"></div>
  </div>
  <label><input type="radio" name="to-kind" value="full" data-testid="time-off-kind-full" checked onchange="syncKind()"> Full days</label>
  <label><input type="radio" name="to-kind" value="part" data-testid="time-off-kind-part" onchange="syncKind()"> Part day:
    <input type="text" inputmode="decimal" class="hours" id="to-hours" data-testid="time-off-hours" disabled> hours a day</label>
  <div class="actions"><button type="submit" data-testid="time-off-save">Add time off</button></div>
</form>
<script>
let pendingRemove = null;
function syncKind() {
  const part = document.querySelector('input[name=to-kind]:checked').value === 'part';
  document.getElementById('to-hours').disabled = !part;
}
document.getElementById('to-start').addEventListener('change', () => {
  const s = document.getElementById('to-start').value, e = document.getElementById('to-end');
  if (s && (!e.value || e.value < s)) e.value = s;
});
async function addTimeOff(ev) {
  ev.preventDefault();
  showError('time-off-form-error', '');
  const part = document.querySelector('input[name=to-kind]:checked').value === 'part';
  const body = {
    person_id: document.getElementById('to-person').value,
    start_date: document.getElementById('to-start').value,
    end_date: document.getElementById('to-end').value,
    kind: part ? 'part' : 'full',
    part_day_hours: part ? document.getElementById('to-hours').value.trim() : null,
  };
  try { await api('POST', '/api/time-off', body); location.reload(); }
  catch (e) { showError('time-off-form-error', e.message); }
}
function askRemove(id, question) {
  showError('time-off-error', '');
  pendingRemove = id;
  document.getElementById('to-delete-question').textContent = question;
  document.getElementById('to-delete-panel').hidden = false;
}
async function confirmRemove() {
  showError('time-off-error', '');
  try { await api('DELETE', '/api/time-off/' + encodeURIComponent(pendingRemove)); location.reload(); }
  catch (e) { document.getElementById('to-delete-panel').hidden = true; showError('time-off-error', e.message); }
}
</script>`;
}

module.exports = { schedulePage, weekDetailPanel, bookingFormPage, timeOffPage, scheduleUrl };
