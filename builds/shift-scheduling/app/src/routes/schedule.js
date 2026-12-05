// Schedule (section 9, screen 1): the manager's week grid with add, edit,
// assign, open, copy last week and publish; a read-only published schedule for
// staff (R3); the event log. All conflict checks (section 6), override notes
// (R4), publishing (R2) and labor cost (R6) run on the server.

import { html, raw, options } from '../html.js';
import { newId, logEvent, tx, getSettings } from '../db.js';
import { now } from '../clock.js';
import { flushQueued } from '../notify.js';
import { fmtMoney, fmtHours, firstName } from '../rules.js';
import {
  addDays, fmtDate, fmtDayDate, fmtInstant, isDateStr, mondayOf, quarterHourTimes, toLocal, weekdayOf,
} from '../time.js';
import {
  announceOpenShift, cancelPendingRequests, checkShift, copyWeekInto, describeShift, emailShiftChanged,
  getWeekByStart, hoursText, overrideNoteError, OVERRIDE_MAX, OVERRIDE_MIN, publishEmails, publishProblems,
  shiftCostCents, shiftInstants, shiftLocal, shiftMinutes, weekShifts, weekSummary,
} from '../schedule.js';

const TIMES = quarterHourTimes();

function currentMonday(ctx) {
  return mondayOf(toLocal(now(), ctx.tz).date);
}

function parseWeekParam(v) {
  const s = String(v || '');
  return isDateStr(s) ? mondayOf(s) : null;
}

// Managers land on the first draft week from this week on, else this week.
function defaultManagerWeek(ctx) {
  const cur = currentMonday(ctx);
  const draft = ctx.db.prepare("SELECT week_start FROM week WHERE status = 'draft' AND week_start >= ? ORDER BY week_start LIMIT 1").get(cur);
  return draft ? draft.week_start : cur;
}

const weekUrl = (ws) => `/schedule?week=${ws}`;
const timeRange = (l) => `${l.start}–${l.end}`;

function activePeopleWithPositions(db) {
  const people = db.prepare('SELECT id, name, active, max_weekly_minutes FROM person ORDER BY name').all();
  const pos = new Map();
  for (const r of db.prepare('SELECT pp.person_id, p.name FROM person_position pp JOIN position p ON p.id = pp.position_id ORDER BY p.name').all()) {
    if (!pos.has(r.person_id)) pos.set(r.person_id, []);
    pos.get(r.person_id).push(r.name);
  }
  return people.map((p) => ({ ...p, positions: pos.get(p.id) || [] }));
}

function weekNav(ws, week, extra = '', { badge = true } = {}) {
  return html`<div class="weekbar">
  <a class="button secondary small" href="${weekUrl(addDays(ws, -7))}" aria-label="Previous week">&larr; ${fmtDate(addDays(ws, -7))}</a>
  <h1>Week of ${fmtDate(ws)} ${!badge ? '' : week ? (week.status === 'published' ? html`<span class="badge ok">Published</span>` : html`<span class="badge warn">Draft</span>`) : html`<span class="badge">Not started</span>`}</h1>
  <a class="button secondary small" href="${weekUrl(addDays(ws, 7))}" aria-label="Next week">${fmtDate(addDays(ws, 7))} &rarr;</a>
  ${extra}
</div>`;
}

// ---------------------------------------------------------------- Manager grid

