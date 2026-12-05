// Phase 3 screens: My shifts (section 9, screen 2; staff home, built for
// phones) and Requests (screen 3, managers), plus the claim, swap, drop,
// accept, decline, cancel and approve actions of section 7.

import { html } from '../html.js';
import { tx } from '../db.js';
import { now } from '../clock.js';
import { flushQueued } from '../notify.js';
import { shiftsTouchingDates, timeOffClashMessage, firstName } from '../rules.js';
import { fmtDateRange, fmtDayDate, fmtInstant, toLocal } from '../time.js';
import { hoursText, shiftLocal, shiftMinutes, OVERRIDE_MAX, OVERRIDE_MIN } from '../schedule.js';
import {
  Refused, DROP_REASON_MAX, acceptSwap, approveRequest, cancelRequest, checksFor, createClaim, createDrop, createSwap,
  creationOrder, declineRequest, hasStarted, ordinal, placeInLine, requestRows, takerOf,
} from '../requests.js';

const KIND_NAME = { claim: 'Claim', swap: 'Swap', drop: 'Drop' };

function myHome(person) {
  return person.is_manager ? '/my-shifts' : '/';
}

function safeBack(v, fallback) {
  const s = String(v || '');
  return ['/', '/my-shifts', '/requests'].includes(s) ? s : fallback;
}

function local(ctx, s) {
  return shiftLocal(s, ctx.tz);
}

function shiftLine(ctx, s) {
  const l = local(ctx, s);
  return `${fmtDayDate(l.date)}, ${l.start} to ${l.end}, ${s.position_name}`;
}

function statusText(r, me) {
  if (r.status === 'pending_target') return r.requested_by === me ? `Waiting for ${r.target_name} to accept` : 'Waiting for you to accept';
  if (r.status === 'pending_manager') return 'Waiting for a manager';
  return { approved: 'Approved', declined: 'Declined', cancelled: 'Cancelled' }[r.status] || r.status;
}

function statusBadge(r, me) {
  const cls = r.status === 'approved' ? 'ok' : r.status === 'declined' ? 'err' : r.status === 'cancelled' ? '' : 'warn';
  return html`<span class="badge ${cls}">${statusText(r, me)}</span>`;
}

// ---------------------------------------------------------------- My shifts

