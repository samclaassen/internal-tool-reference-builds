'use strict';
// Pure logic for NPS Surveys. No I/O here so it can be unit tested.

function category(score) {
  const s = Number(score);
  if (!Number.isInteger(s) || s < 0 || s > 10) throw new Error('score must be 0 to 10');
  if (s >= 9) return 'promoter';
  if (s >= 7) return 'passive';
  return 'detractor';
}

// NPS = (promoters - detractors) / all * 100, rounded to nearest whole number.
function nps(responses) {
  let p = 0, pa = 0, d = 0;
  for (const r of responses) {
    const c = r.category || category(r.score);
    if (c === 'promoter') p++; else if (c === 'passive') pa++; else d++;
  }
  const n = p + pa + d;
  return { promoters: p, passives: pa, detractors: d, count: n, nps: n ? roundHalfAwayFromZero((p - d) / n * 100) : null };
}

function roundHalfAwayFromZero(x) {
  const r = Math.round(Math.abs(x) + 1e-9);
  return x < 0 ? -r : r;
}

function npsText(result) {
  if (!result || !result.count) return 'No responses';
  return `${result.nps} from ${result.count} response${result.count === 1 ? '' : 's'}`;
}

function rateText(responses, sends) {
  if (!sends) return 'no surveys sent';
  return `${Math.round(responses / sends * 100)}%`;
}

// ---- Time zone helpers ----
const fmtCache = new Map();
function partsIn(date, tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hourCycle: 'h23' });
    fmtCache.set(tz, f);
  }
  const o = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, hh: +o.hour, mm: +o.minute, ss: +o.second, weekday: o.weekday };
}
function localDate(date, tz) {
  const p = partsIn(date, tz);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}
function monthKeyOf(date, tz) { return localDate(date, tz).slice(0, 7); }
// Convert a wall-clock time in tz to a UTC Date.
function zonedToUtc(ymd, hhmm, tz) {
  const [y, m, d] = ymd.split('-').map(Number);
  const [hh, mm] = (hhmm || '00:00').split(':').map(Number);
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 3; i++) {
    const p = partsIn(new Date(guess), tz);
    const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
    const want = Date.UTC(y, m - 1, d, hh, mm);
    guess += want - asUtc;
  }
  return new Date(guess);
}
function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
function dayOfWeek(ymd) { // 0 Sunday .. 6 Saturday
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function isWeekday(ymd) { const w = dayOfWeek(ymd); return w >= 1 && w <= 5; }
function addBusinessDays(ymd, n) {
  let cur = ymd, left = n;
  while (left > 0) { cur = addDays(cur, 1); if (isWeekday(cur)) left--; }
  return cur;
}
function daysBetween(a, b) { // b - a in days, both YYYY-MM-DD
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function monthLabel(key) { const [y, m] = key.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; }
function shiftMonth(key, n) {
  const [y, m] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  return t.toISOString().slice(0, 7);
}
function shortDate(ymd) { // "Mon Oct 19"
  const [, m, d] = ymd.split('-').map(Number);
  return `${DOW[dayOfWeek(ymd)]} ${MONTHS[m - 1].slice(0, 3)} ${d}`;
}

// ---- CSV ----
function parseCsv(text) {
  const rows = []; let row = []; let field = ''; let q = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}
function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const EMAIL_RE = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const IMPORT_COLUMNS = ['email', 'name', 'company', 'plan', 'account_owner_email'];

// R8: preview of an import. existing: Map email -> contact {name, company, plan, account_owner_id}
// people: Map email -> person {id, active}
function importPreview(text, existing, people) {
  const rows = parseCsv(text);
  const out = { new: [], updated: [], unchanged: [], errors: [] };
  if (!rows.length) { out.errors.push({ line: 1, email: '', reason: 'The file is empty' }); return out; }
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const missing = IMPORT_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) { out.errors.push({ line: 1, email: '', reason: 'Missing columns: ' + missing.join(', ') }); return out; }
  const idx = Object.fromEntries(IMPORT_COLUMNS.map((c) => [c, header.indexOf(c)]));
  const seen = new Set();
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const get = (c) => (r[idx[c]] || '').trim();
    const email = get('email').toLowerCase();
    const rec = { line, email, name: get('name'), company: get('company'), plan: get('plan'), ownerEmail: get('account_owner_email').toLowerCase() };
    if (!EMAIL_RE.test(email)) return out.errors.push({ ...rec, reason: `"${get('email')}" is not a valid email address` });
    if (seen.has(email)) return out.errors.push({ ...rec, reason: 'This email appears twice in the file' });
    seen.add(email);
    if (!rec.name) return out.errors.push({ ...rec, reason: 'Name is missing' });
    let ownerId = null;
    if (rec.ownerEmail) {
      const p = people.get(rec.ownerEmail);
      if (!p || !p.active) return out.errors.push({ ...rec, reason: `Account owner ${rec.ownerEmail} is not an active person` });
      ownerId = p.id;
    }
    rec.account_owner_id = ownerId;
    const cur = existing.get(email);
    if (!cur) return out.new.push(rec);
    const changes = [];
    for (const [k, label] of [['name', 'name'], ['company', 'company'], ['plan', 'plan']]) {
      if ((cur[k] || '') !== rec[k]) changes.push({ field: label, from: cur[k] || '', to: rec[k] });
    }
    if ((cur.account_owner_id || null) !== ownerId) changes.push({ field: 'account owner', from: cur.ownerEmail || '', to: rec.ownerEmail });
    if (changes.length) out.updated.push({ ...rec, id: cur.id, changes });
    else out.unchanged.push({ ...rec, id: cur.id });
  });
  return out;
}

module.exports = {
  category, nps, npsText, rateText, roundHalfAwayFromZero,
  partsIn, localDate, monthKeyOf, zonedToUtc, addDays, dayOfWeek, isWeekday, addBusinessDays, daysBetween,
  MONTHS, monthLabel, shiftMonth, shortDate,
  parseCsv, toCsv, csvCell, importPreview, IMPORT_COLUMNS, EMAIL_RE,
};