export function managerSchedulePage(ctx, { weekStart = null, problems = [] } = {}) {
  const { db } = ctx;
  const settings = getSettings(db);
  const ws = weekStart || parseWeekParam(ctx.url.searchParams.get('week')) || defaultManagerWeek(ctx);
  const week = getWeekByStart(db, ws);
  ctx.wide = true;

  if (!week || !db.prepare('SELECT 1 FROM shift WHERE week_id = ? LIMIT 1').get(week.id)) {
    const prev = getWeekByStart(db, addDays(ws, -7));
    const prevCount = prev ? db.prepare('SELECT COUNT(*) n FROM shift WHERE week_id = ?').get(prev.id).n : 0;
    const canStart = !week || week.status === 'draft';
    return ctx.page(`Week of ${fmtDate(ws)}`, html`
${weekNav(ws, week)}
${problems.length ? problemBox(problems) : ''}
<div class="card">
  <p style="margin-top:0">${week ? `The week of ${fmtDate(ws)} has no shifts yet.` : `There is no schedule for the week of ${fmtDate(ws)} yet.`}</p>
  ${canStart ? html`<div class="actions">
    ${prevCount ? html`<form method="post" action="/weeks" class="inline"><input type="hidden" name="week_start" value="${ws}"><input type="hidden" name="mode" value="copy"><button type="submit">Copy last week (${fmtDate(prev.week_start)}, ${prevCount} shifts) into a new draft</button></form>` : ''}
    ${!week ? html`<form method="post" action="/weeks" class="inline"><input type="hidden" name="week_start" value="${ws}"><input type="hidden" name="mode" value="blank"><button type="submit" class="secondary">Start a blank draft</button></form>` : html`<a class="button secondary" href="/shifts/new?week=${ws}">Add a shift</a>`}
  </div>` : ''}
  ${!prevCount && canStart ? html`<p class="hint">Last week (${fmtDate(addDays(ws, -7))}) has no shifts to copy.</p>` : ''}
</div>
${week && week.status === 'draft' ? publishForm(week, 0) : ''}`, problems.length ? 422 : 200);
  }

  const sum = weekSummary(db, week, settings);
  const people = activePeopleWithPositions(db).filter((p) => p.active || sum.perPerson.has(p.id));
  const byCell = new Map();
  for (const s of sum.shifts) {
    const key = `${s.person_id || 'open'}|${s.local.date}`;
    if (!byCell.has(key)) byCell.set(key, []);
    byCell.get(key).push(s);
  }
  const openCount = sum.shifts.filter((s) => !s.person_id).length;
  const flagged = sum.shifts.filter((s) => s.checks.hard.length || s.needsNote).length;

  const block = (s) => {
    const marks = [];
    if (s.checks.hard.length) marks.push(html`<span class="mark hard" title="${s.checks.hard.join(' ')}">&#9888; Conflict</span>`);
    if (s.checks.warnings.length) {
      marks.push(s.override_note
        ? html`<span class="mark over" title="${s.checks.warnings.join(' ')} Override: ${s.override_note}">&#9888; Overridden</span>`
        : html`<span class="mark warn" title="${s.checks.warnings.join(' ')}">&#9888; Needs note</span>`);
    }
    for (const r of s.pending) marks.push(html`<span class="mark req">${r.kind} pending</span>`);
    const cls = ['shift', s.person_id ? '' : 'open', s.checks.hard.length ? 'hard' : s.checks.warnings.length ? 'warn' : ''].filter(Boolean).join(' ');
    const warnText = [...s.checks.hard, ...s.checks.warnings];
    return html`<a class="${cls}" href="/shifts/${s.id}">
  <span class="pos">${s.position_name}</span>
  <span class="t">${timeRange(s.local)}</span>
  <span class="cost">${fmtMoney(s.cost)}</span>
  ${marks}
  ${warnText.length ? html`<span class="why">${warnText.join(' ')}</span>` : ''}
</a>`;
  };

  const cell = (personId, date, personName) => {
    const list = byCell.get(`${personId || 'open'}|${date}`) || [];
    const q = new URLSearchParams({ week: ws, date, ...(personId ? { person: personId } : {}) });
    return html`<td>${list.map(block)}<a class="add" href="/shifts/new?${q.toString()}" aria-label="Add a shift for ${personName} on ${fmtDayDate(date)}">+</a></td>`;
  };

  const panel = people.map((p) => {
    const m = sum.perPerson.get(p.id) || 0;
    const over = m > p.max_weekly_minutes;
    return html`<li class="${over ? 'over' : ''}"><span>${p.name}${p.active ? '' : ' (inactive)'}</span><span class="num">${fmtHours(m)} / ${fmtHours(p.max_weekly_minutes)} h${over ? html` <span class="badge err">over</span>` : ''}</span></li>`;
  });

  ctx.page(`Week of ${fmtDate(ws)}`, html`
${weekNav(ws, week, html`<div class="weekactions"><a class="button small" href="/shifts/new?week=${ws}">Add shift</a><a class="button small secondary" href="/schedule/export.csv?week=${ws}" download>Export CSV</a><a class="button small secondary" href="/schedule/print?week=${ws}">Print</a></div>`)}
${problems.length ? problemBox(problems) : ''}
<p class="muted small">${week.status === 'published' ? html`Published ${fmtInstant(week.published_at, ctx.tz)}${week.published_by ? ` by ${db.prepare('SELECT name FROM person WHERE id = ?').get(week.published_by)?.name || ''}` : ''}. Changes are emailed to the people affected.` : 'Draft: staff cannot see this week until it is published.'}
${flagged ? html` <span class="badge err">${flagged} ${flagged === 1 ? 'shift needs' : 'shifts need'} attention</span>` : ''}</p>
<div class="sched">
<div class="gridwrap" tabindex="0" role="region" aria-label="Week grid">
<table class="grid">
<thead><tr><th scope="col">Person</th>${sum.days.map((d) => html`<th scope="col">${fmtDayDate(d)}</th>`)}</tr></thead>
<tbody>
<tr class="openrow"><th scope="row">Open shifts${openCount ? html` <span class="badge warn">${openCount}</span>` : ''}</th>${sum.days.map((d) => cell(null, d, 'open shifts'))}</tr>
${people.map((p) => html`<tr><th scope="row">${p.name}<span class="small muted">${p.positions.join(', ')}${p.active ? '' : ' (inactive)'}</span></th>${sum.days.map((d) => cell(p.id, d, p.name))}</tr>`)}
</tbody>
<tfoot>
<tr><th scope="row">Hours</th>${sum.days.map((d) => html`<td class="num">${fmtHours(sum.perDay[d].minutes)} h</td>`)}</tr>
<tr><th scope="row">Labor</th>${sum.days.map((d) => html`<td class="num">${fmtMoney(sum.perDay[d].cost)}</td>`)}</tr>
</tfoot>
</table>
</div>
<aside class="hours-panel card">
  <h2>Hours this week</h2>
  <ul>${panel}</ul>
  <p class="small muted">Scheduled hours against each person's maximum.</p>
</aside>
</div>
<p class="weektotal"><b>Week total: ${fmtHours(sum.totalMinutes)} hours, ${fmtMoney(sum.totalCost)} labor</b> <span class="muted">(${sum.shifts.length} shifts, ${openCount} open; open shifts are costed at the average wage of the people who hold the position)</span></p>
${week.status === 'draft' ? publishForm(week, sum.shifts.length) : ''}`, problems.length ? 422 : 200);
}

function problemBox(problems) {
  return html`<div class="errors" role="alert"><p style="margin:0 0 .5rem"><b>The week was not published.</b> Fix these first:</p><ul>${problems.map((p) => html`<li>${p}</li>`)}</ul></div>`;
}

function publishForm(week, count) {
  return html`<form method="post" action="/weeks/${week.id}/publish" class="card publish" onsubmit="return confirm('Publish the week of ${fmtDate(week.week_start)} and email everyone with shifts?')">
  <p style="margin-top:0">Publishing shows the week to staff, emails each person their shifts and announces open shifts to everyone eligible. A week with conflicts, or with warnings that have no override note, cannot be published.</p>
  <button type="submit"${count ? '' : raw(' disabled')}>Publish the week of ${fmtDate(week.week_start)}</button>
</form>`;
}

