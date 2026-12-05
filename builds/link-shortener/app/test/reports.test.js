'use strict';
// Phase 3: reports (Link page, Campaigns), CSV building and the SVG chart.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeApp, user } = require('./helpers');
const REP = require('../src/reports');
const L = require('../src/links');
const { dailyChart, niceScale } = require('../src/charts');
const { HOUR_MS } = require('../src/time');

const TZ = 'America/New_York';
let seq = 0;
function addClick(app, { link_id, at, kind = 'click', counted = 1, country = '', referrer_domain = '' }) {
  app.db.prepare(`INSERT INTO clicks (id, link_id, at, kind, counted, country, referrer_domain, visitor_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(`clk_t_${++seq}`, link_id, new Date(at).toISOString(), kind, counted, country, referrer_domain, crypto.randomBytes(32).toString('hex'));
}

// A parser for the CSV we write (RFC 4180).
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

test('team-time days: keys, adding days, DST-length days and parsing', () => {
  assert.equal(REP.dayKey(new Date('2026-10-15T03:59:00Z'), TZ), '2026-10-14');
  assert.equal(REP.dayKey(new Date('2026-10-15T04:00:00Z'), TZ), '2026-10-15');
  assert.equal(REP.addDays('2026-10-31', 1), '2026-11-01');
  assert.equal(REP.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(REP.startOfDay('2026-11-01', TZ).toISOString(), '2026-11-01T04:00:00.000Z');
  // Nov 1, 2026 is 25 hours long in New York; Mar 8, 2026 is 23 hours.
  assert.equal(REP.startOfDay('2026-11-02', TZ) - REP.startOfDay('2026-11-01', TZ), 25 * HOUR_MS);
  assert.equal(REP.startOfDay('2026-03-09', TZ) - REP.startOfDay('2026-03-08', TZ), 23 * HOUR_MS);
  assert.equal(REP.parseDayKey('2026-02-30'), null);
  assert.equal(REP.parseDayKey('2026-2-3'), null);
  assert.equal(REP.parseDayKey(' 2026-10-15 '), '2026-10-15');
  const w = REP.lastNDays(new Date('2026-10-15T13:00:00Z'), TZ, 30);
  assert.equal(w.from, '2026-09-16');
  assert.equal(w.to, '2026-10-15');
  assert.equal(w.days.length, 30);
  assert.equal(w.since, '2026-09-16T04:00:00.000Z');
  assert.equal(w.until, null); // the range runs up to now
  assert.equal(REP.lastNDays(new Date('2026-10-15T13:00:00Z'), TZ, 90).days.length, 90);
});

test('Link page report for /spring: daily totals, countries US 210 GB 61 CA 40 DE 31, 25 previews', () => {
  const app = makeApp();
  const r = REP.linkReport(app, 'lnk_spring', 30);
  assert.equal(r.days, 30);
  assert.equal(r.daily.length, 30);
  assert.deepEqual(r.totals, { clicks: 342, scans: 0 });
  assert.equal(r.daily.reduce((s, d) => s + d.clicks, 0), 342);
  assert.deepEqual(r.countries.map((c) => [c.key, c.total]), [['US', 210], ['GB', 61], ['CA', 40], ['DE', 31]]);
  assert.deepEqual(r.referrers.map((c) => [c.key, c.total]), [['', 342]]);
  assert.deepEqual(r.leftOut, { previews: 25, bots: 0, repeats: 0, expired: 0 });
  // The chart ends today (team time) and every one of the last 28 days has clicks.
  assert.equal(r.daily.at(-1).date, REP.dayKey(app.clock.now(), TZ));
  assert.equal(r.daily.filter((d) => d.clicks > 0).length >= 28, true);
  const ninety = REP.linkReport(app, 'lnk_spring', 90);
  assert.equal(ninety.daily.length, 90);
  assert.deepEqual(ninety.totals, { clicks: 342, scans: 0 });
  assert.equal(REP.linkReport(app, 'lnk_spring', 7).days, 30); // only 30 or 90
});

test('Link page report for /flyer separates scans from clicks; /webinar-may has nothing in 90 days', () => {
  const app = makeApp();
  const r = REP.linkReport(app, 'lnk_flyer', 30);
  assert.deepEqual(r.totals, { clicks: 3, scans: 57 });
  assert.deepEqual(r.countries.map((c) => [c.key, c.clicks, c.scans, c.total]), [['', 3, 57, 60]]);
  const w = REP.linkReport(app, 'lnk_webinar_may', 90);
  assert.deepEqual(w.totals, { clicks: 0, scans: 0 });
  assert.equal(w.countries.length, 0);
});

test('reports count counted clicks and scans only; previews, bots, repeats and expired are left out', () => {
  const app = makeApp();
  const now = app.clock.now().getTime();
  const at = now - HOUR_MS;
  addClick(app, { link_id: 'lnk_spring_li', at, country: 'FR', referrer_domain: 'linkedin.com' });
  addClick(app, { link_id: 'lnk_spring_li', at, kind: 'scan', country: 'FR' });
  addClick(app, { link_id: 'lnk_spring_li', at, kind: 'click', counted: 0, country: 'FR' }); // repeat
  addClick(app, { link_id: 'lnk_spring_li', at, kind: 'preview', counted: 0, country: 'FR' });
  addClick(app, { link_id: 'lnk_spring_li', at, kind: 'bot', counted: 0, country: 'FR' });
  addClick(app, { link_id: 'lnk_spring_li', at, kind: 'expired', counted: 0, country: 'FR' });
  const r = REP.linkReport(app, 'lnk_spring_li', 30);
  assert.deepEqual(r.totals, { clicks: 129, scans: 1 });
  assert.deepEqual(r.countries.map((c) => [c.key, c.clicks, c.scans, c.total]), [['', 128, 0, 128], ['FR', 1, 1, 2]]);
  assert.deepEqual(r.referrers.map((c) => [c.key, c.total]), [['', 129], ['linkedin.com', 1]]);
  assert.deepEqual(r.leftOut, { previews: 1, bots: 1, repeats: 1, expired: 1 });
  const camp = REP.campaignReport(app, '30').campaigns.find((c) => c.value === 'spring-sale-2026');
  assert.equal(camp.total, 472);
  assert.equal(camp.previews, 26);
});

test('the 30-day window is today plus the 29 days before it, in team time, everywhere', () => {
  const app = makeApp();
  const w = REP.lastNDays(app.clock.now(), TZ, 30);
  addClick(app, { link_id: 'lnk_q4_podcast', at: Date.parse(w.since) }); // first instant: in
  addClick(app, { link_id: 'lnk_q4_podcast', at: Date.parse(w.since) - 1 }); // a millisecond before: out
  addClick(app, { link_id: 'lnk_q4_podcast', at: app.clock.now().getTime() + 1000 }); // after now: out
  assert.equal(REP.linkReport(app, 'lnk_q4_podcast', 30).totals.clicks, 20);
  assert.equal(L.listLinks(app, {}).find((l) => l.slug === 'q4-podcast').clicks_30d, 20);
  assert.equal(REP.campaignReport(app, '30').campaigns.find((c) => c.value === 'q4-launch').clicks, 23);
  assert.equal(REP.linkReport(app, 'lnk_q4_podcast', 90).totals.clicks, 21);
});

test('Campaigns: spring-sale-2026 is 470 (newsletter 342, linkedin 128; email 342, paid-social 128)', () => {
  const app = makeApp();
  const r = REP.campaignReport(app);
  assert.equal(r.period, '30');
  const by = Object.fromEntries(r.campaigns.map((c) => [c.value, c]));
  const s = by['spring-sale-2026'];
  assert.equal(s.total, 470);
  assert.equal(s.clicks, 470);
  assert.equal(s.scans, 0);
  assert.equal(s.previews, 25);
  assert.deepEqual(s.links.map((l) => [l.slug, l.clicks]), [['spring', 342], ['spring-li', 128]]);
  assert.deepEqual(s.bySource.map((x) => [x.key, x.total]), [['newsletter', 342], ['linkedin', 128]]);
  assert.deepEqual(s.byMedium.map((x) => [x.key, x.total]), [['email', 342], ['paid-social', 128]]);
  const q4 = by['q4-launch'];
  assert.deepEqual([q4.clicks, q4.scans, q4.total], [22, 57, 79]);
  assert.deepEqual(q4.bySource.map((x) => [x.key, x.clicks, x.scans]), [['print', 3, 57], ['podcast', 19, 0]]);
  assert.equal(by['webinar-may-2026'].total, 0);
  // All time includes /webinar-may's 88 clicks from before it expired.
  const all = Object.fromEntries(REP.campaignReport(app, 'all').campaigns.map((c) => [c.value, c]));
  assert.equal(all['webinar-may-2026'].total, 88);
  assert.equal(all['spring-sale-2026'].total, 470);
  assert.equal(REP.campaignReport(app, 'bogus').period, '30');
});

test('Campaigns: an archived campaign still reports its links; an empty campaign has no links', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const A = require('../src/admin');
  A.setCampaignArchived(app, maya, 'cmp_spring_sale_2026', true);
  A.createCampaign(app, maya, { value: 'holiday-2026', name: 'Holiday 2026' });
  const by = Object.fromEntries(REP.campaignReport(app).campaigns.map((c) => [c.value, c]));
  assert.equal(by['spring-sale-2026'].archived, 1);
  assert.equal(by['spring-sale-2026'].total, 470);
  assert.equal(by['holiday-2026'].links.length, 0);
  assert.equal(by['holiday-2026'].total, 0);
});

test('CSV cells: quoting, numbers, and spreadsheet formulas neutralised', () => {
  assert.equal(REP.csvCell('plain'), 'plain');
  assert.equal(REP.csvCell(12), '12');
  assert.equal(REP.csvCell(null), '');
  assert.equal(REP.csvCell('a,b'), '"a,b"');
  assert.equal(REP.csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(REP.csvCell('two\nlines'), '"two\nlines"');
  assert.equal(REP.csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(REP.csvCell('+1'), "'+1");
  assert.equal(REP.csvCell('@sum'), "'@sum");
  assert.equal(REP.toCsv(['a', 'b'], [[1, 'x']]), 'a,b\r\n1,x\r\n');
});

test('links CSV: every link with UTM values, owner, created, status and all-time counted clicks and scans', () => {
  const app = makeApp();
  const rows = parseCsv(REP.linksCsv(app, L.listLinks(app, {})));
  assert.deepEqual(rows[0], REP.LINKS_HEADER);
  assert.equal(rows.length, 6);
  const by = Object.fromEntries(rows.slice(1).map((r) => [r[0], Object.fromEntries(rows[0].map((h, i) => [h, r[i]]))]));
  assert.deepEqual(Object.keys(by).sort(), ['flyer', 'q4-podcast', 'spring', 'spring-li', 'webinar-may'].map((s) => `https://go.northwind.example/${s}`));
  const li = by['https://go.northwind.example/spring-li'];
  assert.deepEqual([li.source, li.medium, li.campaign, li.term, li.content, li.owner, li.status, li['counted clicks'], li['counted scans']],
    ['linkedin', 'paid-social', 'spring-sale-2026', '', 'carousel-a', 'Maya Lopez', 'active', '128', '0']);
  assert.equal(li.destination, 'https://northwind.example/pricing?utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a');
  assert.match(li.created, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  const fl = by['https://go.northwind.example/flyer'];
  assert.deepEqual([fl['counted clicks'], fl['counted scans'], fl.owner], ['3', '57', 'Chris Doyle']);
  const web = by['https://go.northwind.example/webinar-may'];
  assert.deepEqual([web.status, web['counted clicks']], ['expired', '88']);
  assert.equal(by['https://go.northwind.example/spring']['counted clicks'], '342'); // previews are not counted
});

test('clicks CSV: one row per link per team-time day with counted clicks, scans or previews', () => {
  const app = makeApp();
  const r = REP.exportRange(app, '', '');
  assert.equal(r.window.days.length, 30);
  const rows = parseCsv(REP.clicksCsv(app, r.window, null));
  assert.deepEqual(rows[0], ['date', 'slug', 'counted clicks', 'counted scans', 'previews']);
  const body = rows.slice(1);
  const keys = body.map((x) => `${x[0]}|${x[1]}`);
  assert.equal(new Set(keys).size, keys.length, 'one row per link per day');
  assert.deepEqual(keys, [...keys].sort(), 'sorted by date then slug');
  const sum = (slug, col) => body.filter((x) => x[1] === slug).reduce((s, x) => s + Number(x[col]), 0);
  assert.equal(sum('spring', 2), 342);
  assert.equal(sum('spring', 4), 25);
  assert.equal(sum('spring-li', 2), 128);
  assert.equal(sum('flyer', 3), 57);
  assert.equal(sum('flyer', 2), 3);
  assert.equal(sum('q4-podcast', 2), 19);
  assert.equal(body.some((x) => x[1] === 'webinar-may'), false);
  for (const x of body) assert.ok(Number(x[2]) + Number(x[3]) + Number(x[4]) > 0);
  // Each of the last 28 days has a /spring row.
  assert.ok(body.filter((x) => x[1] === 'spring').length >= 28);
  // Filtered to one link.
  const only = parseCsv(REP.clicksCsv(app, r.window, ['lnk_flyer'])).slice(1);
  assert.ok(only.length > 0 && only.every((x) => x[1] === 'flyer'));
});

test('clicks CSV: a range across the end of daylight saving time buckets by New York days', () => {
  const app = makeApp();
  // /webinar-may has no clicks near these dates. Nov 1, 2026 runs 04:00Z to 05:00Z the next day (25 hours).
  const link_id = 'lnk_webinar_may';
  addClick(app, { link_id, at: '2026-11-01T04:00:00Z', kind: 'scan' }); // Nov 1, 00:00 EDT
  addClick(app, { link_id, at: '2026-11-02T04:30:00Z', kind: 'scan' }); // Nov 1, 23:30 EST
  addClick(app, { link_id, at: '2026-11-02T05:00:00Z', kind: 'click' }); // Nov 2, 00:00 EST
  addClick(app, { link_id, at: '2026-11-01T03:59:59Z', kind: 'preview', counted: 0 }); // Oct 31, 23:59 EDT
  addClick(app, { link_id, at: '2026-11-01T05:00:00Z', kind: 'bot', counted: 0 }); // not in the export
  const w = REP.rangeWindow('2026-10-31', '2026-11-02', new Date('2027-01-01T00:00:00Z'), TZ);
  const rows = parseCsv(REP.clicksCsv(app, w, [link_id])).slice(1);
  assert.deepEqual(rows, [
    ['2026-10-31', 'webinar-may', '0', '0', '1'],
    ['2026-11-01', 'webinar-may', '0', '2', '0'],
    ['2026-11-02', 'webinar-may', '1', '0', '0'],
  ]);
  // A range that ends before "now" excludes the next day's first instant; "now" caps the range.
  const capped = REP.rangeWindow('2026-11-01', '2026-11-02', new Date('2026-11-02T04:45:00Z'), TZ);
  assert.deepEqual(parseCsv(REP.clicksCsv(app, capped, [link_id])).slice(1), [['2026-11-01', 'webinar-may', '0', '2', '0']]);
});

test('export range validation', () => {
  const app = makeApp();
  assert.equal(REP.exportRange(app, '2026-10-15', '2026-10-01').error, 'Choose a start date on or before the end date.');
  assert.equal(REP.exportRange(app, '2026-13-01', '2026-10-01').error, 'Enter the dates as YYYY-MM-DD.');
  assert.equal(REP.exportRange(app, '2020-01-01', '2026-10-01').error, `Choose a range of at most ${REP.MAX_EXPORT_DAYS} days.`);
  const one = REP.exportRange(app, '2026-10-15', '2026-10-15').window;
  assert.equal(one.days.length, 1);
  assert.equal(one.since, '2026-10-15T04:00:00.000Z');
});

test('SVG chart: one group per day, stacked clicks and scans, nice axis', () => {
  assert.deepEqual(niceScale(0), { max: 4, step: 1 });
  const s13 = niceScale(13);
  assert.ok(s13.max >= 13 && s13.max % s13.step === 0);
  assert.deepEqual(niceScale(342), { max: 400, step: 100 });
  const days = Array.from({ length: 30 }, (_, i) => ({ date: REP.addDays('2026-09-16', i), clicks: i % 3, scans: i === 29 ? 2 : 0 }));
  const svg = String(dailyChart(days));
  assert.match(svg, /^<svg class="chart"/);
  assert.equal((svg.match(/<g data-day=/g) || []).length, 30);
  assert.equal((svg.match(/class="bar-scans"/g) || []).length, 1);
  assert.equal((svg.match(/class="bar-clicks"/g) || []).length, days.filter((d) => d.clicks).length);
  assert.match(svg, /<title>Oct 15: 2 clicks, 2 scans<\/title>/);
  assert.match(svg, /aria-label="Counted clicks and scans per day, Sep 16 to Oct 15: 30 clicks and 2 scans\./);
  assert.doesNotMatch(svg, /style=/); // the CSP blocks inline styles
});
