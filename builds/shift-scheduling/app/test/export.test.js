// Phase 4: calendar feed (R7) with link regeneration, CSV export and the
// one-page print view (section 12). The acceptance checks continue from the
// end of the Phase 3 checks (which continue from the end of Phase 2's), so the
// first test replays both on the same data with the spec's own dates.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp, client, textOf, flashOf } from './helpers.js';
import { flowKit, phase2Checks, phase3Checks } from './flows.js';
import { localToUtc } from '../src/time.js';
import { printLayout } from '../src/routes/export.js';
import { weekCsv } from '../src/export.js';

let t;
let kit;
before(async () => {
  t = await startApp();
  kit = flowKit(t);
});
after(async () => {
  await t.stop();
});

const person = (id) => t.db.prepare('SELECT * FROM person WHERE id = ?').get(id);
const feedUrlOf = (pageHtml) => {
  const m = /href="(\/calendar\/[A-Za-z0-9_-]+\.ics)"/.exec(pageHtml);
  return m && m[1];
};
const vevents = (ics) => ics.split('BEGIN:VEVENT').slice(1).map((v) => v.split('END:VEVENT')[0]);
const unfold = (ics) => ics.replace(/\r\n /g, '');

const EXPECTED_CSV_OCT19 = [
  'Person,Position,Date,Start,End,Hours,Cost',
  'Ana Lima,Barista,2026-10-22,14:00,22:00,8.00,152.00',
  'Ben Cho,Barista,2026-10-19,06:00,14:00,8.00,140.00',
  'Ben Cho,Barista,2026-10-20,06:00,14:00,8.00,140.00',
  'Ben Cho,Barista,2026-10-21,06:00,14:00,8.00,140.00',
  'Ben Cho,Barista,2026-10-22,06:00,14:00,8.00,140.00',
  'Jo Park,Barista,2026-10-23,06:00,14:00,8.00,136.00',
  'Jo Park,Barista,2026-10-25,08:00,16:00,8.00,136.00',
  'Kai Brooks,Kitchen,2026-10-21,07:00,15:00,8.00,148.00',
  'Kai Brooks,Kitchen,2026-10-22,07:00,15:00,8.00,148.00',
  'Lee Grant,Barista,2026-10-19,15:00,22:00,7.00,119.00',
  'Lee Grant,Barista,2026-10-20,14:00,22:00,8.00,136.00',
  'Lee Grant,Barista,2026-10-24,08:00,16:00,8.00,136.00',
  'Mia Torres,Kitchen,2026-10-19,07:00,15:00,8.00,148.00',
  'Mia Torres,Kitchen,2026-10-20,07:00,15:00,8.00,148.00',
  'Mia Torres,Kitchen,2026-10-23,07:00,15:00,8.00,148.00',
  'Mia Torres,Kitchen,2026-10-24,07:00,15:00,8.00,148.00',
  'Rosa Diaz,Shift lead,2026-10-19,10:00,18:00,8.00,208.00',
  'Rosa Diaz,Shift lead,2026-10-20,10:00,18:00,8.00,208.00',
  'Rosa Diaz,Shift lead,2026-10-21,10:00,18:00,8.00,208.00',
  'Rosa Diaz,Shift lead,2026-10-22,10:00,18:00,8.00,208.00',
  'Rosa Diaz,Shift lead,2026-10-23,10:00,18:00,8.00,208.00',
  'Sam Okafor,Barista,2026-10-23,14:00,22:00,8.00,156.00',
  'Sam Okafor,Kitchen,2026-10-25,07:00,15:00,8.00,156.00',
  'Open,Barista,2026-10-21,14:00,22:00,8.00,144.00',
];

// Count pages and read the first page size of a PDF printed by Chromium.
function pdfPages(buf) {
  const s = buf.toString('latin1');
  const pages = (s.match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
  const box = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(s);
  return { pages, width: box ? Number(box[3]) : null, height: box ? Number(box[4]) : null };
}

const CHROMIUM = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p));

