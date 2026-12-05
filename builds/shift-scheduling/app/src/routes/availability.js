// Availability: recurring weekly unavailability. Each person edits their own;
// managers see (and can edit) everyone's. Enforced on the server.

import { html, raw, options } from '../html.js';
import { newId, logEvent, tx } from '../db.js';
import { WEEKDAYS_LONG, quarterHourTimes, timeToMinutes } from '../time.js';

const START_TIMES = quarterHourTimes();
const END_TIMES = quarterHourTimes({ include24: true }).slice(1);

export function describeAvailability(a) {
  const day = WEEKDAYS_LONG[a.weekday - 1];
  const when = a.start_time === '00:00' && a.end_time === '24:00' ? 'all day' : `${a.start_time} to ${a.end_time}`;
  return `${day}, ${when}${a.note ? ` (${a.note})` : ''}`;
}

function canEdit(viewer, personId) {
  return viewer.is_manager || viewer.id === personId;
}

function readEntry(form) {
  const allDay = form.get('all_day') === '1';
  const v = {
    weekday: Number(form.get('weekday')),
    start_time: allDay ? '00:00' : String(form.get('start_time') ?? ''),
    end_time: allDay ? '24:00' : String(form.get('end_time') ?? ''),
    note: String(form.get('note') ?? '').trim(),
  };
  const errors = [];
  if (!Number.isInteger(v.weekday) || v.weekday < 1 || v.weekday > 7) errors.push('Choose a day of the week.');
  if (!START_TIMES.includes(v.start_time)) errors.push('Choose a start time on a 15-minute step.');
  if (!END_TIMES.includes(v.end_time)) errors.push('Choose an end time on a 15-minute step.');
  if (!errors.length && timeToMinutes(v.end_time) <= timeToMinutes(v.start_time)) {
    errors.push('The end time must be after the start time. For time past midnight, add a second entry for the next day.');
  }
  if (v.note.length > 200) errors.push('Keep the note under 200 characters.');
  return { v, errors };
}

function entryFields(prefix, a) {
  const allDay = a && a.start_time === '00:00' && a.end_time === '24:00';
  return html`
  <div class="row">
    <div><label for="${prefix}-weekday">Day</label>
      <select id="${prefix}-weekday" name="weekday">${options(WEEKDAYS_LONG.map((d, i) => [i + 1, d]), a?.weekday ?? 1)}</select></div>
    <div class="narrow"><label for="${prefix}-start">From</label>
      <select id="${prefix}-start" name="start_time">${options(START_TIMES.map((t) => [t, t]), a?.start_time ?? '09:00')}</select></div>
    <div class="narrow"><label for="${prefix}-end">To</label>
      <select id="${prefix}-end" name="end_time">${options(END_TIMES.map((t) => [t, t]), a?.end_time ?? '17:00')}</select></div>
  </div>
  <label class="inline"><input type="checkbox" name="all_day" value="1"${allDay ? raw(' checked') : ''}> All day (00:00 to 24:00)</label>
  <label for="${prefix}-note">Note (optional)</label>
  <input id="${prefix}-note" type="text" name="note" value="${a?.note ?? ''}" maxlength="200" placeholder="e.g. classes">`;
}

