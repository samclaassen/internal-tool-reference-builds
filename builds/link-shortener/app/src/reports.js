'use strict';
// Phase 3 reports: the Link page chart and breakdowns (screen 3), Campaigns
// (screen 4) and the two CSV exports (section 12).
//
// Every report counts counted clicks and scans only (R6). Previews, bots,
// repeats and expired requests are reported separately as "left out".
//
// Reporting days are calendar days in the Settings time zone. "The last N days"
// is today (team time, by the app clock) and the N - 1 days before it, up to now.
const { tzParts, zonedToUtc } = require('./time');
const { getSettings } = require('./store');

const pad = (n) => String(n).padStart(2, '0');
const MAX_EXPORT_DAYS = 731; // two years

// ---- Team-time calendar days ----------------------------------------------------

function dayKey(date, tz) {
  const p = tzParts(new Date(date), tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

// "YYYY-MM-DD" -> the same string if it is a real date, else null.
function parseDayKey(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return m[0];
}

function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

// UTC instant of 00:00 team time on that day (handles DST: days can be 23 or 25 hours).
function startOfDay(key, tz) {
  const [y, m, d] = key.split('-').map(Number);
  return zonedToUtc(y, m, d, 0, 0, tz);
}

function daysBetween(fromKey, toKey) {
  const a = Date.UTC(...fromKey.split('-').map((x, i) => Number(x) - (i === 1 ? 1 : 0)));
  const b = Date.UTC(...toKey.split('-').map((x, i) => Number(x) - (i === 1 ? 1 : 0)));
  return Math.round((b - a) / 86400000) + 1;
}

function dayList(fromKey, toKey) {
  const out = [];
  for (let k = fromKey; k <= toKey; k = addDays(k, 1)) out.push(k);
  return out;
}

// A reporting window over whole team-time days, never past "now".
function rangeWindow(fromKey, toKey, now, tz) {
  const nowIso = new Date(now).toISOString();
  const endIso = startOfDay(addDays(toKey, 1), tz).toISOString();
  return {
    from: fromKey, to: toKey,
    since: startOfDay(fromKey, tz).toISOString(), // inclusive
    until: endIso < nowIso ? endIso : null, // exclusive end, when the range ends before now
    now: nowIso, // inclusive upper bound in every case
    days: dayList(fromKey, toKey),
  };
}

// "The last N days": today in team time and the N - 1 days before it.
function lastNDays(now, tz, n) {
  const today = dayKey(now, tz);
  return rangeWindow(addDays(today, -(n - 1)), today, now, tz);
}

// SQL condition for a window on clicks alias `k` (always bounded by now).
function windowSql(w) {
  const where = ['k.at <= ?'];
  const params = [w.now];
  if (w.since) { where.push('k.at >= ?'); params.push(w.since); }
  if (w.until) { where.push('k.at < ?'); params.push(w.until); }
  return { sql: where.join(' AND '), params };
}

// Day boundaries as JSON for json_each: [[day, startIso, endIso], ...].
function dayBoundsJson(w, tz) {
  return JSON.stringify(w.days.map((d) => [d, startOfDay(d, tz).toISOString(), startOfDay(addDays(d, 1), tz).toISOString()]));
}

// Counted clicks and scans plus previews per team-time day (and per link).
// Only day/link pairs with at least one of them are returned.
function dailyCounts(db, w, tz, { linkIds = null } = {}) {
  const linkFilter = linkIds ? 'AND k.link_id IN (SELECT value FROM json_each(?))' : '';
  const params = [dayBoundsJson(w, tz), w.now];
  if (linkIds) params.push(JSON.stringify(linkIds));
  return db.prepare(`
    WITH days AS (
      SELECT json_extract(value, '$[0]') AS d, json_extract(value, '$[1]') AS s, json_extract(value, '$[2]') AS e FROM json_each(?)
    )
    SELECT days.d AS date, l.id AS link_id, l.slug AS slug,
      sum(k.kind = 'click' AND k.counted = 1) AS clicks,
      sum(k.kind = 'scan' AND k.counted = 1) AS scans,
      sum(k.kind = 'preview') AS previews
    FROM days
    JOIN clicks k ON k.at >= days.s AND k.at < days.e AND k.at <= ?
    JOIN links l ON l.id = k.link_id
    WHERE (k.counted = 1 OR k.kind = 'preview') ${linkFilter}
    GROUP BY days.d, l.id
    ORDER BY days.d, l.slug`).all(...params).map((r) => ({ ...r }));
}

// ---- Screen 3: the Link page report ----------------------------------------------

const PERIODS = [30, 90];

function linkReport(app, linkId, days) {
  const { db, clock } = app;
  const tz = getSettings(db).time_zone;
  const n = PERIODS.includes(Number(days)) ? Number(days) : 30;
  const w = lastNDays(clock.now(), tz, n);
  const byDay = new Map(dailyCounts(db, w, tz, { linkIds: [linkId] }).map((r) => [r.date, r]));
  const daily = w.days.map((d) => ({ date: d, clicks: byDay.get(d)?.clicks || 0, scans: byDay.get(d)?.scans || 0 }));
  const ws = windowSql(w);

  const group = (col) => db.prepare(`
    SELECT k.${col} AS key, sum(k.kind = 'click') AS clicks, sum(k.kind = 'scan') AS scans, count(*) AS total
    FROM clicks k WHERE k.link_id = ? AND k.counted = 1 AND k.kind IN ('click', 'scan') AND ${ws.sql}
    GROUP BY k.${col} ORDER BY total DESC, (k.${col} = '') ASC, k.${col}`).all(linkId, ...ws.params).map((r) => ({ ...r }));

  const left = db.prepare(`
    SELECT coalesce(sum(k.kind = 'preview'), 0) AS previews,
      coalesce(sum(k.kind = 'bot'), 0) AS bots,
      coalesce(sum(k.kind IN ('click', 'scan') AND k.counted = 0), 0) AS repeats,
      coalesce(sum(k.kind = 'expired'), 0) AS expired
    FROM clicks k WHERE k.link_id = ? AND ${ws.sql}`).get(linkId, ...ws.params);

  const totals = daily.reduce((t, d) => ({ clicks: t.clicks + d.clicks, scans: t.scans + d.scans }), { clicks: 0, scans: 0 });
  return { days: n, window: w, daily, totals, countries: group('country'), referrers: group('referrer_domain'), leftOut: { ...left } };
}

// ---- Screen 4: Campaigns ------------------------------------------------------------

const CAMPAIGN_PERIODS = ['30', '90', 'all'];

function breakdown(links, field) {
  const map = new Map();
  for (const l of links) {
    const k = l[field];
    const row = map.get(k) || { key: k, links: 0, clicks: 0, scans: 0, total: 0 };
    row.links += 1; row.clicks += l.clicks; row.scans += l.scans; row.total += l.clicks + l.scans;
    map.set(k, row);
  }
  return [...map.values()].sort((a, b) => b.total - a.total || String(a.key).localeCompare(String(b.key)));
}

function campaignReport(app, period = '30') {
  const { db, clock } = app;
  const tz = getSettings(db).time_zone;
  const p = CAMPAIGN_PERIODS.includes(String(period)) ? String(period) : '30';
  const now = clock.now();
  const w = p === 'all' ? { since: null, until: null, now: now.toISOString(), from: null, to: dayKey(now, tz) } : lastNDays(now, tz, Number(p));
  const ws = windowSql(w);
  const links = db.prepare(`
    SELECT l.id, l.slug, l.title, l.utm_source, l.utm_medium, l.utm_content, l.status, l.campaign_id, l.owner_id, u.name AS owner_name,
      coalesce(sum(k.kind = 'click' AND k.counted = 1), 0) AS clicks,
      coalesce(sum(k.kind = 'scan' AND k.counted = 1), 0) AS scans,
      coalesce(sum(k.kind = 'preview'), 0) AS previews
    FROM links l
    JOIN users u ON u.id = l.owner_id
    LEFT JOIN clicks k ON k.link_id = l.id AND ${ws.sql}
    GROUP BY l.id
    ORDER BY l.slug`).all(...ws.params).map((r) => ({ ...r }));
  const campaigns = db.prepare(`SELECT c.*, u.name AS owner_name FROM campaigns c JOIN users u ON u.id = c.owner_id
    ORDER BY c.archived, c.value`).all().map((c) => {
    const ls = links.filter((l) => l.campaign_id === c.id)
      .sort((a, b) => (b.clicks + b.scans) - (a.clicks + a.scans) || a.slug.localeCompare(b.slug));
    const clicks = ls.reduce((s, l) => s + l.clicks, 0);
    const scans = ls.reduce((s, l) => s + l.scans, 0);
    const previews = ls.reduce((s, l) => s + l.previews, 0);
    return { ...c, links: ls, clicks, scans, total: clicks + scans, previews,
      bySource: breakdown(ls, 'utm_source'), byMedium: breakdown(ls, 'utm_medium') };
  });
  return { period: p, window: w, campaigns };
}

// ---- Section 12: CSV exports --------------------------------------------------------

// RFC 4180 quoting. Text that a spreadsheet would run as a formula (starting with
// = + - @ or a tab/CR) gets a leading apostrophe. Numbers are written as is.
function csvCell(v) {
  if (v == null) return '';
  if (typeof v === 'number') return String(v);
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const LINKS_HEADER = ['short link', 'title', 'destination', 'source', 'medium', 'campaign', 'term', 'content', 'owner',
  'created', 'status', 'counted clicks', 'counted scans'];

// One row per link (the Links filters apply); counted clicks and scans of all time.
function linksCsv(app, links) {
  const { db } = app;
  const s = getSettings(db);
  const counts = new Map(db.prepare(`SELECT link_id,
      sum(kind = 'click' AND counted = 1) AS clicks, sum(kind = 'scan' AND counted = 1) AS scans
    FROM clicks k WHERE k.at <= ? GROUP BY link_id`).all(app.clock.nowIso()).map((r) => [r.link_id, r]));
  const rows = links.map((l) => {
    const c = counts.get(l.id) || { clicks: 0, scans: 0 };
    const created = new Date(l.created_at);
    const p = tzParts(created, s.time_zone);
    return [
      `https://${s.short_domain}/${l.slug}`, l.title, l.destination_url, l.utm_source, l.utm_medium, l.campaign_value,
      l.utm_term || '', l.utm_content || '', l.owner_name,
      `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`, l.status, c.clicks, c.scans,
    ];
  });
  return toCsv(LINKS_HEADER, rows);
}

const CLICKS_HEADER = ['date', 'slug', 'counted clicks', 'counted scans', 'previews'];

// Validate a clicks-export date range (team-time days, inclusive).
function exportRange(app, fromRaw, toRaw) {
  const tz = getSettings(app.db).time_zone;
  const now = app.clock.now();
  const def = lastNDays(now, tz, 30);
  const from = fromRaw ? parseDayKey(fromRaw) : def.from;
  const to = toRaw ? parseDayKey(toRaw) : def.to;
  if (!from || !to) return { error: 'Enter the dates as YYYY-MM-DD.' };
  if (from > to) return { error: 'Choose a start date on or before the end date.' };
  if (daysBetween(from, to) > MAX_EXPORT_DAYS) return { error: `Choose a range of at most ${MAX_EXPORT_DAYS} days.` };
  return { window: rangeWindow(from, to, now, tz) };
}

// One row per link per team-time day that had counted clicks, counted scans or previews.
function clicksCsv(app, w, linkIds) {
  const tz = getSettings(app.db).time_zone;
  const rows = dailyCounts(app.db, w, tz, { linkIds }).map((r) => [r.date, r.slug, r.clicks, r.scans, r.previews]);
  return toCsv(CLICKS_HEADER, rows);
}

module.exports = {
  dayKey, parseDayKey, addDays, startOfDay, dayList, rangeWindow, lastNDays, dailyCounts, linkReport, campaignReport,
  csvCell, toCsv, linksCsv, clicksCsv, exportRange, LINKS_HEADER, CLICKS_HEADER, PERIODS, CAMPAIGN_PERIODS, MAX_EXPORT_DAYS,
};