// ---------------------------------------------------------------- Staff view (R3)

function staffVisibleShifts(db, person, week) {
  const held = new Set(db.prepare('SELECT position_id FROM person_position WHERE person_id = ?').all(person.id).map((r) => r.position_id));
  return weekShifts(db, week.id).filter((s) => s.person_id === person.id || held.has(s.position_id));
}

function publishedWeeksLinks(ctx, ws) {
  const weeks = ctx.db.prepare("SELECT week_start FROM week WHERE status = 'published' AND week_start >= ? ORDER BY week_start LIMIT 8").all(addDays(currentMonday(ctx), -7));
  if (!weeks.length) return '';
  return html`<p class="small">Published weeks: ${weeks.map((w, i) => html`${i ? ', ' : ''}${w.week_start === ws ? html`<b>${fmtDate(w.week_start)}</b>` : html`<a href="${weekUrl(w.week_start)}">${fmtDate(w.week_start)}</a>`}`)}</p>`;
}

function staffSchedulePage(ctx) {
  const { db, person, tz } = ctx;
  const ws = parseWeekParam(ctx.url.searchParams.get('week')) || currentMonday(ctx);
  const week = getWeekByStart(db, ws);
  if (!week || week.status !== 'published') {
    return ctx.page('Schedule', html`
${weekNav(ws, null, '', { badge: false })}
${publishedWeeksLinks(ctx, ws)}
<p class="card">There is no published schedule for the week of ${fmtDate(ws)}.</p>`, ctx.url.searchParams.get('week') ? 404 : 200);
  }
  const shifts = staffVisibleShifts(db, person, week).map((s) => ({ ...s, local: shiftLocal(s, tz) }));
  const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  const names = new Map();
  for (const s of shifts) if (s.person_id) names.set(s.person_id, s.person_name);
  names.set(person.id, person.name);
  const rows = [...names].sort((a, b) => (a[0] === person.id ? -1 : b[0] === person.id ? 1 : a[1].localeCompare(b[1])));
  const cell = (pid, d) => html`<td>${shifts.filter((s) => (s.person_id || null) === pid && s.local.date === d).map((s) => html`<span class="shift${pid ? '' : ' open'}${pid === person.id ? ' mine' : ''}"><span class="pos">${s.position_name}</span><span class="t">${timeRange(s.local)}</span></span>`)}</td>`;
  const mine = shifts.filter((s) => s.person_id === person.id);
  ctx.wide = true;
  ctx.page('Schedule', html`
${weekNav(ws, week)}
${publishedWeeksLinks(ctx, ws)}
<h2>My shifts this week</h2>
${mine.length ? html`<ul class="mylist">${mine.map((s) => html`<li><b>${fmtDayDate(s.local.date)}</b> ${s.position_name}, ${s.local.start} to ${s.local.end}</li>`)}</ul>` : html`<p class="muted">You have no shifts this week.</p>`}
<h2>Schedule for your positions</h2>
<div class="gridwrap" tabindex="0" role="region" aria-label="Week grid">
<table class="grid">
<thead><tr><th scope="col">Person</th>${days.map((d) => html`<th scope="col">${fmtDayDate(d)}</th>`)}</tr></thead>
<tbody>
<tr class="openrow"><th scope="row">Open shifts</th>${days.map((d) => cell(null, d))}</tr>
${rows.map(([pid, name]) => html`<tr${pid === person.id ? raw(' class="me"') : ''}><th scope="row">${name}${pid === person.id ? ' (you)' : ''}</th>${days.map((d) => cell(pid, d))}</tr>`)}
</tbody>
</table>
</div>`);
}

// ---------------------------------------------------------------- Shift form

function readShiftForm(ctx, week) {
  const f = ctx.form;
  return {
    date: String(f.get('date') ?? ''),
    position_id: String(f.get('position_id') ?? ''),
    start_time: String(f.get('start_time') ?? ''),
    end_time: String(f.get('end_time') ?? ''),
    person_id: String(f.get('person_id') ?? ''),
    note: String(f.get('note') ?? '').trim(),
    override_note: String(f.get('override_note') ?? '').trim(),
    week_id: week.id,
  };
}

function validateShape(db, week, v, tz) {
  const errors = [];
  const days = Array.from({ length: 7 }, (_, i) => addDays(week.week_start, i));
  if (!days.includes(v.date)) errors.push(`Choose a day in the week of ${fmtDate(week.week_start)}.`);
  if (!db.prepare('SELECT 1 FROM position WHERE id = ?').get(v.position_id)) errors.push('Choose a position.');
  if (v.person_id && !db.prepare('SELECT 1 FROM person WHERE id = ?').get(v.person_id)) errors.push('Choose a person, or leave the shift open.');
  if (v.note.length > 200) errors.push('Keep the note under 200 characters.');
  let times = null;
  if (!TIMES.includes(v.start_time) || !TIMES.includes(v.end_time)) errors.push('Start and end times must be on 15-minute steps.');
  else if (!errors.length || days.includes(v.date)) {
    times = shiftInstants(v.date, v.start_time, v.end_time, tz);
    const m = shiftMinutes(times);
    if (m < 120 || m > 720) errors.push(`A shift lasts 2 to 12 hours; this one would be ${fmtHours(m)} hours.`);
  }
  return { errors, times };
}