function editView(ctx, target, errors = []) {
  const { db, person } = ctx;
  const entries = db.prepare('SELECT * FROM availability WHERE person_id = ? ORDER BY weekday, start_time').all(target.id);
  const mine = target.id === person.id;
  ctx.page(mine ? 'My availability' : `${target.name}'s availability`, html`
${person.is_manager ? html`<p><a href="/availability">&larr; Everyone's availability</a></p>` : ''}
<h1>${mine ? 'My availability' : `${target.name}'s availability`}</h1>
<p class="muted">Times ${mine ? 'you' : target.name.split(' ')[0]} can't work, every week.</p>
${errors.length ? html`<div class="errors" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
${entries.length ? html`<h2>Unavailable</h2>${entries.map((a) => html`
<div class="card">
  <p style="margin:0 0 .25rem"><b>${describeAvailability(a)}</b></p>
  <details><summary>Change</summary>
  <form method="post" action="/availability/${a.id}">
    ${entryFields(`e-${a.id}`, a)}
    <div class="actions"><button class="small" type="submit">Save</button></div>
  </form></details>
  <form method="post" action="/availability/${a.id}/delete" class="actions"><button class="small danger" type="submit">Remove</button></form>
</div>`)}` : html`<p class="card">No unavailability set: available any time.</p>`}
<h2>Add a time ${mine ? 'you' : 'they'} can't work</h2>
<form method="post" action="/availability" class="card">
  <input type="hidden" name="person_id" value="${target.id}">
  ${entryFields('new', null)}
  <div class="actions"><button type="submit">Add</button></div>
</form>`, errors.length ? 422 : 200);
}

export function register({ route }) {
  route('GET', '/availability', 'user', (ctx) => {
    const { db, person } = ctx;
    const who = ctx.url.searchParams.get('person');
    if (who) {
      if (!canEdit(person, who)) return ctx.fail(403, "You can only see and change your own availability.");
      const target = db.prepare('SELECT * FROM person WHERE id = ?').get(who);
      if (!target) return ctx.fail(404, 'No such person.');
      return editView(ctx, target);
    }
    if (!person.is_manager) return editView(ctx, person);

    const people = db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY name').all();
    const all = db.prepare('SELECT * FROM availability ORDER BY weekday, start_time').all();
    const byPerson = new Map();
    for (const a of all) {
      if (!byPerson.has(a.person_id)) byPerson.set(a.person_id, []);
      byPerson.get(a.person_id).push(a);
    }
    ctx.page('Availability', html`
<h1>Everyone's availability</h1>
<p class="muted">Recurring weekly times each person can't work. Shifts that overlap them get a warning.</p>
<table class="list">
<thead><tr><th>Person</th><th>Unavailable</th><th></th></tr></thead>
<tbody>${people.map((p) => html`<tr>
  <td data-label="Person"><b>${p.name}</b></td>
  <td data-label="Unavailable">${(byPerson.get(p.id) || []).length ? html`<ul style="margin:0;padding-left:1.1rem">${byPerson.get(p.id).map((a) => html`<li>${describeAvailability(a)}</li>`)}</ul>` : html`<span class="muted">Available any time</span>`}</td>
  <td><a class="button small secondary" href="/availability?person=${p.id}">${p.id === person.id ? 'Edit mine' : 'Edit'}</a></td>
</tr>`)}</tbody></table>`);
  });

  route('POST', '/availability', 'user', (ctx) => {
    const { db, person } = ctx;
    const targetId = ctx.form.get('person_id') || person.id;
    if (!canEdit(person, targetId)) return ctx.fail(403, 'You can only change your own availability.');
    const target = db.prepare('SELECT * FROM person WHERE id = ?').get(targetId);
    if (!target) return ctx.fail(404, 'No such person.');
    const { v, errors } = readEntry(ctx.form);
    if (errors.length) return editView(ctx, target, errors);
    const id = newId('avl');
    tx(db, () => {
      db.prepare('INSERT INTO availability (id, person_id, weekday, start_time, end_time, note) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, target.id, v.weekday, v.start_time, v.end_time, v.note || null);
      logEvent(db, { actor_id: person.id, type: 'availability.added', data: { availability_id: id, person_id: target.id, ...v } });
    });
    ctx.redirect(target.id === person.id ? '/availability' + (person.is_manager ? `?person=${target.id}` : '') : `/availability?person=${target.id}`, { type: 'ok', msg: `Saved: unavailable ${describeAvailability({ ...v, note: v.note || null })}.` });
  });

  const loadEntry = (ctx) => {
    const a = ctx.db.prepare('SELECT * FROM availability WHERE id = ?').get(ctx.params.id);
    if (!a) {
      ctx.fail(404, 'Not found.');
      return null;
    }
    if (!canEdit(ctx.person, a.person_id)) {
      ctx.fail(403, 'You can only change your own availability.');
      return null;
    }
    return a;
  };
  const backTo = (ctx, a) => (ctx.person.is_manager ? `/availability?person=${a.person_id}` : '/availability');

  route('POST', '/availability/:id', 'user', (ctx) => {
    const { db, person } = ctx;
    const a = loadEntry(ctx);
    if (!a) return;
    const { v, errors } = readEntry(ctx.form);
    if (errors.length) return editView(ctx, db.prepare('SELECT * FROM person WHERE id = ?').get(a.person_id), errors);
    tx(db, () => {
      db.prepare('UPDATE availability SET weekday = ?, start_time = ?, end_time = ?, note = ? WHERE id = ?')
        .run(v.weekday, v.start_time, v.end_time, v.note || null, a.id);
      logEvent(db, { actor_id: person.id, type: 'availability.changed', data: { availability_id: a.id, person_id: a.person_id, before: { weekday: a.weekday, start_time: a.start_time, end_time: a.end_time, note: a.note }, after: v } });
    });
    ctx.redirect(backTo(ctx, a), { type: 'ok', msg: 'Availability saved.' });
  });

  route('POST', '/availability/:id/delete', 'user', (ctx) => {
    const { db, person } = ctx;
    const a = loadEntry(ctx);
    if (!a) return;
    tx(db, () => {
      db.prepare('DELETE FROM availability WHERE id = ?').run(a.id);
      logEvent(db, { actor_id: person.id, type: 'availability.removed', data: { availability_id: a.id, person_id: a.person_id, weekday: a.weekday, start_time: a.start_time, end_time: a.end_time, note: a.note } });
    });
    ctx.redirect(backTo(ctx, a), { type: 'ok', msg: `Removed: ${describeAvailability(a)}.` });
  });
}
