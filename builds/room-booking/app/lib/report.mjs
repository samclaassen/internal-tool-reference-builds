// R9: utilisation and no-show rate per room for one week.
/** bookings: [{ startsMs, endsMs, status }] for one room that started in the week. */
export function roomWeekStats(bookings, officeHours) {
  const counted = bookings.filter((b) => b.status !== 'cancelled');
  const usedHours = counted.filter((b) => b.status !== 'released').reduce((h, b) => h + (b.endsMs - b.startsMs) / 3600000, 0);
  const released = counted.filter((b) => b.status === 'released').length;
  return { bookings: counted.length, released, usedHours, officeHours, utilisation: officeHours ? usedHours / officeHours : 0, noShow: counted.length ? released / counted.length : 0 };
}
export const pct = (x) => Math.round(x * 100);
export function totals(rows) {
  const bookings = rows.reduce((n, r) => n + r.bookings, 0);
  const released = rows.reduce((n, r) => n + r.released, 0);
  return { bookings, released, noShow: bookings ? released / bookings : 0 };
}
export function csvLine(values) {
  return values.map((v) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',');
}
export const CSV_HEADER = ['Room', 'Floor', 'Capacity', 'Office hours', 'Booked hours used', 'Utilisation %', 'Bookings', 'Released', 'No-show %'];
