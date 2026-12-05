// Phase 3: check-in, release, strikes, end early, the every-minute job, room displays.
import { calendar } from './lib/ics.mjs';
import { checkInWindow, releaseDeadline } from './lib/checkin.mjs';

export default function phase3(t) {
  const { db, route, send, redirect, render, requireUser, requireAdmin, refuse, HttpError, S, now, local, today, span, esc, iso, ms, localToUtc, addDays, fmtDay, toMin, fromMin, logEvent, id, token, bare, CRON_SECRET, DEV } = t;
  t.NAV_ADMIN.push(['/admin/displays', 'Room displays']);

  // ----- the every-minute job (safe to run twice: each release is a conditional update) -----
  function runJob(actor = 'job') {
    const s = S(); const nowT = now();
    const due = db.prepare(`SELECT b.* FROM booking b JOIN space s ON s.id = b.space_id WHERE s.kind = 'room' AND b.status = 'booked' AND b.starts_at <= ? ORDER BY b.starts_at`)
      .all(iso(nowT - s.check_in_window_minutes * 60000));
    const released = [], ended = [];
    for (const b of due) {
      const at = releaseDeadline(ms(b.starts_at), s.check_in_window_minutes);
      const r = db.prepare("UPDATE booking SET status = 'released', released_at = ? WHERE id = ? AND status = 'booked'").run(iso(at), b.id);
      if (!r.changes) continue;
      released.push(b.id);
      const full = t.bookingFull(b.id);
      logEvent(db, actor, 'booking.released', { id: b.id, released_at: iso(at) }, nowT);
      if (full.email) t.notify('booking.released', full.email, `Released: ${full.space_name} at ${local(at).time} (no check-in)`,
        `${full.title}, ${full.space_name}, ${fmtDay(local(full.starts_at).date)} ${span(full)} was not checked in by ${local(at).time}, so the room was released.`, calendar([full], iso(nowT), 'CANCEL'));
      if (b.series_id) {
        db.prepare('UPDATE series SET released_in_a_row = released_in_a_row + 1 WHERE id = ?').run(b.series_id);
        const sr = db.prepare('SELECT sr.*, sp.name AS space_name FROM series sr JOIN space sp ON sp.id = sr.space_id WHERE sr.id = ?').get(b.series_id);
        if (sr.status === 'active' && sr.released_in_a_row >= s.release_strikes) {
          db.prepare("UPDATE series SET status = 'ended' WHERE id = ?").run(sr.id);
          const fut = db.prepare("SELECT id FROM booking WHERE series_id = ? AND status = 'booked' AND starts_at > ?").all(sr.id, iso(nowT));
          for (const f of fut) db.prepare("UPDATE booking SET status = 'cancelled' WHERE id = ?").run(f.id);
          const futFull = fut.map((f) => ({ ...t.bookingFull(f.id), status: 'cancelled' }));
          const p = db.prepare('SELECT * FROM person WHERE id = ?').get(sr.person_id);
          if (p) t.notify('series.ended', p.email, `Your weekly ${sr.title} in ${sr.space_name} has ended after ${sr.released_in_a_row} missed check-ins`,
            `Nobody checked in to ${sr.title} in ${sr.space_name} ${sr.released_in_a_row} times in a row, so the weekly booking has ended and its ${fut.length} future dates are free again:\n${futFull.map((x) => '- ' + fmtDay(local(x.starts_at).date)).join('\n')}\n`,
            calendar(futFull, iso(nowT), 'CANCEL'));
          logEvent(db, actor, 'series.ended', { id: sr.id, strikes: sr.released_in_a_row, cancelled: fut.map((f) => f.id) }, nowT);
          ended.push(sr.id);
        }
      }
    }
    return { released: released.length, seriesEnded: ended.length };
  }
  t.runJob = runJob;
  route('POST', '/jobs/tick', (ctx) => {
    if (ctx.req.headers['x-cron-secret'] !== CRON_SECRET) return send(ctx.res, 401, JSON.stringify({ error: 'Missing or wrong CRON_SECRET.' }), 'application/json');
    return send(ctx.res, 200, JSON.stringify(runJob('job')), 'application/json');
  });
  t.DEV_EXTRA.push(() => `<form method="post" action="/dev/run-job"><button class="secondary" data-testid="run-job">Run job now</button></form>`);
  route('POST', '/dev/run-job', (ctx) => {
    if (!DEV) refuse('Not available.');
    const r = runJob('dev');
    const back = ctx.req.headers.referer ? new URL(ctx.req.headers.referer) : null;
    const to = back ? back.pathname + (back.search ? back.search + '&' : '?') : '/?';
    return redirect(ctx.res, `${to}job=${r.released}-${r.seriesEnded}`.replace(/job=[^&]*&job=/, 'job='));
  });

  // ----- check in and end early -----
  function checkIn(b, actor) {
    const s = S(); const nowT = now();
    if (b.status === 'checked_in') return null;
    if (b.status !== 'booked') return `This booking is ${b.status}.`;
    const w = checkInWindow(ms(b.starts_at), s.check_in_window_minutes);
    if (nowT < w.opens) return `Check-in opens at ${local(w.opens).time}.`;
    if (nowT > w.closes) return 'The check-in window has closed.';
    db.prepare("UPDATE booking SET status = 'checked_in', checked_in_at = ? WHERE id = ? AND status = 'booked'").run(iso(nowT), b.id);
    if (b.series_id) db.prepare('UPDATE series SET released_in_a_row = 0 WHERE id = ?').run(b.series_id);
    logEvent(db, actor, 'booking.checked_in', { id: b.id }, nowT);
    return null;
  }
  route('POST', '/bookings/:id/checkin', (ctx) => {
    requireUser(ctx);
    const b = t.bookingFull(ctx.params.id); t.ownOrAdmin(ctx, b);
    if (b.kind !== 'room') refuse('Desks need no check-in.');
    const err = checkIn(b, ctx.user.id);
    if (err) refuse(err);
    return redirect(ctx.res, '/my?saved=1');
  });
  route('POST', '/bookings/:id/end', (ctx) => {
    requireUser(ctx);
    const b = t.bookingFull(ctx.params.id); t.ownOrAdmin(ctx, b);
    const nowT = now();
    if (b.status !== 'checked_in' || ms(b.starts_at) > nowT || ms(b.ends_at) <= nowT) refuse('Only a checked-in meeting in progress can end early.');
    const end = Math.max(ms(b.starts_at) + 60000, Math.floor(nowT / 60000) * 60000);
    db.prepare('UPDATE booking SET ends_at = ? WHERE id = ?').run(iso(end), b.id);
    logEvent(db, ctx.user.id, 'booking.ended_early', { id: b.id, ends_at: iso(end), was: b.ends_at }, nowT);
    return redirect(ctx.res, '/my?saved=1');
  });
  t.MY_ACTIONS.push((ctx, b, nowT) => {
    if (b.kind !== 'room') return '';
    const w = checkInWindow(ms(b.starts_at), S().check_in_window_minutes);
    if (b.status === 'booked' && nowT >= w.opens && nowT <= w.closes) return `<form method="post" action="/bookings/${b.id}/checkin"><button data-testid="check-in">Check in</button></form>`;
    if (b.status === 'checked_in' && ms(b.starts_at) <= nowT && ms(b.ends_at) > nowT) return `<form method="post" action="/bookings/${b.id}/end"><button class="secondary" data-testid="end-early">End early</button></form>`;
    return '';
  });

  // ----- room displays (R7) -----
  const roomByToken = (tok) => {
    const r = db.prepare("SELECT * FROM space WHERE display_token = ? AND kind = 'room' AND active = 1").get(tok);
    if (!r) throw new HttpError(404, 'Unknown display.');
    return r;
  };
  function todaySchedule(room) {
    const s = S(); const d = today();
    return db.prepare(`SELECT b.*, COALESCE(p.name, 'the room display') AS person_name FROM booking b LEFT JOIN person p ON p.id = b.person_id WHERE b.space_id = ? AND b.status IN ('booked','checked_in') AND b.starts_at < ? AND b.ends_at > ? ORDER BY b.starts_at`)
      .all(room.id, iso(localToUtc(addDays(d, 1), '00:00', s.time_zone)), iso(localToUtc(d, '00:00', s.time_zone)));
  }
  function displayState(room) {
    const s = S(); const nowT = now();
    const sched = todaySchedule(room).filter((b) => ms(b.ends_at) > nowT);
    // The current booking: in progress, or not yet started but inside its check-in opening (15 minutes before).
    const cur = sched.find((b) => ms(b.starts_at) - 15 * 60000 <= nowT && ms(b.ends_at) > nowT);
    const nextOnes = sched.filter((b) => b !== cur).slice(0, 2);
    const closeT = localToUtc(today(), s.office_close, s.time_zone);
    const openT = localToUtc(today(), s.office_open, s.time_zone);
    const block = db.prepare('SELECT * FROM block WHERE space_id = ? AND starts_at <= ? AND ends_at > ?').get(room.id, iso(nowT), iso(nowT));
    if (cur && cur.status === 'checked_in') return { kind: 'busy', line: `In use: ${cur.title}, until ${local(cur.ends_at).time}`, cur, nextOnes };
    if (cur) {
      const w = checkInWindow(ms(cur.starts_at), s.check_in_window_minutes);
      return { kind: 'pending', line: `${cur.title}, ${span(cur)}. Check in by ${local(w.closes).time}`, cur, nextOnes, canCheckIn: nowT >= w.opens && nowT <= w.closes };
    }
    if (block) return { kind: 'busy', line: `Blocked: ${block.reason}`, nextOnes };
    const officeDay = s.office_days.includes(local(nowT).weekday);
    if (!officeDay || nowT < openT || nowT >= closeT) return { kind: 'busy', line: 'Closed', nextOnes };
    const nextStart = Math.min(closeT, ...sched.map((b) => ms(b.starts_at)).filter((x) => x > nowT));
    const nextBlock = db.prepare('SELECT MIN(starts_at) AS m FROM block WHERE space_id = ? AND starts_at > ?').get(room.id, iso(nowT)).m;
    const until = Math.min(nextStart, nextBlock ? ms(nextBlock) : Infinity);
    return { kind: 'free', line: `Available until ${local(until).time}`, nextOnes, freeMinutes: (until - nowT) / 60000 };
  }
  route('GET', '/display/:token', (ctx) => {
    const room = roomByToken(ctx.params.token);
    const st = displayState(room);
    const err = ctx.query.get('error');
    const html = bare(room.name, `<div class="display ${st.kind}" data-testid="display">
      <h1 data-testid="display-room">${esc(room.name)}</h1>
      ${err ? `<div class="err" role="alert" data-testid="display-error">${esc(err)}</div>` : ''}
      <div class="status" data-testid="display-status">${esc(st.line)}</div>
      ${st.canCheckIn ? `<form method="post" action="/display/${ctx.params.token}/checkin"><button style="font-size:22px;padding:12px 28px" data-testid="display-checkin">Check in</button></form>` : ''}
      ${st.kind === 'free' ? `<div class="row">${[15, 30].map((m) => `<form method="post" action="/display/${ctx.params.token}/book"><input type="hidden" name="minutes" value="${m}"><button style="font-size:20px;padding:12px 22px" data-testid="display-book-${m}">Book ${m} minutes</button></form>`).join('')}</div>` : ''}
      <h2>Next</h2><ul data-testid="display-next">${st.nextOnes.map((b) => `<li>${span(b)} · ${esc(b.title)}</li>`).join('') || '<li class="muted">Nothing else today.</li>'}</ul>
      <p class="muted">${fmtDay(today())} · ${local(now()).time}</p></div>
      <script>setTimeout(() => location.replace(location.pathname), 30000)</script>`);
    return send(ctx.res, 200, html);
  });
  // JSON for the tablet: only its own room, only today.
  route('GET', '/display/:token/schedule', (ctx) => {
    const room = roomByToken(ctx.params.token);
    const asked = ctx.query.get('space_id');
    if (asked && asked !== room.id) refuse('A room display can only read its own room.');
    if (ctx.query.get('date') && ctx.query.get('date') !== today()) refuse('A room display can only read today.');
    const st = displayState(room);
    return send(ctx.res, 200, JSON.stringify({ room: room.name, status: st.line, bookings: todaySchedule(room).map((b) => ({ title: b.title, starts: local(b.starts_at).time, ends: local(b.ends_at).time, status: b.status })) }), 'application/json');
  });
  route('POST', '/display/:token/checkin', (ctx) => {
    const room = roomByToken(ctx.params.token);
    const st = displayState(room);
    if (!st.cur) return redirect(ctx.res, `/display/${ctx.params.token}?error=` + encodeURIComponent('There is no booking to check in.'));
    const err = checkIn(st.cur, 'display');
    return redirect(ctx.res, `/display/${ctx.params.token}` + (err ? '?error=' + encodeURIComponent(err) : ''));
  });
  route('POST', '/display/:token/book', (ctx) => {
    const room = roomByToken(ctx.params.token);
    const minutes = Number(ctx.body.minutes);
    if (![15, 30].includes(minutes)) refuse('A room display books 15 or 30 minutes.');
    const st = displayState(room);
    const back = (e) => redirect(ctx.res, `/display/${ctx.params.token}` + (e ? '?error=' + encodeURIComponent(e) : ''));
    if (st.kind !== 'free') return back('The room is not free now.');
    const nowT = now();
    const start = Math.floor(nowT / 900000) * 900000; // the current 15-minute step
    const end = start + minutes * 60000;
    const r = t.roomCheck({ id: 'display', role: 'member' }, room, start, end, { allowStartedStart: true });
    if (r) return back(r.message);
    const bid = id('b_');
    const err = t.insertBooking({ id: bid, space_id: room.id, person_id: null, title: 'Booked at the room', starts_at: iso(start), ends_at: iso(end), created_by: 'display' });
    if (err) return back(err);
    // Someone is standing at the room, so a booking made there counts as checked in.
    db.prepare("UPDATE booking SET status = 'checked_in', checked_in_at = ? WHERE id = ?").run(iso(nowT), bid);
    logEvent(db, 'display', 'booking.created_at_display', { id: bid, space_id: room.id, minutes }, nowT);
    return back();
  });
  route('GET', '/admin/displays', (ctx) => {
    requireAdmin(ctx);
    const rooms = db.prepare("SELECT * FROM space WHERE kind = 'room' AND active = 1 ORDER BY name").all();
    return render(ctx, 'Room displays', `<h1>Room displays</h1><p class="muted">Open a room's link on the tablet outside it. The link is the secret: regenerate it if a tablet is lost.</p>
    <div class="card"><table><tr><th>Room</th><th>Display link</th><th></th></tr>${rooms.map((r) => `<tr><td>${esc(r.name)}</td><td><a href="/display/${r.display_token}" data-testid="display-link" data-room="${esc(r.name)}">/display/${r.display_token}</a></td>
    <td><form method="post" action="/admin/displays/${r.id}/regenerate"><button class="secondary">Regenerate</button></form></td></tr>`).join('')}</table></div>`, '/admin/displays');
  });
  route('POST', '/admin/displays/:id/regenerate', (ctx) => {
    const u = requireAdmin(ctx);
    db.prepare("UPDATE space SET display_token = ? WHERE id = ? AND kind = 'room'").run(token(), ctx.params.id);
    logEvent(db, u.id, 'display.token_regenerated', { space_id: ctx.params.id }, now());
    return redirect(ctx.res, '/admin/displays');
  });
}
