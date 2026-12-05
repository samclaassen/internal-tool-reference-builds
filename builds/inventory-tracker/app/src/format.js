// Formatting helpers and a tiny auto-escaping HTML template tag.

export class SafeHtml {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const raw = (s) => new SafeHtml(String(s));

export function escapeHtml(v) {
  return String(v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function render(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return escapeHtml(v);
}

/** html`<p>${value}</p>` escapes interpolated values; nested html`` results and raw() pass through. */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new SafeHtml(out);
}

export function formatMoney(cents) {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  const c = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}$${dollars}.${c}`;
}

/** Parse "4.25", "$4.25", "1,204.5" into integer cents. Returns null when invalid. */
export function parseMoneyToCents(input) {
  const s = String(input ?? '').trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [d, c = ''] = s.split('.');
  const cents = Number(d) * 100 + Number((c + '00').slice(0, 2));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function centsToInput(cents) {
  return (cents / 100).toFixed(2);
}

/** "1 bottle", "2 bottles", "3 boxes", "4 each". */
export function plural(unit, qty) {
  if (Math.abs(qty) === 1) return unit;
  if (/^each$/i.test(unit) || /s$/i.test(unit)) return unit;
  if (/(x|ch|sh|z)$/i.test(unit)) return unit + 'es';
  return unit + 's';
}
export function qtyUnit(qty, unit) { return `${qty} ${plural(unit, qty)}`; }

export function appTimeZone() {
  return process.env.APP_TIMEZONE || 'UTC';
}

export function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const tz = appTimeZone();
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  }).format(d) + (tz === 'UTC' ? ' UTC' : '');
}

/** Compact date and time for tables, such as "Oct 8, 2026, 6:00 PM" (time zone named in the table hint). */
export function formatShortDateTime(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: appTimeZone(), month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(iso));
}

/** Format a YYYY-MM-DD date. */
export function formatDate(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** The calendar date (YYYY-MM-DD) of a Date in the app time zone. */
export function dateInZone(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: appTimeZone(), year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function addDaysYmd(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
