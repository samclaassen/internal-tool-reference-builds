// Minimal iCalendar (RFC 5545) output for confirmation emails and the personal feed (R8).
const stamp = (isoStr) => isoStr.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const escText = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
export function vevent(b, nowIso) {
  const cancelled = b.status === 'cancelled' || b.status === 'released';
  return ['BEGIN:VEVENT', `UID:${b.id}@room-booking`, `DTSTAMP:${stamp(nowIso)}`, `DTSTART:${stamp(b.starts_at)}`,
    `DTEND:${stamp(b.status === 'released' && b.released_at ? b.released_at : b.ends_at)}`,
    `SUMMARY:${escText(b.title)}`, `LOCATION:${escText(b.space_name)}`, `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    `SEQUENCE:${cancelled ? 1 : 0}`, 'END:VEVENT'].join('\r\n');
}
export function calendar(bookings, nowIso, method = 'PUBLISH') {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Room Booking//EN', `METHOD:${method}`, ...bookings.map((b) => vevent(b, nowIso)), 'END:VCALENDAR', ''].join('\r\n');
}