function shiftFormPage(ctx, { week, shift = null, values, errors = [], hard = [], warnings = [], noteError = null, status = 200, onOpen = false }) {
  const { db, tz } = ctx;
  const isNew = !shift;
  const positions = db.prepare('SELECT * FROM position ORDER BY name').all();
  const people = activePeopleWithPositions(db).filter((p) => p.active || p.id === shift?.person_id);
  const days = Array.from({ length: 7 }, (_, i) => addDays(week.week_start, i));
  const templates = isNew ? db.prepare('SELECT t.*, p.name position_name FROM template t JOIN position p ON p.id = t.position_id ORDER BY t.name').all() : [];
  const wd = isDateStr(values.date) ? weekdayOf(values.date) : null;
  const tplLink = (t) => {
    const q = new URLSearchParams({ week: week.week_start, date: values.date || week.week_start, template: t.id, ...(values.person_id ? { person: values.person_id } : {}) });
    return html`<a class="button small secondary" href="/shifts/new?${q.toString()}">${t.name} (${t.position_name}, ${t.start_time}–${t.end_time})</a>`;
  };
  const tplForDay = templates.filter((t) => wd === null || JSON.parse(t.weekdays).includes(wd));
  const otherTpl = templates.filter((t) => !tplForDay.includes(t));
  const showOverride = warnings.length > 0;

  let costLine = '';
  let history = '';
  if (shift) {
    costLine = html`<p class="muted small">Cost: ${fmtMoney(shiftCostCents(db, shift))} (${hoursText(shiftMinutes(shift))}${shift.person_id ? '' : ', open shift at the position\'s average wage'}).${shift.override_note ? html` Current override note: “${shift.override_note}”.` : ''}</p>`;
    const events = db.prepare('SELECT e.*, p.name actor_name FROM event e LEFT JOIN person p ON p.id = e.actor_id WHERE e.shift_id = ? ORDER BY e.at DESC, e.rowid DESC').all(shift.id);
    history = html`<h2>History</h2>${events.length ? html`<ul class="history">${events.map((e) => html`<li>${eventLine(e, tz)}</li>`)}</ul>` : html`<p class="muted">No changes recorded since the seed.</p>`}`;
  }

  ctx.page(isNew ? 'Add shift' : 'Edit shift', html`
<p><a href="${weekUrl(week.week_start)}">&larr; Week of ${fmtDate(week.week_start)}</a></p>
<h1>${isNew ? 'Add shift' : 'Edit shift'} <span class="badge ${week.status === 'published' ? 'ok' : 'warn'}">${week.status === 'published' ? 'Published week' : 'Draft week'}</span></h1>
${shift ? html`<p class="muted">${shift.person_id ? db.prepare('SELECT name FROM person WHERE id = ?').get(shift.person_id).name : 'Open shift'}: ${describeShift(shift, tz, db.prepare('SELECT name FROM position WHERE id = ?').get(shift.position_id).name)}</p>${costLine}` : ''}
${isNew && templates.length ? html`<div class="card"><p style="margin-top:0"><b>Fill from a template</b>${wd ? ` (templates for ${fmtDayDate(values.date)} first)` : ''}, or fill in the form below for a blank shift.</p>
  <div class="actions" style="margin-top:.5rem">${tplForDay.map(tplLink)}</div>
  ${otherTpl.length ? html`<details><summary class="small">Other templates</summary><div class="actions">${otherTpl.map(tplLink)}</div></details>` : ''}
</div>` : ''}
${errors.length ? html`<div class="errors" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
${hard.length ? html`<div class="errors conflicts" role="alert"><p style="margin:0 0 .4rem"><b>Not saved. This assignment is refused:</b></p><ul>${hard.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
${warnings.length ? html`<div class="warnbox block" role="alert"><p style="margin:0 0 .4rem"><b>${onOpen ? `${warnings.length === 1 ? 'A warning applies' : 'Warnings apply'} to this shift:` : hard.length ? 'Also:' : 'Warning. Not saved yet:'}</b></p><ul>${warnings.map((e) => html`<li>${e}</li>`)}</ul>${!hard.length ? html`<p style="margin:.4rem 0 0">${onOpen ? 'Saving it again needs an override note, unless you change it so the warning no longer applies.' : 'To save anyway, add an override note below. Otherwise change the shift or cancel.'}</p>` : ''}</div>` : ''}
<form method="post" action="${isNew ? '/shifts' : `/shifts/${shift.id}`}" class="card">
  ${isNew ? html`<input type="hidden" name="week_id" value="${week.id}">` : ''}
  <label for="sh-date">Day</label>
  <select id="sh-date" name="date">${options(days.map((d) => [d, fmtDayDate(d)]), values.date)}</select>
  <label for="sh-pos">Position</label>
  <select id="sh-pos" name="position_id">${options(positions.map((p) => [p.id, p.name]), values.position_id)}</select>
  <div class="row">
    <div class="narrow"><label for="sh-start">Start</label><select id="sh-start" name="start_time">${options(TIMES.map((t) => [t, t]), values.start_time)}</select></div>
    <div class="narrow"><label for="sh-end">End</label><select id="sh-end" name="end_time">${options(TIMES.map((t) => [t, t]), values.end_time)}</select></div>
  </div>
  <p class="hint">2 to 12 hours on 15-minute steps. An end at or before the start ends the next day; the shift counts for the day it starts.</p>
  <label for="sh-person">Person</label>
  <select id="sh-person" name="person_id">${options([['', 'Open shift (nobody yet)'], ...people.map((p) => [p.id, `${p.name} (${p.positions.join(', ') || 'no positions'})${p.active ? '' : ' (inactive)'}`])], values.person_id)}</select>
  <label for="sh-note">Note (optional)</label>
  <input id="sh-note" type="text" name="note" value="${values.note}" maxlength="200">
  ${showOverride ? html`<label for="sh-override">Override note (${OVERRIDE_MIN} to ${OVERRIDE_MAX} characters, managers only)</label>
  ${noteError ? html`<p class="fielderror" role="alert">${noteError}</p>` : ''}
  <textarea id="sh-override" name="override_note" maxlength="${OVERRIDE_MAX}">${values.override_note}</textarea>
  <p class="hint">Saved on the shift and in the event log. Staff never see it.</p>` : ''}
  <div class="actions"><button type="submit">${showOverride && !hard.length ? 'Save with override note' : 'Save shift'}</button><a class="button secondary" href="${weekUrl(week.week_start)}">Cancel</a></div>
</form>
${shift ? html`<div class="actions">
  ${shift.person_id ? html`<form method="post" action="/shifts/${shift.id}/open" class="inline"><button type="submit" class="secondary">Make this an open shift</button></form>` : ''}
  <form method="post" action="/shifts/${shift.id}/delete" class="inline" onsubmit="return confirm('Delete this shift?')"><button type="submit" class="danger">Delete shift</button></form>
</div>
${history}` : ''}`, status);
}

// ---------------------------------------------------------------- Event log

function eventLine(e, tz) {
  let d = {};
  try {
    d = JSON.parse(e.data || '{}');
  } catch {
    /* ignore */
  }
  const who = e.actor_name || 'System';
  const parts = [html`<span class="small muted">${fmtInstant(e.at, tz)}</span> <b>${who}</b>: ${d.summary || e.type.replace(/[._]/g, ' ')}`];
  if (d.override_note) parts.push(html`<br><span class="override">Override note: “${d.override_note}”</span>`);
  if (d.warnings && d.warnings.length) parts.push(html`<br><span class="small">Warnings overridden: ${d.warnings.join(' ')}</span>`);
  return parts;
}

// ---------------------------------------------------------------- Saving

const materialKeys = ['position_id', 'starts_at', 'ends_at', 'person_id'];

function personName(db, id) {
  return id ? db.prepare('SELECT name FROM person WHERE id = ?').get(id)?.name || id : 'Open';
}

function positionName(db, id) {
  return db.prepare('SELECT name FROM position WHERE id = ?').get(id)?.name || id;
}

// Emails for a change to a shift in a published week (section 7 and 10).
function publishedChangeEmails(db, before, after, tz) {
  const oldP = before?.person_id ? db.prepare('SELECT * FROM person WHERE id = ?').get(before.person_id) : null;
  const newP = after?.person_id ? db.prepare('SELECT * FROM person WHERE id = ?').get(after.person_id) : null;
  const bDesc = before ? describeShift(before, tz, positionName(db, before.position_id)) : null;
  const aDesc = after ? describeShift(after, tz, positionName(db, after.position_id)) : null;
  const bDate = before ? shiftLocal(before, tz).date : null;
  const aDate = after ? shiftLocal(after, tz).date : null;
  const told = [];
  if (oldP && newP && oldP.id === newP.id) {
    emailShiftChanged(db, oldP, { before: bDesc, after: aDesc, dateForSubject: bDate });
    told.push(oldP);
  } else {
    if (oldP) {
      const afterText = !after ? 'Removed from the schedule.' : newP ? `No longer your shift (now ${newP.name}'s): ${aDesc}` : `No longer your shift (it is now an open shift): ${aDesc}`;
      emailShiftChanged(db, oldP, { before: bDesc, after: afterText, dateForSubject: bDate });
      told.push(oldP);
    }
    if (newP) {
      const beforeText = !before ? 'No shift.' : oldP ? `Not your shift (it was ${oldP.name}'s): ${bDesc}` : `Not your shift (it was an open shift): ${bDesc}`;
      emailShiftChanged(db, newP, { before: beforeText, after: aDesc, dateForSubject: aDate });
      told.push(newP);
    }
  }
  let announced = 0;
  if (after && !after.person_id) {
    const changedOpen = !before || before.person_id || materialKeys.some((k) => before[k] !== after[k]);
    if (changedOpen) announced = announceOpenShift(db, after, { exclude: oldP ? [oldP.id] : [] });
  }
  return { told, announced };
}

function snapshot(s) {
  return { position_id: s.position_id, starts_at: s.starts_at, ends_at: s.ends_at, person_id: s.person_id || null, note: s.note || null, override_note: s.override_note || null };
}

function summaryText(db, s, tz) {
  return `${describeShift(s, tz, positionName(db, s.position_id))}, ${s.person_id ? personName(db, s.person_id) : 'open'}`;
}

function flashAfterSave(base, told, announced) {
  const bits = [base];
  if (told.length) bits.push(`Emailed ${told.map((p) => firstName(p)).join(' and ')} the change.`);
  if (announced) bits.push(`Open shift announced to ${announced} eligible ${announced === 1 ? 'person' : 'people'}.`);
  return bits.join(' ');
}

export function register({ route, HttpError }) {
  route('GET', '/schedule', 'user', (ctx) => (ctx.person.is_manager ? managerSchedulePage(ctx) : staffSchedulePage(ctx)));

  // JSON view of a week with the same visibility rules (R3).
  route('GET', '/api/schedule', 'user', (ctx) => {
    const { db, person, tz } = ctx;
    const ws = parseWeekParam(ctx.url.searchParams.get('week')) || currentMonday(ctx);
    const week = getWeekByStart(db, ws);
    if (!person.is_manager) {
      if (!week || week.status !== 'published') return ctx.json({ error: 'Not found.' }, 404);
      return ctx.json({
        week_start: ws,
        status: week.status,
        shifts: staffVisibleShifts(db, person, week).map((s) => {
          const l = shiftLocal(s, tz);
          return { id: s.id, date: l.date, start: l.start, end: l.end, position: s.position_name, person: s.person_name || null };
        }),
      });
    }
    if (!week) return ctx.json({ error: 'Not found.' }, 404);
    const sum = weekSummary(db, week);
    return ctx.json({
      week_start: ws,
      status: week.status,
      total_minutes: sum.totalMinutes,
      total_cost_cents: sum.totalCost,
      days: sum.days.map((d) => ({ date: d, minutes: sum.perDay[d].minutes, cost_cents: sum.perDay[d].cost })),
      shifts: sum.shifts.map((s) => ({
        id: s.id, date: s.local.date, start: s.local.start, end: s.local.end, position: s.position_name,
        person: s.person_name || null, person_id: s.person_id, minutes: s.minutes, cost_cents: s.cost,
        conflicts: s.checks.hard, warnings: s.checks.warnings, override_note: s.override_note,
      })),
    });
  });

  // Start a week: blank, or a copy of last week.
  route('POST', '/weeks', 'manager', async (ctx) => {
    const { db, person } = ctx;
    const ws = String(ctx.form.get('week_start') || '');
    const mode = ctx.form.get('mode') === 'copy' ? 'copy' : 'blank';
    if (!isDateStr(ws) || weekdayOf(ws) !== 1) throw new HttpError(400, 'Choose a week starting on a Monday.');
    const existing = getWeekByStart(db, ws);
    if (mode === 'blank') {
      if (existing) return ctx.redirect(weekUrl(ws));
      tx(db, () => {
        const id = newId('wk');
        db.prepare("INSERT INTO week (id, week_start, status) VALUES (?, ?, 'draft')").run(id, ws);
        logEvent(db, { actor_id: person.id, type: 'week.created', week_id: id, data: { week_start: ws, summary: `started a blank draft for the week of ${fmtDate(ws)}` } });
      });
      return ctx.redirect(weekUrl(ws), { type: 'ok', msg: `Started a blank draft for the week of ${fmtDate(ws)}.` });
    }
    const prev = getWeekByStart(db, addDays(ws, -7));
    if (!prev || !db.prepare('SELECT 1 FROM shift WHERE week_id = ?').get(prev.id)) {
      return ctx.redirect(weekUrl(ws), { type: 'error', msg: `The week of ${fmtDate(addDays(ws, -7))} has no shifts to copy.` });
    }
    if (existing && (existing.status !== 'draft' || db.prepare('SELECT 1 FROM shift WHERE week_id = ?').get(existing.id))) {
      return ctx.redirect(weekUrl(ws), { type: 'error', msg: `The week of ${fmtDate(ws)} already has shifts, so last week can't be copied into it.` });
    }
    const result = tx(db, () => {
      let week = existing;
      if (!week) {
        week = { id: newId('wk'), week_start: ws };
        db.prepare("INSERT INTO week (id, week_start, status) VALUES (?, ?, 'draft')").run(week.id, ws);
        logEvent(db, { actor_id: person.id, type: 'week.created', week_id: week.id, data: { week_start: ws, summary: `started a draft for the week of ${fmtDate(ws)}` } });
      }
      return copyWeekInto(db, prev, week, person.id);
    });
    let msg = `Copied ${result.copied} shifts from the week of ${fmtDate(prev.week_start)} into a new draft.`;
    if (result.opened.length) msg += ` ${result.opened.length} left open because of a conflict: ${result.opened.join(' ')}`;
    if (result.warned) msg += ` ${result.warned} ${result.warned === 1 ? 'shift has a warning' : 'shifts have warnings'} to resolve or override before publishing.`;
    ctx.redirect(weekUrl(ws), { type: result.opened.length || result.warned ? 'error' : 'ok', msg: msg.slice(0, 1500) });
  });

  // R2: publish the whole week, or nothing.
  route('POST', '/weeks/:id/publish', 'manager', async (ctx) => {
    const { db, person } = ctx;
    const week = db.prepare('SELECT * FROM week WHERE id = ?').get(ctx.params.id);
    if (!week) throw new HttpError(404, 'No such week.');
    if (week.status === 'published') return ctx.redirect(weekUrl(week.week_start), { type: 'error', msg: 'That week is already published.' });
    const count = db.prepare('SELECT COUNT(*) n FROM shift WHERE week_id = ?').get(week.id).n;
    if (!count) return managerSchedulePage(ctx, { weekStart: week.week_start, problems: ['The week has no shifts.'] });
    const problems = publishProblems(db, week);
    if (problems.length) {
      return managerSchedulePage(ctx, { weekStart: week.week_start, problems });
    }
    const res = tx(db, () => {
      // Re-read inside the transaction so two publishes can't both send.
      const w = db.prepare('SELECT * FROM week WHERE id = ?').get(week.id);
      if (w.status === 'published') return null;
      db.prepare("UPDATE week SET status = 'published', published_at = ?, published_by = ? WHERE id = ?").run(now().toISOString(), person.id, week.id);
      const r = publishEmails(db, week);
      logEvent(db, { actor_id: person.id, type: 'week.published', week_id: week.id, data: { week_start: week.week_start, shifts: count, emails: r.personal, open_shift_announcements: r.announced, summary: `published the week of ${fmtDate(week.week_start)} (${count} shifts)` } });
      return r;
    });
    await flushQueued(db);
    if (!res) return ctx.redirect(weekUrl(week.week_start), { type: 'error', msg: 'That week is already published.' });
    ctx.redirect(weekUrl(week.week_start), {
      type: 'ok',
      msg: `Published the week of ${fmtDate(week.week_start)}. Emailed ${res.personal} ${res.personal === 1 ? 'person' : 'people'} their shifts${res.openShifts ? ` and announced ${res.openShifts} open ${res.openShifts === 1 ? 'shift' : 'shifts'} (${res.announced} ${res.announced === 1 ? 'email' : 'emails'})` : ''}.`,
    });
  });

  // ------------------------------------------------ Add a shift
  route('GET', '/shifts/new', 'manager', (ctx) => {
    const { db } = ctx;
    const ws = parseWeekParam(ctx.url.searchParams.get('week'));
    const week = ws ? getWeekByStart(db, ws) : null;
    if (!week) return ctx.redirect(ws ? weekUrl(ws) : '/schedule', { type: 'error', msg: 'Start the week first (copy last week or a blank draft).' });
    const q = ctx.url.searchParams;
    const date = isDateStr(q.get('date') || '') && q.get('date') >= ws && q.get('date') <= addDays(ws, 6) ? q.get('date') : ws;
    const tpl = q.get('template') ? db.prepare('SELECT * FROM template WHERE id = ?').get(q.get('template')) : null;
    const firstPos = db.prepare('SELECT id FROM position ORDER BY name LIMIT 1').get();
    const values = {
      date,
      position_id: tpl?.position_id || q.get('position') || firstPos?.id || '',
      start_time: tpl?.start_time || '09:00',
      end_time: tpl?.end_time || '17:00',
      person_id: q.get('person') || '',
      note: '',
      override_note: '',
    };
    shiftFormPage(ctx, { week, values });
  });

  route('POST', '/shifts', 'manager', async (ctx) => {
    const { db, person, tz } = ctx;
    const week = db.prepare('SELECT * FROM week WHERE id = ?').get(String(ctx.form.get('week_id') || ''));
    if (!week) throw new HttpError(400, 'Choose a week.');
    const values = readShiftForm(ctx, week);
    const { errors, times } = validateShape(db, week, values, tz);
    if (errors.length) return shiftFormPage(ctx, { week, values, errors, status: 422 });
    const cand = { week_id: week.id, position_id: values.position_id, ...times, person_id: values.person_id || null };
    const { hard, warnings } = checkShift(db, cand);
    if (hard.length) return shiftFormPage(ctx, { week, values, hard, warnings, status: 422 });
    const noteError = overrideNoteError(values.override_note, warnings);
    if (noteError) return shiftFormPage(ctx, { week, values, warnings, noteError: values.override_note || ctx.form.has('override_note') ? noteError : null, status: 422 });
    const id = newId('shf');
    const shift = { id, ...cand, note: values.note || null, override_note: warnings.length ? values.override_note : null };
    const out = tx(db, () => {
      db.prepare('INSERT INTO shift (id, week_id, position_id, starts_at, ends_at, person_id, note, override_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, week.id, shift.position_id, shift.starts_at, shift.ends_at, shift.person_id, shift.note, shift.override_note);
      logEvent(db, {
        actor_id: person.id, type: 'shift.created', shift_id: id, week_id: week.id,
        data: { after: snapshot(shift), summary: `added ${summaryText(db, shift, tz)}`, ...(warnings.length ? { warnings, override_note: shift.override_note } : {}) },
      });
      return week.status === 'published' ? publishedChangeEmails(db, null, shift, tz) : { told: [], announced: 0 };
    });
    await flushQueued(db);
    ctx.redirect(weekUrl(week.week_start), { type: 'ok', msg: flashAfterSave('Shift added.', out.told, out.announced) });
  });

  // ------------------------------------------------ Edit / assign / open / delete
  const loadShift = (ctx) => {
    const s = ctx.db.prepare('SELECT * FROM shift WHERE id = ?').get(ctx.params.id);
    if (!s) throw new HttpError(404, 'No such shift.');
    const week = ctx.db.prepare('SELECT * FROM week WHERE id = ?').get(s.week_id);
    return { s, week };
  };

  route('GET', '/shifts/:id', 'manager', (ctx) => {
    const { s, week } = loadShift(ctx);
    const l = shiftLocal(s, ctx.tz);
    const values = { date: l.date, position_id: s.position_id, start_time: l.start, end_time: l.end, person_id: s.person_id || '', note: s.note || '', override_note: '' };
    // R4: if a warning applies now, the form asks for the note again.
    const { hard, warnings } = checkShift(ctx.db, s);
    shiftFormPage(ctx, { week, shift: s, values, warnings, onOpen: true, errors: hard.map((h) => `Current conflict: ${h}`) });
  });

  route('POST', '/shifts/:id', 'manager', async (ctx) => {
    const { db, person, tz } = ctx;
    const { s, week } = loadShift(ctx);
    const values = readShiftForm(ctx, week);
    const { errors, times } = validateShape(db, week, values, tz);
    if (errors.length) return shiftFormPage(ctx, { week, shift: s, values, errors, status: 422 });
    const cand = { id: s.id, week_id: week.id, position_id: values.position_id, ...times, person_id: values.person_id || null };
    const { hard, warnings } = checkShift(db, cand);
    if (hard.length) return shiftFormPage(ctx, { week, shift: s, values, hard, warnings, status: 422 });
    const noteError = overrideNoteError(values.override_note, warnings);
    if (noteError) return shiftFormPage(ctx, { week, shift: s, values, warnings, noteError: ctx.form.has('override_note') ? noteError : null, status: 422 });
    const after = { ...cand, note: values.note || null, override_note: warnings.length ? values.override_note : null };
    const material = materialKeys.some((k) => (s[k] || null) !== (after[k] || null));
    const noteChanged = (s.note || null) !== after.note || (s.override_note || null) !== after.override_note;
    if (!material && !noteChanged) return ctx.redirect(weekUrl(week.week_start), { type: 'ok', msg: 'No changes.' });
    const out = tx(db, () => {
      db.prepare('UPDATE shift SET position_id = ?, starts_at = ?, ends_at = ?, person_id = ?, note = ?, override_note = ? WHERE id = ?')
        .run(after.position_id, after.starts_at, after.ends_at, after.person_id, after.note, after.override_note, s.id);
      const verb = s.person_id !== after.person_id ? (after.person_id ? (s.person_id ? 'reassigned' : 'assigned') : 'opened') : 'changed';
      logEvent(db, {
        actor_id: person.id, type: `shift.${verb}`, shift_id: s.id, week_id: week.id,
        data: { before: snapshot(s), after: snapshot(after), summary: `${verb} ${summaryText(db, s, tz)} → ${summaryText(db, after, tz)}`, ...(warnings.length ? { warnings, override_note: after.override_note } : {}) },
      });
      if (week.status !== 'published' || !material) return { told: [], announced: 0, cancelled: 0 };
      const cancelled = cancelPendingRequests(db, s, person.id, 'changed the shift');
      return { ...publishedChangeEmails(db, s, after, tz), cancelled };
    });
    await flushQueued(db);
    let msg = flashAfterSave('Shift saved.', out.told, out.announced);
    if (out.cancelled) msg += ` ${out.cancelled} pending ${out.cancelled === 1 ? 'request was' : 'requests were'} cancelled and the people told.`;
    ctx.redirect(weekUrl(week.week_start), { type: 'ok', msg });
  });

  route('POST', '/shifts/:id/open', 'manager', async (ctx) => {
    const { db, person, tz } = ctx;
    const { s, week } = loadShift(ctx);
    if (!s.person_id) return ctx.redirect(weekUrl(week.week_start), { type: 'ok', msg: 'That shift is already open.' });
    const after = { ...s, person_id: null, override_note: null };
    const out = tx(db, () => {
      db.prepare('UPDATE shift SET person_id = NULL, override_note = NULL WHERE id = ?').run(s.id);
      logEvent(db, { actor_id: person.id, type: 'shift.opened', shift_id: s.id, week_id: week.id, data: { before: snapshot(s), after: snapshot(after), summary: `opened ${summaryText(db, s, tz)}` } });
      if (week.status !== 'published') return { told: [], announced: 0, cancelled: 0 };
      const cancelled = cancelPendingRequests(db, s, person.id, 'made the shift open');
      return { ...publishedChangeEmails(db, s, after, tz), cancelled };
    });
    await flushQueued(db);
    ctx.redirect(weekUrl(week.week_start), { type: 'ok', msg: flashAfterSave(`The ${fmtDayDate(shiftLocal(s, tz).date)} ${positionName(db, s.position_id)} shift is now open.`, out.told, out.announced) });
  });

  route('POST', '/shifts/:id/delete', 'manager', async (ctx) => {
    const { db, person, tz } = ctx;
    const { s, week } = loadShift(ctx);
    if (db.prepare('SELECT COUNT(*) n FROM shift_request WHERE shift_id = ?').get(s.id).n) {
      return ctx.redirect(`/shifts/${s.id}`, { type: 'error', msg: 'This shift has claim, swap or drop requests, so it cannot be deleted. Make it open or reassign it instead.' });
    }
    const out = tx(db, () => {
      const emails = week.status === 'published' ? publishedChangeEmails(db, s, null, tz) : { told: [], announced: 0 };
      db.prepare('DELETE FROM shift WHERE id = ?').run(s.id);
      logEvent(db, { actor_id: person.id, type: 'shift.deleted', shift_id: s.id, week_id: week.id, data: { before: snapshot(s), summary: `deleted ${summaryText(db, s, tz)}` } });
      return emails;
    });
    await flushQueued(db);
    ctx.redirect(weekUrl(week.week_start), { type: 'ok', msg: flashAfterSave('Shift deleted.', out.told, 0) });
  });

  // ------------------------------------------------ Event log (managers only: override notes are private)
  route('GET', '/events', 'manager', (ctx) => {
    const { db, tz } = ctx;
    const type = String(ctx.url.searchParams.get('type') || '');
    const rows = (type
      ? db.prepare('SELECT e.*, p.name actor_name FROM event e LEFT JOIN person p ON p.id = e.actor_id WHERE e.type LIKE ? ORDER BY e.at DESC, e.rowid DESC LIMIT 300').all(`${type}%`)
      : db.prepare('SELECT e.*, p.name actor_name FROM event e LEFT JOIN person p ON p.id = e.actor_id ORDER BY e.at DESC, e.rowid DESC LIMIT 300').all());
    const types = db.prepare('SELECT DISTINCT type FROM event ORDER BY type').all().map((r) => r.type);
    ctx.page('Event log', html`
<h1>Event log</h1>
<p class="muted">Every change is recorded here and never edited or deleted. Newest first.</p>
<form method="get" action="/events" class="row" style="margin-bottom:1rem">
  <div class="narrow" style="flex:0 1 16rem"><label for="ev-type">Type</label><select id="ev-type" name="type">${options([['', 'All events'], ...types.map((t) => [t, t])], type)}</select></div>
  <div style="flex:0 0 auto"><button type="submit" class="secondary">Filter</button></div>
</form>
${rows.length ? html`<table class="list"><thead><tr><th>When</th><th>Type</th><th>What happened</th></tr></thead><tbody>
${rows.map((e) => html`<tr><td data-label="When" class="small">${fmtInstant(e.at, tz)}</td><td data-label="Type"><code>${e.type}</code></td><td data-label="What happened">${eventDetail(e)}${e.shift_id && db.prepare('SELECT 1 FROM shift WHERE id = ?').get(e.shift_id) ? html` <a class="small" href="/shifts/${e.shift_id}">Open shift</a>` : ''}</td></tr>`)}
</tbody></table>` : html`<p class="card">No events.</p>`}`);
  });
}

function eventDetail(e) {
  let d = {};
  try {
    d = JSON.parse(e.data || '{}');
  } catch {
    /* ignore */
  }
  const who = e.actor_name || 'System';
  return html`<b>${who}</b> ${d.summary || ''}${!d.summary ? html`<span class="small muted">${JSON.stringify(d).slice(0, 300)}</span>` : ''}${d.override_note ? html`<br><span class="override">Override note: “${d.override_note}”</span>` : ''}${d.warnings && d.warnings.length ? html`<br><span class="small">Warnings overridden: ${d.warnings.join(' ')}</span>` : ''}`;
}

