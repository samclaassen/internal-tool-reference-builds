// Phase 4: Reports (R9) and the CSV export (section 12).
import { roomWeekStats, pct, totals, csvLine, CSV_HEADER } from './lib/report.mjs';

export default function phase4(t) {
  const { db, route, send, render, requireAdmin, S, now, today, esc, iso, ms, localToUtc, addDays, fmtDay, toMin, mondayOf } = t;
  t.NAV_ADMIN.unshift(['/admin/reports', 'Reports']);

  function weekReport(monday) {
    const s = S();
    const officeDays = [0, 1, 2, 3, 4, 5, 6].map((n) => addDays(monday, n)).filter((d) => s.office_days.includes(new Date(d + 'T12:00:00Z').getUTCDay())).length;
    const officeHours = officeDays * (toMin(s.office_close) - toMin(s.office_open)) / 60;
    const from = iso(localToUtc(monday, '00:00', s.time_zone)), to = iso(localToUtc(addDays(monday, 7), '00:00', s.time_zone));
    const rooms = db.prepare("SELECT s.*, f.name AS floor_name, f.position FROM space s JOIN floor f ON f.id = s.floor_id WHERE s.kind = 'room' AND s.active = 1 ORDER BY f.position DESC, s.name").all();
    const rows = rooms.map((r) => {
      const bks = db.prepare('SELECT starts_at, ends_at, status FROM booking WHERE space_id = ? AND starts_at >= ? AND starts_at < ?').all(r.id, from, to)
        .map((b) => ({ startsMs: ms(b.starts_at), endsMs: ms(b.ends_at), status: b.status }));
      return { room: r.name, floor: r.floor_name, capacity: r.capacity, ...roomWeekStats(bks, officeHours) };
    });
    return { monday, officeHours, rows, total: totals(rows) };
  }

  const weekParam = (ctx) => { const w = ctx.query.get('week'); return mondayOf(w && /^\d{4}-\d{2}-\d{2}$/.test(w) ? w : addDays(today(), -7)); };
  const hrs = (h) => (Math.round(h * 100) / 100).toString();

  route('GET', '/admin/reports', (ctx) => {
    requireAdmin(ctx);
    const monday = weekParam(ctx);
    const cur = weekReport(monday), prev = weekReport(addDays(monday, -7));
    const prevBy = Object.fromEntries(prev.rows.map((r) => [r.room, r]));
    const body = `<h1>Reports · week of ${fmtDay(monday)}</h1>
    <form method="get" class="row card"><div><label>Week (any day in it)</label><input type="date" name="week" value="${monday}" data-testid="report-week"></div><button data-testid="report-show">Show</button>
    <a class="btn" href="/admin/reports.csv?week=${monday}" data-testid="report-csv" download>Download CSV</a></form>
    <div class="card"><p data-testid="report-noshow" style="font-size:17px"><b>No-show rate: ${pct(cur.total.noShow)}%</b> (${cur.total.released} of ${cur.total.bookings} bookings released) · week before: ${pct(prev.total.noShow)}% (${prev.total.released} of ${prev.total.bookings})</p>
    <table data-testid="report-table"><tr><th>Room</th><th>Floor</th><th>Capacity</th><th>Office hours</th><th>Booked hours used</th><th>Utilisation</th><th>Week before</th><th>Bookings</th><th>Released</th><th>No-show</th></tr>
    ${cur.rows.map((r) => `<tr data-testid="report-row" data-room="${esc(r.room)}"><td>${esc(r.room)}</td><td>${esc(r.floor)}</td><td>${r.capacity}</td><td>${hrs(r.officeHours)}</td><td>${hrs(r.usedHours)}</td>
      <td data-testid="util"><b>${pct(r.utilisation)}%</b> <span style="display:inline-block;height:8px;width:${Math.min(100, pct(r.utilisation))}px;background:#1f5fbf;border-radius:3px"></span></td>
      <td class="muted">${pct(prevBy[r.room]?.utilisation || 0)}%</td><td>${r.bookings}</td><td>${r.released}</td><td>${pct(r.noShow)}%</td></tr>`).join('')}</table>
    <p class="muted">Utilisation = hours of bookings that were not cancelled or released ÷ office hours that week (${hrs(cur.officeHours)}). No-show rate = released ÷ room bookings that started that week, not counting cancelled ones.</p></div>`;
    return render(ctx, 'Reports', body, '/admin/reports');
  });
  route('GET', '/admin/reports.csv', (ctx) => {
    requireAdmin(ctx);
    const monday = weekParam(ctx);
    const rep = weekReport(monday);
    const lines = [csvLine(CSV_HEADER), ...rep.rows.map((r) => csvLine([r.room, r.floor, r.capacity, hrs(r.officeHours), hrs(r.usedHours), pct(r.utilisation), r.bookings, r.released, pct(r.noShow)]))];
    return send(ctx.res, 200, lines.join('\r\n') + '\r\n', 'text/csv; charset=utf-8', { 'content-disposition': `attachment; filename="room-report-${monday}.csv"` });
  });
}