function printToPdf(htmlText) {
  const dir = mkdtempSync(join(tmpdir(), 'shift-print-'));
  try {
    const file = join(dir, 'print.html');
    const pdf = join(dir, 'print.pdf');
    writeFileSync(file, htmlText);
    execFileSync(CHROMIUM, ['--headless', '--no-sandbox', '--disable-gpu', '--no-pdf-header-footer', `--user-data-dir=${join(dir, 'profile')}`, `--print-to-pdf=${pdf}`, `file://${file}`], { stdio: 'ignore', timeout: 60000 });
    return pdfPages(readFileSync(pdf));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('Phase 4 acceptance checks, continuing from the end of the Phase 3 checks', async (tt) => {
  await kit.reset();
  const rosa = await kit.signedIn('rosa@harborcafe.example');
  await phase2Checks(t, rosa);
  await phase3Checks(t, rosa);

  await tt.test("Check 1: Ben's feed lists his published shifts with position and times, nothing from the draft week of Oct 26; after regenerating, the old link is Not found", async () => {
    const ben = await kit.signedIn('ben@harborcafe.example');
    // He finds it from My shifts, and from the Calendar nav item.
    const home = await ben.get('/');
    assert.ok(home.text.includes('href="/calendar"'));
    const page = await ben.get('/calendar');
    assert.equal(page.status, 200);
    const pageText = textOf(page.text);
    assert.ok(pageText.includes('Calendar feed'));
    const oldUrl = feedUrlOf(page.text);
    assert.equal(oldUrl, `/calendar/${person('per_ben').calendar_token}.ics`);
    assert.ok(page.text.includes(`webcal://127.0.0.1:${new URL(t.base).port}${oldUrl}`));
    assert.ok(page.text.includes(`value="${t.base}${oldUrl}"`));
    // The preview on the page lists the same 8 shifts.
    assert.ok(pageText.includes('Mon Oct 19 · Barista 06:00 to 14:00'));
    assert.ok(pageText.includes('8 published shifts.'));
    assert.ok(!pageText.includes('Oct 26') && !pageText.includes('Oct 27'));

    // The feed itself needs no sign-in (calendar apps can't sign in).
    const feed = await client(t.base).get(oldUrl);
    assert.equal(feed.status, 200);
    assert.match(feed.headers.get('content-type'), /^text\/calendar/);
    const ics = unfold(feed.text);
    assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
    assert.ok(ics.trimEnd().endsWith('END:VCALENDAR'));
    const events = vevents(ics);
    // Published shifts from 14 days ago to 60 days ahead: Mon to Thu of the
    // published week of Oct 12 and of the (now published) week of Oct 19.
    assert.equal(events.length, 8);
    const summaries = events.map((e) => /SUMMARY:(.*)\r\n/.exec(e)[1]);
    assert.ok(summaries.every((s) => s === 'Barista shift\\, 06:00 to 14:00'), summaries.join(' | '));
    assert.ok(ics.includes('DTSTART:20261019T100000Z\r\nDTEND:20261019T180000Z'));
    assert.ok(ics.includes('DESCRIPTION:Barista at Harbor Café\\nMon Oct 19\\, 06:00 to 14:00 (America/New_York)'));
    assert.ok(ics.includes('UID:shf_next_opening_1@127.0.0.1'));
    // Nothing from the draft week of Oct 26 (Ben has four shifts there).
    const draftBen = t.db.prepare("SELECT s.* FROM shift s JOIN week w ON w.id = s.week_id WHERE w.week_start = '2026-10-26' AND s.person_id = 'per_ben'").all();
    assert.equal(draftBen.length, 4);
    for (const s of draftBen) assert.ok(!ics.includes(s.id));
    assert.ok(!ics.includes('20261026T') && !ics.includes('20261027') && !ics.includes('20261028') && !ics.includes('20261029'));
    // No other person's shifts, no open shifts, no money, no override notes.
    assert.ok(!ics.includes('Kitchen') && !ics.includes('$') && !ics.includes('Covering this week'));
    // A browser-friendly text view of the same feed.
    const asText = await client(t.base).get(`${oldUrl}?view=text`);
    assert.match(asText.headers.get('content-type'), /^text\/plain/);
    assert.equal(asText.text, feed.text);

    // Regenerate: the old link returns Not found, the new one works.
    const r = await ben.post('/calendar/regenerate');
    assert.equal(r.status, 200);
    assert.equal(flashOf(r.text), 'New calendar link made. The old link no longer works: subscribe again with the link below.');
    const newUrl = feedUrlOf(r.text);
    assert.ok(newUrl && newUrl !== oldUrl);
    const gone = await client(t.base).get(oldUrl);
    assert.equal(gone.status, 404);
    assert.equal(gone.text.trim(), 'Not found.');
    assert.equal((await client(t.base).get(`${oldUrl}?view=text`)).status, 404);
    const fresh = await client(t.base).get(newUrl);
    assert.equal(fresh.status, 200);
    assert.equal(vevents(unfold(fresh.text)).length, 8);
    // R9: an event is written, without the token.
    const ev = t.db.prepare("SELECT * FROM event WHERE type = 'person.calendar_link_regenerated'").all();
    assert.equal(ev.length, 1);
    assert.equal(ev[0].actor_id, 'per_ben');
    assert.ok(!ev[0].data.includes(person('per_ben').calendar_token));
  });

  await tt.test("Check 2: exporting the week of Oct 19 downloads a CSV, one row per shift with hours and cost, Ana's dropped Wednesday shown as Open", async () => {
    // The Schedule grid links to it.
    const grid = await rosa.get('/schedule?week=2026-10-19');
    assert.ok(grid.text.includes('href="/schedule/export.csv?week=2026-10-19"'));
    const r = await rosa.get('/schedule/export.csv?week=2026-10-19');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/csv/);
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="harbor-cafe-week-of-2026-10-19.csv"');
    // fetch's text() drops the UTF-8 byte order mark, so check the bytes.
    assert.equal(weekCsv(t.db, t.db.prepare("SELECT * FROM week WHERE week_start = '2026-10-19'").get()).charCodeAt(0), 0xfeff, 'BOM for spreadsheet apps');
    const lines = r.text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    assert.deepEqual(lines, EXPECTED_CSV_OCT19);
    assert.equal(lines.length - 1, t.db.prepare("SELECT COUNT(*) n FROM shift s JOIN week w ON w.id = s.week_id WHERE w.week_start = '2026-10-19'").get().n);
    // Totals add up to the grid's figures.
    const rows = lines.slice(1).map((l) => l.split(','));
    assert.equal(rows.reduce((a, x) => a + Number(x[5]), 0), 191);
    assert.equal(Math.round(rows.reduce((a, x) => a + Number(x[6]) * 100, 0)), 375900);
    assert.ok(textOf(grid.text).includes('Week total: 191 hours, $3,759.00 labor'));
  });

  await tt.test('Check 3: the print view fits the week of Oct 19 on one landscape page', async () => {
    const grid = await rosa.get('/schedule?week=2026-10-19');
    assert.ok(grid.text.includes('href="/schedule/print?week=2026-10-19"'));
    const r = await rosa.get('/schedule/print?week=2026-10-19');
    assert.equal(r.status, 200);
    assert.ok(r.text.includes('@page { size: landscape; margin: 8mm; }'));
    const text = textOf(r.text);
    assert.ok(text.includes('Harbor Café · Week of Oct 19 to 25, 2026'));
    // One table: open shifts plus the eight people with shifts, Mon to Sun.
    assert.equal((r.text.match(/<table/g) || []).length, 1);
    const body = r.text.split('<tbody>')[1].split('</tbody>')[0];
    assert.equal((body.match(/<tr/g) || []).length, 9);
    assert.ok(text.includes('Open shifts 14:00–22:00 Barista'));
    assert.ok(text.includes('Lee Grant 15:00–22:00 Barista 14:00–22:00 Barista'));
    assert.ok(text.includes('Hours 31 32 32 32 32 16 16 191'));
    // The posting copy has no money and no dev bar or navigation.
    assert.ok(!text.includes('$') && !r.text.includes('devbar') && !r.text.includes('Covering this week'));
    // The managers' copy adds labor.
    const withCost = textOf((await rosa.get('/schedule/print?week=2026-10-19&costs=1')).text);
    assert.ok(withCost.includes('Labor $615.00 $632.00 $640.00'), withCost);
    assert.ok(withCost.includes('$3,759.00'));
    if (CHROMIUM) {
      const pdf = printToPdf(r.text);
      assert.equal(pdf.pages, 1, 'one page');
      assert.ok(pdf.width > pdf.height, `landscape (${pdf.width} x ${pdf.height})`);
      const pdf2 = printToPdf((await rosa.get('/schedule/print?week=2026-10-19&costs=1')).text);
      assert.equal(pdf2.pages, 1, 'one page with labor rows too');
    }
  });
});

test('calendar feed: window of 14 days back and 60 ahead, drafts and other people excluded, inactive and unknown tokens Not found, managers can reset a link', async () => {
  await kit.reset();
  const rosa = await kit.signedIn('rosa@harborcafe.example');
  const tok = () => person('per_ben').calendar_token;
  const feed = async () => vevents(unfold((await client(t.base).get(`/calendar/${tok()}.ics`)).text));
  // Fresh seed: only the week of Oct 12 is published; Ben has Mon to Thu.
  assert.equal((await feed()).length, 4);
  // Publishing the draft adds his four shifts of the week of Oct 19.
  await rosa.post('/weeks/wk_next/publish');
  assert.equal((await feed()).length, 8);
  // Move the clock forward 18 days (to Mon Nov 2, 09:00): the week of Oct 12
  // has left the 14-day window; Oct 19 (ended 14:00 on Oct 19) is still in it.
  await rosa.post('/dev/clock', { amount: '18', unit: 'days', back: '/' });
  const ev = await feed();
  assert.equal(ev.length, 4);
  assert.ok(ev.every((e) => /DTSTART:2026102[0-2]|DTSTART:20261019/.test(e)));
  // Another 9 days (Nov 11): Oct 19 to 22 are more than 14 days ago now.
  await rosa.post('/dev/clock', { amount: '9', unit: 'days', back: '/' });
  assert.equal((await feed()).length, 0);
  await kit.reset();

  // Rosa's feed only has her own (Shift lead) shifts.
  const rosaFeed = unfold((await client(t.base).get(`/calendar/${person('per_rosa').calendar_token}.ics`)).text);
  assert.equal(vevents(rosaFeed).length, 5);
  assert.ok(!rosaFeed.includes('Barista') && rosaFeed.includes('Shift lead shift\\, 10:00 to 18:00'));

  // Unknown, malformed and missing-.ics tokens are Not found.
  for (const p of ['/calendar/nope.ics', `/calendar/${'x'.repeat(32)}.ics`, `/calendar/${tok()}`, `/calendar/${tok()}.txt`]) {
    const r = await client(t.base).get(p);
    assert.equal(r.status, 404, p);
  }

  // An inactive person's feed is Not found (Mia has no future shifts once opened).
  const clock = localToUtc('2026-10-15', '09:00', 'America/New_York').toISOString();
  for (const { id } of t.db.prepare("SELECT id FROM shift WHERE person_id = 'per_mia' AND ends_at > ?").all(clock)) {
    await rosa.post(`/shifts/${id}/open`);
  }
  const miaTok = person('per_mia').calendar_token;
  assert.equal((await client(t.base).get(`/calendar/${miaTok}.ics`)).status, 200);
  let r = await rosa.post('/people/per_mia/deactivate');
  assert.equal(person('per_mia').active, 0, flashOf(r.text));
  assert.equal((await client(t.base).get(`/calendar/${miaTok}.ics`)).status, 404);

  // A manager can make a new link for someone (the old one stops working),
  // but staff cannot.
  const ben = await kit.signedIn('ben@harborcafe.example');
  const before = tok();
  r = await ben.post('/people/per_jo/calendar-link');
  assert.equal(r.status, 403);
  const joBefore = person('per_jo').calendar_token;
  assert.equal(person('per_jo').calendar_token, joBefore);
  const edit = await rosa.get('/people/per_ben');
  assert.ok(edit.text.includes('action="/people/per_ben/calendar-link"'));
  assert.ok(!edit.text.includes(before), 'the manager never sees the token');
  r = await rosa.post('/people/per_ben/calendar-link');
  assert.equal(flashOf(r.text), "Ben Cho's old calendar link no longer works. They will find the new link on their Calendar feed page.");
  assert.notEqual(tok(), before);
  assert.equal((await client(t.base).get(`/calendar/${before}.ics`)).status, 404);
  assert.equal((await client(t.base).get(`/calendar/${tok()}.ics`)).status, 200);
  const evRow = t.db.prepare("SELECT * FROM event WHERE type = 'person.calendar_link_regenerated' ORDER BY rowid DESC").get();
  assert.equal(evRow.actor_id, 'per_rosa');
  assert.ok(JSON.parse(evRow.data).summary.includes('Ben Cho'));
  // The Calendar page needs a sign-in.
  r = await client(t.base).get('/calendar', { follow: false });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/signin');
});

test('calendar feed: text is escaped and long lines are folded at 75 octets; shift notes are included, override notes never', async () => {
  await kit.reset();
  const rosa = await kit.signedIn('rosa@harborcafe.example');
  const s = kit.shift('shf_cur_opening_5');
  await rosa.post('/shifts/shf_cur_opening_5', kit.formOf('shf_cur_opening_5', { note: 'Bring keys; open café, then till — thanks, Rosa' }));
  t.db.prepare("UPDATE shift SET override_note = 'Secret manager note' WHERE id = ?").run(s.id);
  const jo = person('per_jo');
  const raw = (await client(t.base).get(`/calendar/${jo.calendar_token}.ics`)).text;
  for (const line of raw.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75, line);
  assert.ok(raw.split('\r\n').some((l) => l.startsWith(' ')), 'some lines were folded');
  const ics = unfold(raw);
  assert.ok(ics.includes('Note: Bring keys\\; open café\\, then till — thanks\\, Rosa'));
  assert.ok(!ics.includes('Secret manager note'));
});

test('CSV export and print view: managers only; any existing week; missing weeks are Not found; escaping and formula guard; midnight shifts', async () => {
  await kit.reset();
  const rosa = await kit.signedIn('rosa@harborcafe.example');
  const ben = await kit.signedIn('ben@harborcafe.example');
  // Staff are refused, even for a published week.
  for (const p of ['/schedule/export.csv?week=2026-10-12', '/schedule/print?week=2026-10-12', '/schedule/export.csv?week=2026-10-19', '/schedule/print?week=2026-10-19']) {
    const r = await ben.get(p);
    assert.equal(r.status, 403, p);
    assert.ok(!r.text.includes('140.00') && !r.text.includes('Barista,2026'));
  }
  // A draft week can be exported by a manager; the file name says draft.
  let r = await rosa.get('/schedule/export.csv?week=2026-10-19');
  assert.equal(r.headers.get('content-disposition'), 'attachment; filename="harbor-cafe-week-of-2026-10-19-draft.csv"');
  const lines = r.text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
  assert.equal(lines.length, 25);
  assert.equal(lines.at(-1), 'Open,Barista,2026-10-24,08:00,16:00,8.00,144.00');
  const cost = lines.slice(1).reduce((a, l) => a + Math.round(Number(l.split(',')[6]) * 100), 0);
  assert.equal(cost, 379200, '$3,792.00 as in section 14');
  // The print view of a draft says so.
  assert.ok(textOf((await rosa.get('/schedule/print?week=2026-10-19')).text).includes('DRAFT: not published'));
  // Any day of the week finds its Monday; missing weeks are Not found.
  r = await rosa.get('/schedule/export.csv?week=2026-10-21');
  assert.match(r.headers.get('content-disposition'), /2026-10-19-draft/);
  assert.equal((await rosa.get('/schedule/export.csv?week=2026-11-30')).status, 404);
  assert.equal((await rosa.get('/schedule/print?week=2026-11-30')).status, 404);

  // Names with commas, quotes and formula characters; a shift crossing midnight.
  t.db.prepare("UPDATE person SET name = '=Lee \"LG\", Grant' WHERE id = 'per_lee'").run();
  await rosa.post('/shifts', { week_id: 'wk_next', date: '2026-10-25', position_id: 'pos_barista', start_time: '22:00', end_time: '06:00', person_id: 'per_ana', note: '' });
  const csv = weekCsv(t.db, t.db.prepare("SELECT * FROM week WHERE id = 'wk_next'").get());
  assert.ok(csv.includes('"\'=Lee ""LG"", Grant",Barista,2026-10-19,14:00,22:00,8.00,136.00'), csv);
  assert.ok(csv.includes('Ana Lima,Barista,2026-10-25,22:00,06:00,8.00,152.00'));
  const pr = textOf((await rosa.get('/schedule/print?week=2026-10-19')).text);
  assert.ok(pr.includes('22:00–06:00 Barista'));
});

test('print layout: one page for small teams at a readable size; large teams get smaller, compact blocks', () => {
  assert.deepEqual(printLayout(Array(9).fill(1)), { size: 11, compact: false });
  const mid = printLayout(Array(20).fill(1));
  assert.ok(!mid.compact && mid.size >= 7 && mid.size < 11, JSON.stringify(mid));
  const big = printLayout(Array(61).fill(1));
  assert.ok(big.compact && big.size >= 4.5 && big.size <= 7, JSON.stringify(big));
  // A cell with two shifts makes its row taller.
  assert.ok(printLayout([...Array(12).fill(1), 2, 2, 2]).size < printLayout(Array(15).fill(1)).size);
});

test('print view of a 40-person week stays on one landscape page', { skip: !CHROMIUM && 'Chromium not installed' }, async () => {
  await kit.reset();
  const rosa = await kit.signedIn('rosa@harborcafe.example');
  // Add 32 more baristas with one shift each in the draft week.
  const insP = t.db.prepare("INSERT INTO person (id, name, email, is_manager, active, wage_cents, max_weekly_minutes, calendar_token) VALUES (?, ?, ?, 0, 1, 1700, 2400, ?)");
  const insPP = t.db.prepare("INSERT INTO person_position (person_id, position_id) VALUES (?, 'pos_barista')");
  const insS = t.db.prepare("INSERT INTO shift (id, week_id, position_id, starts_at, ends_at, person_id) VALUES (?, 'wk_next', 'pos_barista', ?, ?, ?)");
  for (let i = 0; i < 32; i++) {
    const id = `per_extra_${i}`;
    insP.run(id, `Extra Person ${String(i).padStart(2, '0')}`, `extra${i}@harborcafe.example`, `tok_extra_${i}_${'x'.repeat(20)}`);
    insPP.run(id);
    const day = `2026-10-${String(19 + (i % 7)).padStart(2, '0')}`;
    insS.run(`shf_extra_${i}`, localToUtc(day, '09:00', 'America/New_York').toISOString(), localToUtc(day, '17:00', 'America/New_York').toISOString(), id);
  }
  const r = await rosa.get('/schedule/print?week=2026-10-19&costs=1');
  const body = r.text.split('<tbody>')[1].split('</tbody>')[0];
  assert.equal((body.match(/<tr/g) || []).length, 41);
  const pdf = printToPdf(r.text);
  assert.equal(pdf.pages, 1);
  assert.ok(pdf.width > pdf.height);
});

test('with dates relative to a real today (Sat Nov 7, 2026) the feed and export read the same, with shifted dates', async () => {
  const t2 = await startApp({ realNow: () => localToUtc('2026-11-07', '12:00', 'America/New_York') });
  try {
    const rosa = client(t2.base);
    await rosa.signIn('rosa@harborcafe.example');
    const ben = t2.db.prepare("SELECT * FROM person WHERE id = 'per_ben'").get();
    const ics = unfold((await client(t2.base).get(`/calendar/${ben.calendar_token}.ics`)).text);
    // Clock Thu Nov 5 09:00; Ben's Mon to Thu Nov 2 to 5 (EST after Nov 1).
    assert.equal(vevents(ics).length, 4);
    assert.ok(ics.includes('DTSTART:20261102T110000Z'));
    assert.ok(ics.includes('Mon Nov 2\\, 06:00 to 14:00'));
    const csv = await rosa.get('/schedule/export.csv?week=2026-11-09');
    const lines = csv.text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    assert.equal(lines.length, 25);
    assert.equal(lines.at(-1), 'Open,Barista,2026-11-14,08:00,16:00,8.00,144.00');
    assert.ok(textOf((await rosa.get('/schedule/print?week=2026-11-09')).text).includes('Week of Nov 9 to 15, 2026'));
  } finally {
    await t2.stop();
  }
});