export function myShiftsPage(ctx, { error = null, status = 200 } = {}) {
  const { db, person, tz } = ctx;
  const nowIsoStr = now().toISOString();
  const back = myHome(person);
  if (error) ctx.flash = { type: 'error', msg: error };

  // Swaps waiting for me to accept.
  const incoming = requestRows(db, "r.kind = 'swap' AND r.target_person_id = ? AND r.status = 'pending_target' AND w.status = 'published'", person.id);

  // My upcoming published shifts (not yet ended), with any pending swap/drop.
  const mine = db.prepare(`SELECT s.*, pos.name position_name FROM shift s JOIN week w ON w.id = s.week_id JOIN position pos ON pos.id = s.position_id
    WHERE s.person_id = ? AND w.status = 'published' AND s.ends_at > ? ORDER BY s.starts_at`).all(person.id, nowIsoStr);
  const pendingByShift = new Map();
  for (const r of requestRows(db, "r.requested_by = ? AND r.kind IN ('swap', 'drop') AND r.status IN ('pending_target', 'pending_manager')", person.id)) pendingByShift.set(r.shift_id, r);

  // Colleagues who could take each position (active, holding it).
  const colleagues = new Map();
  const colleaguesFor = (positionId) => {
    if (!colleagues.has(positionId)) {
      colleagues.set(positionId, db.prepare(`SELECT p.id, p.name FROM person p JOIN person_position pp ON pp.person_id = p.id
        WHERE pp.position_id = ? AND p.active = 1 AND p.id != ? ORDER BY p.name`).all(positionId, person.id));
    }
    return colleagues.get(positionId);
  };

  // Open shifts I can claim (R3: published, a position I hold, not started).
  const open = person.active ? db.prepare(`SELECT s.*, pos.name position_name FROM shift s JOIN week w ON w.id = s.week_id JOIN position pos ON pos.id = s.position_id
    JOIN person_position pp ON pp.position_id = s.position_id AND pp.person_id = ?
    WHERE s.person_id IS NULL AND w.status = 'published' AND s.starts_at > ? ORDER BY s.starts_at`).all(person.id, nowIsoStr) : [];
  const myClaims = new Map();
  for (const r of requestRows(db, "r.requested_by = ? AND r.kind = 'claim' AND r.status = 'pending_manager'", person.id)) myClaims.set(r.shift_id, r);

  // My requests: pending ones I made, swaps I accepted, and recent decisions.
  const pendingMine = requestRows(db, "(r.requested_by = ? OR (r.target_person_id = ? AND r.status = 'pending_manager')) AND r.status IN ('pending_target', 'pending_manager')", person.id, person.id);
  const recent = requestRows(db, "(r.requested_by = ? OR r.target_person_id = ?) AND r.status IN ('approved', 'declined', 'cancelled') AND s.ends_at > ?", person.id, person.id, new Date(now().getTime() - 7 * 86400000).toISOString())
    .reverse().slice(0, 10);

  const today = toLocal(now(), tz).date;
  const timeOff = db.prepare("SELECT * FROM time_off WHERE person_id = ? AND end_date >= ? AND status != 'declined' ORDER BY start_date").all(person.id, today);

  // Group my shifts by day.
  const days = [];
  for (const s of mine) {
    const l = local(ctx, s);
    let d = days[days.length - 1];
    if (!d || d.date !== l.date) {
      d = { date: l.date, shifts: [] };
      days.push(d);
    }
    d.shifts.push({ ...s, l });
  }

  const shiftCard = (s) => {
    const p = pendingByShift.get(s.id);
    const started = hasStarted(s);
    const people = colleaguesFor(s.position_id);
    let actions;
    if (p) {
      actions = html`<p class="reqline">${p.kind === 'swap' ? html`Swap with <b>${p.target_name}</b>: ` : html`Drop requested (${p.reason}): `}${statusBadge(p, person.id)}</p>
      <form method="post" action="/requests/${p.id}/cancel" class="stack"><input type="hidden" name="back" value="${back}"><button type="submit" class="secondary">Cancel ${p.kind} request</button></form>`;
    } else if (started) {
      actions = html`<p class="muted small">This shift has started, so it can't be swapped or dropped.</p>`;
    } else {
      actions = html`<details class="act"><summary>Request swap</summary>
        <form method="post" action="/my/swaps" class="stack">
          <input type="hidden" name="shift_id" value="${s.id}"><input type="hidden" name="back" value="${back}">
          <label for="sw-${s.id}">Ask a colleague who works ${s.position_name} to take it</label>
          ${people.length ? html`<select id="sw-${s.id}" name="target_person_id" required><option value="">Choose a person</option>${people.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>
          <button type="submit">Send swap request</button>` : html`<p class="muted small">Nobody else works ${s.position_name}.</p>`}
          <p class="hint">They accept or decline it; then a manager approves.</p>
        </form></details>
      <details class="act"><summary>Request drop</summary>
        <form method="post" action="/my/drops" class="stack">
          <input type="hidden" name="shift_id" value="${s.id}"><input type="hidden" name="back" value="${back}">
          <label for="dr-${s.id}">Reason (required)</label>
          <textarea id="dr-${s.id}" name="reason" maxlength="${DROP_REASON_MAX}" required></textarea>
          <button type="submit">Ask to drop this shift</button>
          <p class="hint">If a manager approves, the shift becomes open and is offered to everyone who can work it.</p>
        </form></details>`;
    }
    return html`<li class="mycard">
  <div class="when"><b>${s.position_name}</b> <span class="t">${s.l.start} to ${s.l.end}</span> <span class="muted small">(${hoursText(shiftMinutes(s))})</span>${started ? html` <span class="badge info">Started</span>` : ''}</div>
  ${actions}
</li>`;
  };

  const openCard = (s) => {
    const l = local(ctx, s);
    const c = myClaims.get(s.id);
    const place = c ? placeInLine(db, c) : null;
    return html`<li class="mycard">
  <div class="when"><b>${fmtDayDate(l.date)}</b> · ${s.position_name} <span class="t">${l.start} to ${l.end}</span> <span class="muted small">(${hoursText(shiftMinutes(s))})</span></div>
  ${c ? html`<p class="reqline">You claimed this shift: <span class="badge warn">Waiting for a manager</span> <b>${ordinal(place)} in line</b></p>
    <form method="post" action="/requests/${c.id}/cancel" class="stack"><input type="hidden" name="back" value="${back}"><button type="submit" class="secondary">Cancel claim</button></form>`
    : html`<form method="post" action="/my/claims" class="stack"><input type="hidden" name="shift_id" value="${s.id}"><input type="hidden" name="back" value="${back}"><button type="submit">Claim this shift</button></form>`}
</li>`;
  };

  const reqItem = (r, withCancel) => {
    const desc = shiftLine(ctx, r);
    let what;
    if (r.kind === 'claim') what = html`Claim for the open shift ${desc}${r.status === 'pending_manager' ? html` · <b>${ordinal(placeInLine(db, r))} in line</b>` : ''}`;
    else if (r.kind === 'swap') what = r.requested_by === person.id ? html`Swap: ${r.target_name} to take your shift ${desc}` : html`Swap: you take ${r.requester_name}'s shift ${desc}`;
    else what = html`Drop: ${desc} (${r.reason})`;
    return html`<li class="mycard"><div>${what}</div><p class="reqline">${statusBadge(r, person.id)}${r.decided_at && !PENDING_STATUS(r) ? html` <span class="small muted">${fmtInstant(r.decided_at, tz)}</span>` : ''}</p>
  ${withCancel && r.requested_by === person.id ? html`<form method="post" action="/requests/${r.id}/cancel" class="stack"><input type="hidden" name="back" value="${back}"><button type="submit" class="secondary small">Cancel request</button></form>` : ''}</li>`;
  };

  ctx.page('My shifts', html`
<div class="myshifts">
<h1>My shifts</h1>
<p class="muted">Hi ${firstName(person)}. Your published shifts, open shifts you can pick up, and your requests.</p>

${incoming.length ? html`<h2>Waiting for you</h2>
<ul class="mylist cards1">${incoming.map((r) => {
    const started = hasStarted(r);
    return html`<li class="mycard highlight">
  <div><b>${r.requester_name}</b> asked you to take their shift:</div>
  <div class="when"><b>${fmtDayDate(local(ctx, r).date)}</b> · ${r.position_name} <span class="t">${local(ctx, r).start} to ${local(ctx, r).end}</span></div>
  ${started ? html`<p class="muted small">This shift has started, so the swap can't be accepted.</p>` : html`<div class="actions">
    <form method="post" action="/requests/${r.id}/accept" class="stack"><input type="hidden" name="back" value="${back}"><button type="submit">Accept swap</button></form>
    <form method="post" action="/requests/${r.id}/decline" class="stack"><input type="hidden" name="back" value="${back}"><button type="submit" class="danger">Decline</button></form>
  </div><p class="hint">If you accept, a manager still has to approve it.</p>`}
</li>`;
  })}</ul>` : ''}

<h2>Upcoming shifts</h2>
${days.length ? days.map((d) => html`<h3 class="day">${fmtDayDate(d.date)}${d.date === today ? ' (today)' : ''}</h3><ul class="mylist cards1">${d.shifts.map(shiftCard)}</ul>`)
    : html`<p class="card muted">You have no upcoming published shifts.</p>`}

<h2>Open shifts you can claim</h2>
${open.length ? html`<ul class="mylist cards1">${open.map(openCard)}</ul><p class="hint">A manager approves claims in the order they were made.</p>`
    : html`<p class="card muted">No open shifts for your positions right now.</p>`}

<h2>My pending requests</h2>
${pendingMine.length ? html`<ul class="mylist cards1">${pendingMine.map((r) => reqItem(r, true))}</ul>` : html`<p class="card muted">No pending requests.</p>`}

${recent.length ? html`<h2>Recently decided</h2><ul class="mylist cards1">${recent.map((r) => reqItem(r, false))}</ul>` : ''}

${timeOff.length ? html`<h2>Upcoming time off</h2><ul>${timeOff.map((t) => html`<li>${fmtDateRange(t.start_date, t.end_date)}: ${t.status}</li>`)}</ul>` : ''}
<p class="small"><a href="/schedule">See the published schedule for your positions</a> · <a href="/calendar">Add my shifts to my phone's calendar</a> · <a href="/availability">My availability</a> · <a href="/time-off">Time off</a></p>
</div>`, status);
}

const PENDING_STATUS = (r) => r.status === 'pending_target' || r.status === 'pending_manager';

// ---------------------------------------------------------------- Requests (managers)

export function pendingManagerCount(db) {
  const a = db.prepare("SELECT COUNT(*) n FROM shift_request WHERE status = 'pending_manager'").get().n;
  const b = db.prepare("SELECT COUNT(*) n FROM time_off WHERE status = 'requested'").get().n;
  return a + b;
}

function requestsPage(ctx, { error = null, status = 200, focus = null, note = '' } = {}) {
  const { db, tz } = ctx;
  if (error) ctx.flash = { type: 'error', msg: error };
  const order = creationOrder(db);
  const items = [];
  for (const r of requestRows(db, "r.status = 'pending_manager'")) {
    items.push({ type: 'shift', r, order: order.get(r.id)?.n || 0, at: order.get(r.id)?.at || null });
  }
  for (const t of db.prepare("SELECT t.*, t.rowid seq, p.name person_name FROM time_off t JOIN person p ON p.id = t.person_id WHERE t.status = 'requested' ORDER BY t.rowid").all()) {
    items.push({ type: 'time_off', t, order: order.get(t.id)?.n || 0, at: order.get(t.id)?.at || null });
  }
  items.sort((a, b) => a.order - b.order || (a.type === b.type ? (a.r || a.t).seq - (b.r || b.t).seq : a.type === 'shift' ? -1 : 1));

  const waiting = requestRows(db, "r.status = 'pending_target'");
  const decided = requestRows(db, "r.status IN ('approved', 'declined', 'cancelled')").reverse().slice(0, 20);

  const checkBox = (hard, warnings, name) => {
    if (!hard.length && !warnings.length) return html`<p class="checkok">&#10003; No conflicts for ${name}.</p>`;
    return html`${hard.length ? html`<div class="errors conflicts"><b>Refused (hard conflict):</b><ul>${hard.map((h) => html`<li>${h}</li>`)}</ul></div>` : ''}
    ${warnings.length ? html`<div class="warnbox block"><b>${hard.length ? 'Also:' : 'Warning (needs your override note to approve):'}</b><ul>${warnings.map((w) => html`<li>${w}</li>`)}</ul></div>` : ''}`;
  };

  const shiftItem = (r) => {
    const desc = shiftLine(ctx, r);
    const shift = { id: r.shift_id, week_id: r.week_id, position_id: r.position_id, starts_at: r.starts_at, ends_at: r.ends_at };
    const takerId = takerOf(r);
    const started = hasStarted(r);
    let headline;
    let check = '';
    let hard = [];
    let warnings = [];
    if (r.kind === 'claim') {
      const place = placeInLine(db, r);
      headline = html`<b>${r.requester_name}</b> claims the open shift <span class="badge ${place === 1 ? 'info' : 'warn'}">${ordinal(place)} in line</span>`;
    } else if (r.kind === 'swap') {
      headline = html`<b>${r.requester_name}</b> swaps their shift to <b>${r.target_name}</b> <span class="small muted">(${r.target_name} accepted)</span>`;
    } else {
      headline = html`<b>${r.requester_name}</b> asks to drop the shift. Reason: “${r.reason}”`;
    }
    if (takerId) {
      ({ hard, warnings } = checksFor(db, shift, takerId));
      check = checkBox(hard, warnings, firstName({ name: r.kind === 'claim' ? r.requester_name : r.target_name }));
    } else {
      const n = db.prepare(`SELECT COUNT(*) n FROM person p JOIN person_position pp ON pp.person_id = p.id WHERE pp.position_id = ? AND p.active = 1 AND p.id != ?`).get(r.position_id, r.requested_by).n;
      check = html`<p class="checkok">&#10003; No conflicts: the shift becomes open and is announced to ${n} eligible ${n === 1 ? 'person' : 'people'}.</p>`;
    }
    const needNote = !hard.length && warnings.length > 0;
    const isFocus = focus === r.id;
    return html`<li class="card reqcard" id="req-${r.id}">
  <div class="reqhead"><span class="badge info">${KIND_NAME[r.kind]}</span> ${headline}</div>
  <div class="when">${desc}</div>
  ${order.get(r.id) ? html`<p class="small muted">Requested ${fmtInstant(order.get(r.id).at, tz)}</p>` : ''}
  <div class="check"><span class="small muted">Conflict check:</span> ${check}</div>
  ${started ? html`<p class="small muted">This shift has started, so the request can't be approved. Decline it, or edit the shift on the schedule.</p>` : ''}
  <div class="actions">
    ${!started && !hard.length ? html`<form method="post" action="/requests/${r.id}/approve" class="stack">
      ${needNote ? html`<label for="ov-${r.id}">Override note (${OVERRIDE_MIN} to ${OVERRIDE_MAX} characters)</label><textarea id="ov-${r.id}" name="override_note" maxlength="${OVERRIDE_MAX}">${isFocus ? note : ''}</textarea>` : ''}
      <button type="submit">${needNote ? 'Approve with override note' : 'Approve'}</button></form>` : ''}
    <form method="post" action="/requests/${r.id}/decline" class="stack"><input type="hidden" name="back" value="/requests"><button type="submit" class="danger">Decline</button></form>
  </div>
</li>`;
  };

  const timeOffItem = (t) => {
    const clash = timeOffClashMessage({ name: t.person_name }, shiftsTouchingDates(db, t.person_id, t.start_date, t.end_date, tz), tz);
    return html`<li class="card reqcard" id="tof-${t.id}">
  <div class="reqhead"><span class="badge info">Time off</span> <b>${t.person_name}</b> asks for time off</div>
  <div class="when">${t.start_date === t.end_date ? fmtDayDate(t.start_date) : `${fmtDayDate(t.start_date)} to ${fmtDayDate(t.end_date)}`}${t.reason ? html` <span class="muted">(${t.reason})</span>` : ''}</div>
  ${order.get(t.id) ? html`<p class="small muted">Requested ${fmtInstant(order.get(t.id).at, tz)}</p>` : ''}
  <div class="check"><span class="small muted">Conflict check:</span> ${clash ? html`<div class="errors conflicts">${clash}</div>` : html`<p class="checkok">&#10003; No shifts on those days.</p>`}</div>
  <div class="actions">
    <form method="post" action="/time-off/${t.id}/approve" class="stack"><input type="hidden" name="back" value="/requests"><button type="submit">Approve</button></form>
    <form method="post" action="/time-off/${t.id}/decline" class="stack"><input type="hidden" name="back" value="/requests"><button type="submit" class="danger">Decline</button></form>
  </div>
</li>`;
  };

  ctx.page('Requests', html`
<h1>Requests</h1>
<p class="muted">Pending claims, swaps, drops and time off, oldest first, each with its conflict check. Approving a claim or swap runs the checks again for the person taking the shift.</p>
${items.length ? html`<ul class="reqlist">${items.map((i) => (i.type === 'shift' ? shiftItem(i.r) : timeOffItem(i.t)))}</ul>` : html`<p class="card muted">Nothing waiting for a decision.</p>`}

<h2>Swaps waiting for the other person</h2>
${waiting.length ? html`<ul class="reqlist">${waiting.map((r) => html`<li class="card reqcard"><div class="reqhead"><span class="badge">Swap</span> <b>${r.requester_name}</b> asked <b>${r.target_name}</b> to take their shift</div><div class="when">${shiftLine(ctx, r)}</div>
  <p class="small muted">Waiting for ${r.target_name} to accept. It comes here for approval once accepted.</p>
  <form method="post" action="/requests/${r.id}/decline" class="stack"><input type="hidden" name="back" value="/requests"><button type="submit" class="danger small">Decline</button></form></li>`)}</ul>`
    : html`<p class="muted">None.</p>`}

<h2>Recently decided</h2>
${decided.length ? html`<table class="list"><thead><tr><th>Request</th><th>Shift</th><th>Outcome</th></tr></thead><tbody>
${decided.map((r) => html`<tr><td data-label="Request">${KIND_NAME[r.kind]}: ${r.requester_name}${r.target_name ? ` → ${r.target_name}` : ''}</td><td data-label="Shift">${shiftLine(ctx, r)}</td><td data-label="Outcome">${statusBadge(r, null)}${r.decider_name ? html` <span class="small muted">by ${r.decider_name}, ${fmtInstant(r.decided_at, tz)}</span>` : ''}</td></tr>`)}
</tbody></table>` : html`<p class="muted">None yet.</p>`}`, status);
}

// ---------------------------------------------------------------- Routes

export function register({ route }) {
  route('GET', '/my-shifts', 'user', (ctx) => myShiftsPage(ctx));
  route('GET', '/requests', 'manager', (ctx) => requestsPage(ctx));

  // Run a staff action; refusals re-render My shifts with the message.
  const staffAction = (fn) => async (ctx) => {
    const back = safeBack(ctx.form.get('back'), myHome(ctx.person));
    let msg;
    try {
      msg = tx(ctx.db, () => fn(ctx));
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      if (back === '/requests' && ctx.person.is_manager) return requestsPage(ctx, { error: e.message, status: e.status });
      return myShiftsPage(ctx, { error: e.message, status: e.status });
    }
    await flushQueued(ctx.db);
    ctx.redirect(back, { type: 'ok', msg });
  };

  route('POST', '/my/claims', 'user', staffAction((ctx) => {
    const { place } = createClaim(ctx.db, ctx.person, ctx.form.get('shift_id'));
    return `Claim sent to a manager. You are ${ordinal(place)} in line.`;
  }));

  route('POST', '/my/swaps', 'user', staffAction((ctx) => {
    const { target } = createSwap(ctx.db, ctx.person, ctx.form.get('shift_id'), ctx.form.get('target_person_id'));
    return `Swap request sent to ${target.name}. If ${firstName(target)} accepts, a manager approves it.`;
  }));

  route('POST', '/my/drops', 'user', staffAction((ctx) => {
    createDrop(ctx.db, ctx.person, ctx.form.get('shift_id'), ctx.form.get('reason'));
    return 'Drop request sent to a manager.';
  }));

  route('POST', '/requests/:id/accept', 'user', staffAction((ctx) => {
    const { requester } = acceptSwap(ctx.db, ctx.person, ctx.params.id);
    return `You accepted ${requester ? `${requester.name}'s` : 'the'} swap. It is now waiting for a manager.`;
  }));

  route('POST', '/requests/:id/cancel', 'user', staffAction((ctx) => {
    const { req } = cancelRequest(ctx.db, ctx.person, ctx.params.id);
    return `Your ${req.kind} request was cancelled.`;
  }));

  route('POST', '/requests/:id/decline', 'user', staffAction((ctx) => {
    const { req, requester, target } = declineRequest(ctx.db, ctx.person, ctx.params.id);
    const emailed = [requester, req.kind === 'swap' && target && target.id !== ctx.person.id ? target : null].filter(Boolean);
    return `Declined ${requester ? `${requester.name}'s` : 'the'} ${req.kind}. Emailed ${emailed.map((p) => p.name).join(' and ')}.`;
  }));

  route('POST', '/requests/:id/approve', 'manager', async (ctx) => {
    const { db, person } = ctx;
    const note = String(ctx.form.get('override_note') || '');
    let out;
    try {
      out = tx(db, () => approveRequest(db, person, ctx.params.id, note));
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return requestsPage(ctx, { error: e.message, status: e.status, focus: ctx.params.id, note });
    }
    await flushQueued(db);
    const { req, requester, shift } = out;
    const day = fmtDayDate(shiftLocal(shift, ctx.tz).date);
    let msg;
    if (req.kind === 'claim') {
      msg = `Approved: ${requester.name} now works the ${day} ${shift.position_name} shift.`;
      if (out.declinedOthers.length) msg += ` Declined the other ${out.declinedOthers.length === 1 ? 'claim' : 'claims'} (${out.declinedOthers.map((p) => p.name).join(', ')}) and emailed them.`;
    } else if (req.kind === 'swap') {
      msg = `Approved: the ${day} ${shift.position_name} shift moved from ${requester.name} to ${out.told[1].name}. Both were emailed.`;
    } else {
      msg = `Approved: ${requester.name}'s ${day} ${shift.position_name} shift is now open and was announced to ${out.announced} eligible ${out.announced === 1 ? 'person' : 'people'}.`;
    }
    ctx.redirect('/requests', { type: 'ok', msg });
  });
}
