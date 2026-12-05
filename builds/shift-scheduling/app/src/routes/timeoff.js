// Time off: staff request, managers approve or decline (R5). Reasons are shown
// only to managers and to the person who asked.

import { html, options } from '../html.js';
import { newId, logEvent, tx } from '../db.js';
import { now } from '../clock.js';
import { enqueue, flushQueued } from '../notify.js';
import { shiftsTouchingDates, timeOffClashMessage, firstName } from '../rules.js';
import { fmtDateRange, fmtDayDate, isDateStr, toLocal } from '../time.js';

function statusBadge(s) {
  if (s === 'approved') return html`<span class="badge ok">Approved</span>`;
  if (s === 'declined') return html`<span class="badge err">Declined</span>`;
  return html`<span class="badge warn">Waiting for a manager</span>`;
}

function longRange(t) {
  return t.start_date === t.end_date ? fmtDayDate(t.start_date) : `${fmtDayDate(t.start_date)} to ${fmtDayDate(t.end_date)}`;
}

function page(ctx, { errors = [], values = {} } = {}) {
  const { db, person, tz } = ctx;
  const today = toLocal(now(), tz).date;
  const v = { person_id: person.id, start_date: '', end_date: '', reason: '', ...values };
  const form = html`
<form method="post" action="/time-off" class="card">
  <h2 style="margin-top:0">Request time off</h2>
  ${errors.length ? html`<div class="errors" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
  ${person.is_manager ? html`<label for="to-person">Person</label>
    <select id="to-person" name="person_id">${options(db.prepare('SELECT id, name FROM person WHERE active = 1 ORDER BY name').all().map((p) => [p.id, p.name]), v.person_id)}</select>` : ''}
  <div class="row">
    <div><label for="to-start">First day off</label><input id="to-start" type="date" name="start_date" value="${v.start_date}" min="${today}" required></div>
    <div><label for="to-end">Last day off</label><input id="to-end" type="date" name="end_date" value="${v.end_date}" min="${today}"></div>
  </div>
  <p class="hint">Leave the last day empty for a single day.</p>
  <label for="to-reason">Reason (optional; only you and managers see it)</label>
  <input id="to-reason" type="text" name="reason" value="${v.reason}" maxlength="300">
  <div class="actions"><button type="submit">Request time off</button></div>
</form>`;

  if (!person.is_manager) {
    const mine = db.prepare('SELECT t.*, d.name decider FROM time_off t LEFT JOIN person d ON d.id = t.decided_by WHERE t.person_id = ? ORDER BY t.start_date DESC').all(person.id);
    return ctx.page('Time off', html`
<h1>Time off</h1>
${form}
<h2>My requests</h2>
${mine.length ? html`<table class="list"><thead><tr><th>Dates</th><th>Status</th><th>Reason</th></tr></thead><tbody>
${mine.map((t) => html`<tr><td data-label="Dates"><b>${longRange(t)}</b></td><td data-label="Status">${statusBadge(t.status)}${t.decider ? html` <span class="small muted">by ${t.decider}</span>` : ''}</td><td data-label="Reason">${t.reason || html`<span class="muted">None</span>`}</td></tr>`)}
</tbody></table>` : html`<p class="muted">No requests yet.</p>`}`, errors.length ? 422 : 200);
  }

  const pending = db.prepare("SELECT t.*, p.name person_name FROM time_off t JOIN person p ON p.id = t.person_id WHERE t.status = 'requested' ORDER BY t.rowid").all();
  const decided = db.prepare("SELECT t.*, p.name person_name, d.name decider FROM time_off t JOIN person p ON p.id = t.person_id LEFT JOIN person d ON d.id = t.decided_by WHERE t.status != 'requested' ORDER BY t.start_date DESC LIMIT 200").all();
  ctx.page('Time off', html`
<h1>Time off</h1>
<h2>Waiting for a decision</h2>
${pending.length ? html`<table class="list"><thead><tr><th>Person</th><th>Dates</th><th>Reason</th><th>Shifts on those days</th><th></th></tr></thead><tbody>
${pending.map((t) => {
    const clash = timeOffClashMessage({ name: t.person_name }, shiftsTouchingDates(db, t.person_id, t.start_date, t.end_date, tz), tz);
    return html`<tr>
  <td data-label="Person"><b>${t.person_name}</b></td>
  <td data-label="Dates">${longRange(t)}</td>
  <td data-label="Reason">${t.reason || html`<span class="muted">None</span>`}</td>
  <td data-label="Shifts on those days">${clash ? html`<span class="warnbox">${clash}</span>` : html`<span class="muted">None</span>`}</td>
  <td><div class="actions" style="margin:0">
    <form method="post" action="/time-off/${t.id}/approve" class="inline"><button class="small" type="submit">Approve</button></form>
    <form method="post" action="/time-off/${t.id}/decline" class="inline"><button class="small danger" type="submit">Decline</button></form>
  </div></td>
</tr>`;
  })}
</tbody></table>` : html`<p class="muted">Nothing waiting.</p>`}
${form}
<h2>Decided</h2>
${decided.length ? html`<table class="list"><thead><tr><th>Person</th><th>Dates</th><th>Status</th><th>Reason</th></tr></thead><tbody>
${decided.map((t) => html`<tr><td data-label="Person">${t.person_name}</td><td data-label="Dates">${longRange(t)}</td><td data-label="Status">${statusBadge(t.status)}${t.decider ? html` <span class="small muted">by ${t.decider}</span>` : ''}</td><td data-label="Reason">${t.reason || html`<span class="muted">None</span>`}</td></tr>`)}
</tbody></table>` : html`<p class="muted">None yet.</p>`}`, errors.length ? 422 : 200);
}

function decisionEmail(db, t, status, decider) {
  const person = db.prepare('SELECT * FROM person WHERE id = ?').get(t.person_id);
  const location = db.prepare('SELECT location_name FROM settings WHERE id = 1').get().location_name;
  enqueue(db, {
    kind: 'time_off_decided',
    to_email: person.email,
    subject: `Time off ${fmtDateRange(t.start_date, t.end_date)}: ${status}`,
    body: `Hi ${firstName(person)},\n\nYour time off for ${longRange(t)} was ${status} by ${decider.name}.\n\n${location}`,
  });
}

export function register({ route }) {
  route('GET', '/time-off', 'user', (ctx) => page(ctx));

  route('POST', '/time-off', 'user', async (ctx) => {
    const { db, person, tz } = ctx;
    const f = ctx.form;
    const values = {
      person_id: person.is_manager ? f.get('person_id') || person.id : person.id,
      start_date: String(f.get('start_date') ?? '').trim(),
      end_date: String(f.get('end_date') ?? '').trim(),
      reason: String(f.get('reason') ?? '').trim(),
    };
    if (!person.is_manager && f.get('person_id') && f.get('person_id') !== person.id) {
      return ctx.fail(403, 'You can only request time off for yourself.');
    }
    if (!values.end_date) values.end_date = values.start_date;
    const errors = [];
    const target = db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(values.person_id);
    if (!target) errors.push('Choose an active person.');
    if (!isDateStr(values.start_date)) errors.push('Choose the first day off.');
    if (!isDateStr(values.end_date)) errors.push('Choose the last day off.');
    const today = toLocal(now(), tz).date;
    if (!errors.length) {
      if (values.end_date < values.start_date) errors.push('The last day off cannot be before the first.');
      if (values.start_date < today) errors.push('Time off cannot start in the past.');
    }
    if (values.reason.length > 300) errors.push('Keep the reason under 300 characters.');
    if (errors.length) return page(ctx, { errors, values });

    const id = newId('tof');
    tx(db, () => {
      db.prepare("INSERT INTO time_off (id, person_id, start_date, end_date, status, reason, decided_by) VALUES (?, ?, ?, ?, 'requested', ?, NULL)")
        .run(id, target.id, values.start_date, values.end_date, values.reason || null);
      logEvent(db, { actor_id: person.id, type: 'time_off.requested', data: { time_off_id: id, person_id: target.id, start_date: values.start_date, end_date: values.end_date } });
    });
    ctx.redirect('/time-off', { type: 'ok', msg: `Time off requested for ${longRange(values)}.` });
  });

  const decide = (status) => async (ctx) => {
    const { db, person, tz } = ctx;
    // The Requests screen (Phase 3) posts here too and comes back to itself.
    const back = ctx.form.get('back') === '/requests' ? '/requests' : '/time-off';
    const t = db.prepare('SELECT * FROM time_off WHERE id = ?').get(ctx.params.id);
    if (!t) return ctx.fail(404, 'No such request.');
    if (t.status !== 'requested') return ctx.redirect(back, { type: 'error', msg: 'That request has already been decided.' });
    const who = db.prepare('SELECT * FROM person WHERE id = ?').get(t.person_id);
    if (status === 'approved') {
      // R5: approving time off that clashes with the person's shifts (draft or published) is refused.
      const msg = timeOffClashMessage(who, shiftsTouchingDates(db, t.person_id, t.start_date, t.end_date, tz), tz);
      if (msg) return ctx.redirect(back, { type: 'error', msg });
    }
    tx(db, () => {
      db.prepare('UPDATE time_off SET status = ?, decided_by = ? WHERE id = ?').run(status, person.id, t.id);
      logEvent(db, { actor_id: person.id, type: `time_off.${status}`, data: { time_off_id: t.id, person_id: t.person_id, start_date: t.start_date, end_date: t.end_date } });
      decisionEmail(db, t, status, person);
    });
    await flushQueued(db);
    ctx.redirect(back, { type: 'ok', msg: `${who.name}: time off ${fmtDateRange(t.start_date, t.end_date)} ${status}. ${firstName(who)} has been emailed.` });
  };

  route('POST', '/time-off/:id/approve', 'manager', decide('approved'));
  route('POST', '/time-off/:id/decline', 'manager', decide('declined'));
}
