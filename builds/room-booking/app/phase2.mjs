// Phase 2: booking form, My bookings, desks and Who's in, booking emails with .ics, calendar feed, Outbox.
import { checkRoom, checkDesk, weeklyDates, MAX_SERIES_WEEKS, everyText, clashMessage } from './lib/rules.mjs';
import { calendar } from './lib/ics.mjs';

export default function phase2(t) {
  const { db, route, send, redirect, render, requireUser, requireAdmin, refuse, HttpError, S, now, local, today, span, esc, iso, ms, localToUtc, addDays, fmtDay, toMin, fromMin, logEvent, id } = t;

  t.NAV_MEMBER.push(['/book', 'Book'], ['/my', 'My bookings'], ['/desks', 'Desks']);
  t.NAV_ADMIN.push(['/admin/outbox', 'Outbox']);

  // ----- outbox -----
  function notify(kind, toEmail, subject, body, attachment) {
    const nid = id('n_');
    try {
      db.prepare("INSERT INTO notification (id, created_at, kind, to_email, subject, body, attachment, status) VALUES (?,?,?,?,?,?,?,'queued')").run(nid, iso(now()), kind, toEmail, subject, body, attachment || null);
      // No email provider is configured in this build: the email is logged, not sent.
      const provider = process.env.EMAIL_PROVIDER_URL;
      db.prepare('UPDATE notification SET status = ? WHERE id = ?').run(provider ? 'queued' : 'logged', nid);
    } catch (e) {
      try { db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?").run(String(e.message), nid); } catch { /* never block a booking */ }
    }
    return nid;
  }
  t.notify = notify;

  const bookingFull = (bid) => db.prepare(`SELECT b.*, s.name AS space_name, s.kind, COALESCE(p.name, 'the room display') AS person_name, p.email FROM booking b JOIN space s ON s.id = b.space_id LEFT JOIN person p ON p.id = b.person_id WHERE b.id = ?`).get(bid);
  t.bookingFull = bookingFull;
  const subjectFor = (b) => b.kind === 'desk' ? `Booked: desk ${b.space_name}, ${fmtDay(local(b.starts_at).date)}` : `Booked: ${b.space_name}, ${fmtDay(local(b.starts_at).date)}, ${span(b)}`;
  function confirmEmail(b) {
    notify('booking.confirmed', b.email, subjectFor(b), `${b.title}\n${b.space_name}, ${fmtDay(local(b.starts_at).date)}${b.kind === 'room' ? ', ' + span(b) : ' (all day)'}\n`, calendar([b], iso(now()), 'REQUEST'));
  }
  function cancelEmail(b, reason) {
    const subject = `Cancelled: ${b.space_name}, ${fmtDay(local(b.starts_at).date)}${reason ? ` (${reason})` : ''}`;
    notify('booking.cancelled', b.email, subject, `${b.title}\n${b.space_name}, ${fmtDay(local(b.starts_at).date)}${b.kind === 'room' ? ', ' + span(b) : ''}\n${reason ? 'Reason: ' + reason + '\n' : ''}`, calendar([{ ...b, status: 'cancelled' }], iso(now()), 'CANCEL'));
  }
  t.cancelEmail = cancelEmail;

  // ----- rule checking -----
  function clashFor(spaceId, excludeId) {
    return (startMs, endMs) => {
      const b = db.prepare(`SELECT b.*, COALESCE(p.name, 'the room display') AS person_name FROM booking b LEFT JOIN person p ON p.id = b.person_id WHERE b.space_id = ? AND b.status IN ('booked','checked_in') AND b.id <> ? AND b.starts_at < ? AND b.ends_at > ? ORDER BY b.starts_at LIMIT 1`)
        .get(spaceId, excludeId || '', iso(endMs), iso(startMs));
      if (b) return { kind: 'booking', startMs: ms(b.starts_at), endMs: ms(b.ends_at), personName: b.person_name };
      const k = db.prepare('SELECT * FROM block WHERE space_id = ? AND starts_at < ? AND ends_at > ? LIMIT 1').get(spaceId, iso(endMs), iso(startMs));
      if (k) return { kind: 'block', reason: k.reason };
      return null;
    };
  }
  function canBookRestricted(user, space) {
    if (!space.restricted_to_group_id || user.role === 'admin') return true;
    return !!db.prepare('SELECT 1 FROM group_member WHERE group_id = ? AND person_id = ?').get(space.restricted_to_group_id, user.id);
  }
  function roomCheck(user, space, startMs, endMs, { oneOff = true, excludeId, allowStartedStart = false } = {}) {
    if (!space || space.kind !== 'room' || !space.active) return { rule: 0, message: 'Choose a room.' };
    const g = space.restricted_to_group_id ? db.prepare('SELECT name FROM grp WHERE id = ?').get(space.restricted_to_group_id) : null;
    return checkRoom({ s: S(), space, startMs, endMs, oneOff, nowMs: now(), canBookRestricted: canBookRestricted(user, space), groupName: g?.name, clash: clashFor(space.id, excludeId), allowStartedStart });
  }
  t.roomCheck = roomCheck;
  t.clashFor = clashFor;
  const spaceById = (sid) => db.prepare('SELECT * FROM space WHERE id = ?').get(sid || '');

  /** Insert a booking; if the database refuses an overlap (R1), return the overlap message. */
  function insertBooking(row) {
    try {
      db.prepare(`INSERT INTO booking (id, space_id, person_id, title, starts_at, ends_at, series_id, status, created_by) VALUES (?,?,?,?,?,?,?,'booked',?)`)
        .run(row.id, row.space_id, row.person_id, row.title, row.starts_at, row.ends_at, row.series_id || null, row.created_by);
      return null;
    } catch (e) {
      if (!/OVERLAP/.test(e.message)) throw e;
      const sp = spaceById(row.space_id);
      const c = clashFor(row.space_id)(ms(row.starts_at), ms(row.ends_at));
      return c ? clashMessage(sp, c, S().time_zone) : `${sp.name} is no longer free.`;
    }
  }
  t.insertBooking = insertBooking;

  // ----- booking form -----
  const timeOptions = (sel, fromT, toT) => { const out = []; for (let m = toMin(fromT); m <= toMin(toT); m += 15) out.push(`<option ${fromMin(m) === sel ? 'selected' : ''}>${fromMin(m)}</option>`); return out.join(''); };
  function bookingForm(ctx, v, error, editing) {
    const s = S();
    const rooms = db.prepare("SELECT s.*, f.name AS floor_name FROM space s JOIN floor f ON f.id = s.floor_id WHERE s.kind = 'room' AND s.active = 1 ORDER BY f.position DESC, s.name").all();
    return render(ctx, editing ? 'Edit booking' : 'Book a room', `<h1>${editing ? 'Edit booking' : 'Book a room'}</h1>
    ${error ? `<div class="err" role="alert" data-testid="form-error">${esc(error)}</div>` : ''}
    <form method="post" action="${editing ? `/bookings/${editing}` : '/bookings'}" class="card" id="bf" data-testid="booking-form" style="max-width:640px">
      <label>Room</label><select name="space_id" data-testid="bf-space">${rooms.map((r) => `<option value="${r.id}" ${v.space_id === r.id ? 'selected' : ''}>${esc(r.name)} (${esc(r.floor_name)}, ${r.capacity} seats)</option>`).join('')}</select>
      <label>Title</label><input name="title" value="${esc(v.title || '')}" required style="width:100%" data-testid="bf-title">
      <div class="row"><div><label>Date</label><input type="date" name="date" value="${esc(v.date || today())}" data-testid="bf-date"></div>
      <div><label>Start</label><select name="start" data-testid="bf-start">${timeOptions(v.start || '09:00', '00:00', '23:45')}</select></div>
      <div><label>End</label><select name="end" data-testid="bf-end">${timeOptions(v.end || '10:00', '00:15', '23:45')}</select></div></div>
      ${editing ? '' : `<div class="row"><div><label style="display:inline"><input type="checkbox" name="repeat" value="1" ${v.repeat ? 'checked' : ''} data-testid="bf-repeat"> Repeat weekly</label></div>
      <div><label>Until (last date)</label><input type="date" name="until" value="${esc(v.until || '')}" data-testid="bf-until"></div></div>
      <p class="muted">A weekly booking can repeat for up to ${MAX_SERIES_WEEKS} weeks. Dates that fail a rule are skipped and listed.</p>`}
      <p data-testid="rule-check" aria-live="polite" class="muted"></p>
      <button data-testid="bf-save">${editing ? 'Save changes' : 'Book'}</button>
    </form>
    <script>
      const f = document.getElementById('bf'), out = document.querySelector('[data-testid=rule-check]');
      async function live() {
        const data = Object.fromEntries(new FormData(f)); ${editing ? `data.exclude = '${editing}';` : ''}
        const r = await fetch('/api/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
        const j = await r.json(); out.textContent = j.ok ? (j.note || 'Free, and within the rules.') : j.message; out.style.color = j.ok ? '#1c5a32' : '#8a1f1f';
      }
      f.addEventListener('change', live); live();
    </script>`, '/book');
  }
  route('GET', '/book', (ctx) => {
    requireUser(ctx);
    const q = ctx.query;
    return bookingForm(ctx, { space_id: q.get('space'), date: q.get('date'), start: q.get('start'), end: q.get('end') || (q.get('start') ? fromMin(toMin(q.get('start')) + 30) : undefined) });
  });
  route('POST', '/api/check', (ctx) => {
    const u = requireUser(ctx);
    const b = ctx.body; const tz = S().time_zone;
    const sp = spaceById(b.space_id);
    if (b.repeat) return send(ctx.res, 200, JSON.stringify({ ok: true, note: 'Each date is checked when you book; dates that fail are skipped and listed.' }), 'application/json');
    const r = roomCheck(u, sp, localToUtc(b.date, b.start, tz), localToUtc(b.date, b.end, tz), { excludeId: b.exclude });
    return send(ctx.res, 200, JSON.stringify(r ? { ok: false, message: r.message } : { ok: true }), 'application/json');
  });

  route('POST', '/bookings', (ctx) => {
    const u = requireUser(ctx);
    const b = ctx.body; const s = S(); const tz = s.time_zone;
    const sp = spaceById(b.space_id);
    const title = String(b.title || '').trim() || 'Meeting';
    const v = { ...b, title };
    if (b.repeat) {
      if (!b.until) return send(ctx.res, 422, bookingForm(ctx, v, 'Choose the last date of the weekly booking.'));
      const dates = weeklyDates(b.date, b.until);
      if (dates.length < 2) return send(ctx.res, 422, bookingForm(ctx, v, 'The last date must be at least a week after the first.'));
      if (dates.length > MAX_SERIES_WEEKS) return send(ctx.res, 422, bookingForm(ctx, v, `A weekly booking can repeat for up to ${MAX_SERIES_WEEKS} weeks.`));
      const results = dates.map((d) => {
        const st = localToUtc(d, b.start, tz), en = localToUtc(d, b.end, tz);
        const r = roomCheck(u, sp, st, en, { oneOff: false });
        return { date: d, st, en, error: r?.message };
      });
      if (results.every((r) => r.error)) return send(ctx.res, 422, bookingForm(ctx, v, `No dates could be booked. ${fmtDay(results[0].date)}: ${results[0].error}`));
      const wd = new Date(b.date + 'T12:00:00Z').getUTCDay();
      const sid = id('sr_');
      const made = [], skipped = [];
      db.exec('BEGIN');
      try {
        db.prepare("INSERT INTO series VALUES (?,?,?,?,?,?,?,?,?,0,'active')").run(sid, sp.id, u.id, title, wd, b.start, b.end, b.date, dates[dates.length - 1]);
        for (const r of results) {
          if (r.error) { skipped.push(r); continue; }
          const bid = id('b_');
          const err = insertBooking({ id: bid, space_id: sp.id, person_id: u.id, title, starts_at: iso(r.st), ends_at: iso(r.en), series_id: sid, created_by: u.id });
          if (err) skipped.push({ ...r, error: err }); else made.push(bid);
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      const skippedLines = skipped.map((r) => `Skipped ${fmtDay(r.date)}: ${r.error}`);
      const full = made.map(bookingFull);
      const subject = `Booked: ${sp.name} ${everyText(wd)}, ${made.length} of ${dates.length} dates`;
      const body = `${title}, ${sp.name}, ${everyText(wd)} ${b.start} to ${b.end}\n\nBooked:\n${full.map((x) => '- ' + fmtDay(local(x.starts_at).date)).join('\n')}\n${skippedLines.length ? '\n' + skippedLines.join('\n') + '\n' : ''}`;
      notify('series.confirmed', u.email, subject, body, calendar(full, iso(now()), 'REQUEST'));
      logEvent(db, u.id, 'series.created', { id: sid, made, skipped: skipped.map((r) => ({ date: r.date, reason: r.error })) }, now());
      return render(ctx, 'Booked', `<h1>Weekly booking made</h1><div class="ok" data-testid="series-result"><b>${made.length} bookings made</b>: ${esc(sp.name)} ${everyText(wd)}, ${b.start} to ${b.end}.</div>
      ${skippedLines.length ? `<div class="err" data-testid="series-skipped">${skippedLines.map(esc).join('<br>')}</div>` : ''}
      <ul>${full.map((x) => `<li>${fmtDay(local(x.starts_at).date)}, ${span(x)}</li>`).join('')}</ul><p><a href="/my">My bookings</a></p>`);
    }
    const st = localToUtc(b.date, b.start, tz), en = localToUtc(b.date, b.end, tz);
    const r = roomCheck(u, sp, st, en);
    if (r) return send(ctx.res, 422, bookingForm(ctx, v, r.message));
    const bid = id('b_');
    const err = insertBooking({ id: bid, space_id: sp.id, person_id: u.id, title, starts_at: iso(st), ends_at: iso(en), created_by: u.id });
    if (err) return send(ctx.res, 422, bookingForm(ctx, v, err));
    const full = bookingFull(bid);
    confirmEmail(full);
    logEvent(db, u.id, 'booking.created', { id: bid, space_id: sp.id, starts_at: iso(st), ends_at: iso(en) }, now());
    return redirect(ctx.res, '/my?booked=' + bid);
  });

  // R6: members act only on their own bookings; admins on any.
  function ownOrAdmin(ctx, b) {
    if (!b) throw new HttpError(404, 'No such booking.');
    if (ctx.user.role !== 'admin' && b.person_id !== ctx.user.id) refuse('You can only change your own bookings.');
  }
  t.ownOrAdmin = ownOrAdmin;

  route('GET', '/bookings/:id/edit', (ctx) => {
    requireUser(ctx);
    const b = bookingFull(ctx.params.id); ownOrAdmin(ctx, b);
    if (b.kind !== 'room' || !['booked', 'checked_in'].includes(b.status)) refuse('This booking can’t be changed.');
    return bookingForm(ctx, { space_id: b.space_id, title: b.title, date: local(b.starts_at).date, start: local(b.starts_at).time, end: local(b.ends_at).time }, null, b.id);
  });
  route('POST', '/bookings/:id', (ctx) => {
    requireUser(ctx);
    const b = bookingFull(ctx.params.id); ownOrAdmin(ctx, b);
    if (b.kind !== 'room' || !['booked', 'checked_in'].includes(b.status)) refuse('This booking can’t be changed.');
    const tz = S().time_zone; const v = ctx.body;
    const st = localToUtc(v.date, v.start, tz), en = localToUtc(v.date, v.end, tz);
    const started = ms(b.starts_at) <= now();
    if (started && (st !== ms(b.starts_at) || v.space_id !== b.space_id)) return send(ctx.res, 422, bookingForm(ctx, v, 'This booking has started: only its end can change. To finish early, use End early.', b.id));
    const owner = db.prepare('SELECT * FROM person WHERE id = ?').get(b.person_id);
    const r = roomCheck(owner, spaceById(v.space_id), st, en, { excludeId: b.id, allowStartedStart: started });
    if (r) return send(ctx.res, 422, bookingForm(ctx, v, r.message, b.id));
    try {
      db.prepare('UPDATE booking SET space_id = ?, title = ?, starts_at = ?, ends_at = ? WHERE id = ?').run(v.space_id, String(v.title || b.title).trim(), iso(st), iso(en), b.id);
    } catch (e) {
      if (!/OVERLAP/.test(e.message)) throw e;
      return send(ctx.res, 422, bookingForm(ctx, v, clashMessage(spaceById(v.space_id), clashFor(v.space_id, b.id)(st, en), tz), b.id));
    }
    const full = bookingFull(b.id);
    confirmEmail(full);
    logEvent(db, ctx.user.id, 'booking.changed', { id: b.id, from: { space_id: b.space_id, starts_at: b.starts_at, ends_at: b.ends_at }, to: { space_id: v.space_id, starts_at: iso(st), ends_at: iso(en) } }, now());
    return redirect(ctx.res, '/my?saved=1');
  });

  route('POST', '/bookings/:id/cancel', (ctx) => {
    requireUser(ctx);
    const b = bookingFull(ctx.params.id); ownOrAdmin(ctx, b);
    if (!['booked', 'checked_in'].includes(b.status)) refuse('This booking is already ' + b.status + '.');
    if (b.kind === 'room' && ms(b.starts_at) <= now()) refuse('This booking has started. End it early instead.');
    if (b.kind === 'desk' && local(b.starts_at).date < today()) refuse('This desk booking is in the past.');
    const byAdminForOther = ctx.user.role === 'admin' && b.person_id !== ctx.user.id;
    const reason = String(ctx.body.reason || '').trim();
    if (byAdminForOther && !reason) refuse('Give a reason when cancelling someone else’s booking.');
    db.prepare("UPDATE booking SET status = 'cancelled' WHERE id = ?").run(b.id);
    cancelEmail(b, byAdminForOther ? reason : null);
    logEvent(db, ctx.user.id, 'booking.cancelled', { id: b.id, reason: reason || null }, now());
    return redirect(ctx.res, ctx.body.back || '/my?saved=1');
  });

  route('POST', '/series/:id/cancel', (ctx) => {
    requireUser(ctx);
    const sr = db.prepare('SELECT * FROM series WHERE id = ?').get(ctx.params.id);
    if (!sr) throw new HttpError(404, 'No such series.');
    if (ctx.user.role !== 'admin' && sr.person_id !== ctx.user.id) refuse('You can only change your own bookings.');
    const fut = db.prepare("SELECT id FROM booking WHERE series_id = ? AND status = 'booked' AND starts_at > ?").all(sr.id, iso(now()));
    for (const f of fut) db.prepare("UPDATE booking SET status = 'cancelled' WHERE id = ?").run(f.id);
    db.prepare("UPDATE series SET status = 'ended' WHERE id = ?").run(sr.id);
    const full = fut.map((f) => bookingFull(f.id));
    if (full.length) notify('series.cancelled', full[0].email, `Cancelled: ${full[0].space_name} ${everyText(sr.weekday)} (${full.length} dates)`, full.map((x) => '- ' + fmtDay(local(x.starts_at).date)).join('\n'), calendar(full.map((x) => ({ ...x, status: 'cancelled' })), iso(now()), 'CANCEL'));
    logEvent(db, ctx.user.id, 'series.cancelled', { id: sr.id, cancelled: fut.map((f) => f.id) }, now());
    return redirect(ctx.res, '/my?saved=1');
  });

  // ----- My bookings -----
  route('GET', '/my', (ctx) => {
    const u = requireUser(ctx);
    const rows = db.prepare(`SELECT b.*, s.name AS space_name, s.kind FROM booking b JOIN space s ON s.id = b.space_id WHERE b.person_id = ? AND b.status IN ('booked','checked_in') AND b.ends_at > ? ORDER BY b.starts_at`).all(u.id, iso(now()));
    const series = db.prepare(`SELECT sr.*, s.name AS space_name FROM series sr JOIN space s ON s.id = sr.space_id WHERE sr.person_id = ? AND sr.status = 'active' ORDER BY sr.first_date`).all(u.id);
    const booked = ctx.query.get('booked') ? bookingFull(ctx.query.get('booked')) : null;
    const nowT = now();
    const body = `<h1>My bookings</h1>${booked ? `<div class="ok" data-testid="booked-flash">${esc(subjectFor(booked))}</div>` : ''}${ctx.flash}
    <div class="card"><table data-testid="my-bookings"><tr><th>When</th><th>Space</th><th>Title</th><th>Status</th><th></th></tr>
    ${rows.map((b) => `<tr data-testid="my-booking" data-id="${b.id}"><td>${fmtDay(local(b.starts_at).date)}${b.kind === 'room' ? ', ' + span(b) : ' (all day)'}</td><td>${esc(b.kind === 'desk' ? 'Desk ' + b.space_name : b.space_name)}</td><td>${esc(b.title)}${b.series_id ? ' <span class="pill">weekly</span>' : ''}</td><td>${b.status === 'checked_in' ? 'Checked in' : 'Booked'}</td>
    <td class="row">${MY_ACTIONS.map((f) => f(ctx, b, nowT)).join('')}
    ${b.kind === 'room' && ms(b.starts_at) > nowT ? `<a class="btn secondary" href="/bookings/${b.id}/edit" style="background:#e8edf4;color:#1d2430">Edit</a>` : ''}
    ${(b.kind === 'room' && ms(b.starts_at) > nowT) || (b.kind === 'desk' && local(b.starts_at).date >= today()) ? `<form method="post" action="/bookings/${b.id}/cancel"><button class="secondary" data-testid="cancel">Cancel</button></form>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No upcoming bookings.</td></tr>'}</table></div>
    <div class="card"><h2>Weekly bookings</h2><table><tr><th>Space</th><th>When</th><th>Dates</th><th></th></tr>${series.map((sr) => `<tr data-testid="my-series"><td>${esc(sr.space_name)}</td><td>${esc(sr.title)}, ${everyText(sr.weekday)} ${sr.start_time} to ${sr.end_time}</td><td>${fmtDay(sr.first_date)} to ${fmtDay(sr.last_date)}</td>
    <td><form method="post" action="/series/${sr.id}/cancel"><button class="secondary">Cancel the rest</button></form></td></tr>`).join('') || '<tr><td colspan="4" class="muted">None.</td></tr>'}</table></div>
    <p class="muted">Your private calendar feed: <a href="/calendar/${u.calendar_token}.ics" data-testid="calendar-feed">/calendar/${u.calendar_token}.ics</a></p>`;
    return render(ctx, 'My bookings', body, '/my');
  });
  t.MY_ACTIONS = [];
  const MY_ACTIONS = t.MY_ACTIONS;

  // ----- calendar feed (R8) -----
  route('GET', '/calendar/:file', (ctx) => {
    const tok = ctx.params.file.replace(/\.ics$/, '');
    const p = db.prepare('SELECT * FROM person WHERE calendar_token = ? AND active = 1').get(tok);
    if (!p) throw new HttpError(404, 'No such calendar.');
    const rows = db.prepare(`SELECT b.*, s.name AS space_name FROM booking b JOIN space s ON s.id = b.space_id WHERE b.person_id = ? AND b.ends_at > ? ORDER BY b.starts_at`).all(p.id, iso(now()));
    return send(ctx.res, 200, calendar(rows, iso(now())), 'text/calendar; charset=utf-8');
  });

  // ----- desks and Who's in -----
  route('GET', '/desks', (ctx) => {
    const u = requireUser(ctx);
    const date = ctx.query.get('date') || today();
    const floors = db.prepare('SELECT * FROM floor ORDER BY position').all();
    const rows = db.prepare(`SELECT s.*, b.id AS booking_id, COALESCE(p.name, 'the room display') AS person_name, p.id AS pid FROM space s LEFT JOIN booking b ON b.space_id = s.id AND b.status IN ('booked','checked_in') AND b.starts_at >= ? AND b.starts_at < ? LEFT JOIN person p ON p.id = b.person_id WHERE s.kind = 'desk' AND s.active = 1 ORDER BY s.zone, s.name`)
      .all(iso(localToUtc(date, '00:00', S().time_zone)), iso(localToUtc(addDays(date, 1), '00:00', S().time_zone)));
    const err = ctx.query.get('error');
    const zones = [...new Set(rows.map((r) => r.zone))];
    const body = `<h1>Desks · ${fmtDay(date)}</h1>${err ? `<div class="err" role="alert" data-testid="desk-error">${esc(err)}</div>` : ''}${ctx.query.get('booked') ? `<div class="ok">${esc(ctx.query.get('booked'))}</div>` : ''}
    <form method="get" class="row card"><div><label>Day</label><input type="date" name="date" value="${date}" data-testid="desk-date"></div><button>Show</button></form>
    ${floors.map((f) => { const ds = rows.filter((r) => r.floor_id === f.id); if (!ds.length) return ''; return `<div class="card"><h2>${esc(f.name)}</h2>${[...new Set(ds.map((d) => d.zone))].map((z) => `<p><b>Zone ${esc(z)}</b></p><div class="row">${ds.filter((d) => d.zone === z).map((d) => `<div class="card" style="min-width:130px;margin:0" data-testid="desk" data-desk="${esc(d.name)}"><b>${esc(d.name)}</b><br>
      ${d.booking_id ? `<span class="muted">Taken: ${esc(d.person_name)}</span>` : `<span style="color:#1c5a32">Free</span><form method="post" action="/desks/book"><input type="hidden" name="space_id" value="${d.id}"><input type="hidden" name="date" value="${date}"><button data-testid="book-desk">Book</button></form>`}</div>`).join('')}</div>`).join('')}</div>`; }).join('')}
    <div class="card" data-testid="whos-in"><h2>Who's in · ${fmtDay(date)}</h2>${zones.map((z) => { const ppl = rows.filter((r) => r.zone === z && r.booking_id); return `<p><b>Zone ${esc(z)}</b>: ${ppl.length ? ppl.map((r) => `<span data-testid="whos-in-person">${esc(r.person_name)}</span> (${esc(r.name)})`).join(', ') : '<span class="muted">nobody</span>'}</p>`; }).join('')}
    <p class="muted">${rows.filter((r) => r.booking_id).length} people in.</p></div>`;
    return render(ctx, 'Desks', body, '/desks');
  });
  route('POST', '/desks/book', (ctx) => {
    const u = requireUser(ctx);
    const s = S(); const date = String(ctx.body.date);
    const desk = spaceById(ctx.body.space_id);
    if (!desk || desk.kind !== 'desk' || !desk.active) refuse('Choose a desk.');
    const dayStart = iso(localToUtc(date, '00:00', s.time_zone)), dayEnd = iso(localToUtc(addDays(date, 1), '00:00', s.time_zone));
    const mine = db.prepare(`SELECT s.name FROM booking b JOIN space s ON s.id = b.space_id WHERE b.person_id = ? AND s.kind = 'desk' AND b.status IN ('booked','checked_in') AND b.starts_at >= ? AND b.starts_at < ?`).get(u.id, dayStart, dayEnd);
    const taken = db.prepare(`SELECT p.name FROM booking b LEFT JOIN person p ON p.id = b.person_id WHERE b.space_id = ? AND b.status IN ('booked','checked_in') AND b.starts_at >= ? AND b.starts_at < ?`).get(desk.id, dayStart, dayEnd);
    const msg = checkDesk({ s, date, nowMs: now(), mine: mine?.name, takenBy: taken?.name, deskName: desk.name });
    const back = (q) => redirect(ctx.res, `/desks?date=${date}&${q}`);
    if (msg) { ctx.res.statusCode = 422; return back('error=' + encodeURIComponent(msg)); }
    const bid = id('b_');
    const err = insertBooking({ id: bid, space_id: desk.id, person_id: u.id, title: 'Desk', starts_at: iso(localToUtc(date, s.office_open, s.time_zone)), ends_at: iso(localToUtc(date, s.office_close, s.time_zone)), created_by: u.id });
    if (err) return back('error=' + encodeURIComponent(`Desk ${desk.name} is taken on ${fmtDay(date)}.`));
    const full = bookingFull(bid);
    confirmEmail(full);
    logEvent(db, u.id, 'desk.booked', { id: bid, desk: desk.name, date }, now());
    return back('booked=' + encodeURIComponent(subjectFor(full)));
  });

  // ----- day view: free slots open the booking form -----
  t.setSlotRender((r, date, time, past, row, i) => past
    ? `<div class="slot past" style="grid-row:${row};grid-column:${i + 2}"></div>`
    : `<a class="slot" href="/book?space=${r.id}&date=${date}&start=${time}" style="grid-row:${row};grid-column:${i + 2}" data-testid="slot" data-room="${esc(r.name)}" data-time="${time}" aria-label="Book ${esc(r.name)} at ${time}"></a>`);

  // ----- deactivating a space: cancel its future bookings and email the bookers -----
  t.setCancelFutureButton((s) => `<form method="post" action="/admin/spaces/${s.id}/cancel-future"><label>Reason for the bookers</label><input name="reason" value="${esc(s.name)} is closed" required> <button class="danger" data-testid="cancel-future">Cancel them all and email the bookers</button></form>`);
  route('POST', '/admin/spaces/:id/cancel-future', (ctx) => {
    const u = requireAdmin(ctx);
    const fut = t.futureBookings('b.space_id = ?', ctx.params.id);
    const reason = String(ctx.body.reason || 'space closed').trim();
    for (const b of fut) {
      if (ms(b.starts_at) <= now()) continue;
      db.prepare("UPDATE booking SET status = 'cancelled' WHERE id = ?").run(b.id);
      cancelEmail(bookingFull(b.id), reason);
    }
    db.prepare("UPDATE series SET status = 'ended' WHERE space_id = ? AND status = 'active'").run(ctx.params.id);
    logEvent(db, u.id, 'space.future_cancelled', { id: ctx.params.id, cancelled: fut.map((b) => b.id), reason }, now());
    return redirect(ctx.res, `/admin/spaces/${ctx.params.id}?saved=1`);
  });

  // ----- Outbox -----
  route('GET', '/admin/outbox', (ctx) => {
    requireAdmin(ctx);
    const rows = db.prepare('SELECT * FROM notification ORDER BY created_at DESC, rowid DESC LIMIT 200').all();
    return render(ctx, 'Outbox', `<h1>Outbox</h1><p class="muted">No email provider is configured, so emails are logged, not sent.</p>
    <div class="card"><table data-testid="outbox"><tr><th>When</th><th>To</th><th>Subject</th><th>Body</th><th>.ics</th><th>Status</th></tr>
    ${rows.map((n) => `<tr data-testid="outbox-row"><td>${fmtDay(local(n.created_at).date)} ${local(n.created_at).time}</td><td>${esc(n.to_email)}</td><td data-testid="outbox-subject">${esc(n.subject)}</td><td><pre style="white-space:pre-wrap;margin:0;font:inherit;font-size:13px" data-testid="outbox-body">${esc(n.body)}</pre></td>
    <td>${n.attachment ? `<a href="/admin/outbox/${n.id}/ics" data-testid="outbox-ics">invite.ics</a>` : ''}</td><td>${n.status}${n.error ? ': ' + esc(n.error) : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Nothing yet.</td></tr>'}</table></div>`, '/admin/outbox');
  });
  route('GET', '/admin/outbox/:id/ics', (ctx) => {
    requireAdmin(ctx);
    const n = db.prepare('SELECT * FROM notification WHERE id = ?').get(ctx.params.id);
    if (!n?.attachment) throw new HttpError(404, 'No attachment.');
    return send(ctx.res, 200, n.attachment, 'text/calendar; charset=utf-8', { 'content-disposition': 'attachment; filename="invite.ics"' });
  });
}
