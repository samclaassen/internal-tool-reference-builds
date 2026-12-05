import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, alertText, decode } from './helpers.js';
import { csvCell, toCsv, ONBOARDING_COLUMNS, TASK_COLUMNS } from '../src/services/exports.js';

// Section 12: CSV exports for the people team.

let t, dana, maya, ben;
before(async () => {
  t = await startApp();
  dana = t.client(); await dana.signInAs('per_dana');
  maya = t.client(); await maya.signInAs('per_maya');
  ben = t.client(); await ben.signInAs('per_ben');
});
after(async () => { await t.close(); });
beforeEach(() => { t.app.resetToSeed(); });

/** Minimal RFC 4180 parser (handles quotes, doubled quotes, commas and newlines in cells). */
function parseCsv(text) {
  assert.equal(text.charCodeAt(0), 0xfeff, 'starts with a UTF-8 byte-order mark');
  const s = text.slice(1);
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r' && s[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

async function download(client, path) {
  const res = await fetch(t.base + path, { headers: { cookie: Object.entries(client.cookies).map(([k, v]) => `${k}=${v}`).join('; ') } });
  return { status: res.status, type: res.headers.get('content-type'), disposition: res.headers.get('content-disposition'), text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer()) };
}

const checkInId = () => t.db.prepare("SELECT id FROM task WHERE onboarding_id = 'onb_leo' AND title = '30-day check-in'").get().id;
const NOTE = 'Leo is settling in well; wants more design critique time.';

test('exports are for the people team only', async () => {
  for (const path of ['/exports/onboardings.csv', '/exports/tasks.csv']) {
    for (const c of [ben, maya]) {
      const r = await c.get(path);
      assert.equal(r.status, 403, path);
      assert.equal(alertText(r.text), 'Only the people team can open this page.');
    }
    const anon = await t.client().get(path);
    assert.equal(anon.status, 401);
  }
  const list = await dana.get('/onboardings');
  assert.match(list.text, /<p id="exports">Export: <a href="\/exports\/onboardings\.csv" download>Onboardings CSV<\/a> · <a href="\/exports\/tasks\.csv" download>Tasks CSV<\/a>/);
  assert.doesNotMatch((await maya.get('/onboardings')).text, /exports\//);
  const filtered = await dana.get('/onboardings?status=upcoming');
  assert.match(filtered.text, /href="\/exports\/tasks\.csv\?status=upcoming"/);
});

test('acceptance: after Maya completes Leo\'s 30-day check-in with a note, the tasks CSV lists every task with owner and due date, without the note', async () => {
  let r = await maya.post(`/tasks/${checkInId()}/done`, { note: NOTE });
  assert.equal(r.status, 303);
  assert.equal(t.db.prepare('SELECT check_in_note FROM task WHERE id = ?').get(checkInId()).check_in_note, NOTE);
  // A skip reason, too, must never be exported.
  const desk = t.db.prepare("SELECT id FROM task WHERE onboarding_id = 'onb_priya' AND title = 'Prepare desk or ship equipment'").get().id;
  r = await dana.post(`/tasks/${desk}/skip`, { reason: 'Fully remote hire' });
  assert.equal(r.status, 303);

  const csv = await download(dana, '/exports/tasks.csv');
  assert.equal(csv.status, 200);
  assert.equal(csv.type, 'text/csv; charset=utf-8');
  assert.equal(csv.disposition, 'attachment; filename="tasks-2026-10-13.csv"');
  assert.ok(csv.text.endsWith('\r\n'));
  assert.ok(!csv.text.includes('settling in'), 'no check-in note');
  assert.ok(!csv.text.includes('Fully remote'), 'no skip reason');
  const rows = parseCsv(csv.text);
  assert.deepEqual(rows[0], TASK_COLUMNS);
  assert.deepEqual(rows[0], ['Onboarding ID', 'Onboarding', 'Title', 'Owner', 'Due date', 'Status', 'Done date']);
  const body = rows.slice(1);
  assert.equal(body.length, t.db.prepare('SELECT COUNT(*) AS n FROM task').get().n);
  assert.equal(body.length, 45);
  const find = (onb, title) => body.find((x) => x[1] === onb && x[2] === title);
  assert.deepEqual(find('Leo Grant', '30-day check-in'), ['onb_leo', 'Leo Grant', '30-day check-in', 'Maya Chen', '2026-11-04', 'Done', '2026-10-13']);
  assert.deepEqual(find('Priya Nair', 'Order laptop'), ['onb_priya', 'Priya Nair', 'Order laptop', 'Ben Cho', '2026-10-19', 'Open', '']);
  assert.deepEqual(find('Priya Nair', 'Prepare desk or ship equipment'), ['onb_priya', 'Priya Nair', 'Prepare desk or ship equipment', 'Ben Cho', '2026-10-23', 'Skipped', '']);
  assert.deepEqual(find('Priya Nair', 'Send welcome email and first-week schedule').slice(3), ['Sam Okafor', '2026-10-16', 'Done', '2026-10-12']);
  assert.deepEqual(find('Kai Brooks', 'Coffee with your buddy').slice(3), ['Jo Park', '2026-11-02', 'Open', '']);
  for (const row of body) {
    assert.equal(row.length, 7);
    assert.match(row[4], /^\d{4}-\d{2}-\d{2}$/, 'every task has a due date');
    assert.ok(row[3], 'every task has an owner');
  }
  // The onboardings CSV does not contain them either.
  const onb = await download(dana, '/exports/onboardings.csv');
  assert.ok(!onb.text.includes('settling in') && !onb.text.includes('Fully remote'));
});

test('the onboardings CSV has new hire, title, manager, start date, status, done, skipped, open and overdue', async () => {
  await dana.post('/onboardings/onb_kai/cancel', { reason: 'Offer withdrawn by candidate' });
  const csv = await download(dana, '/exports/onboardings.csv');
  assert.equal(csv.disposition, 'attachment; filename="onboardings-2026-10-13.csv"');
  assert.ok(!csv.text.includes('Offer withdrawn'), 'no cancel reason');
  const rows = parseCsv(csv.text);
  assert.deepEqual(rows[0], ONBOARDING_COLUMNS);
  assert.deepEqual(rows.slice(1), [
    ['onb_leo', 'Leo Grant', 'Product Designer', 'Maya Chen', '2026-10-05', 'In progress', '10', '0', '5', '2'],
    ['onb_priya', 'Priya Nair', 'Account Executive', 'Sam Okafor', '2026-10-26', 'Upcoming', '1', '0', '15', '0'],
    ['onb_kai', 'Kai Brooks', 'Support Specialist', 'Dana Ruiz', '2026-11-02', 'Cancelled', '0', '0', '14', '0'],
  ]);
  const upcoming = parseCsv((await download(dana, '/exports/onboardings.csv?status=upcoming')).text);
  assert.deepEqual(upcoming.slice(1).map((r) => r[1]), ['Priya Nair']);
  const tasks = parseCsv((await download(dana, '/exports/tasks.csv?status=cancelled')).text);
  assert.equal(tasks.length, 1 + 14);
  assert.ok(tasks.slice(1).every((r) => r[1] === 'Kai Brooks'));
});

test('overdue counts follow the clock (R1)', async () => {
  await dana.post('/dev/clock', { date: '2026-10-22', time: '08:00' });
  const rows = parseCsv((await download(dana, '/exports/onboardings.csv')).text);
  const priya = rows.find((r) => r[1] === 'Priya Nair');
  assert.equal(priya[9], '3'); // Order laptop (Oct 19), accounts and payroll (Oct 21)
  assert.equal((await download(dana, '/exports/tasks.csv')).disposition, 'attachment; filename="tasks-2026-10-22.csv"');
});

test('CSV cells are quoted and spreadsheet formulas are neutralised', async () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a, b'), '"a, b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('@sum'), "'@sum");
  assert.equal(csvCell(-3), '-3');
  assert.equal(csvCell(null), '');
  assert.equal(toCsv(['A', 'B'], [[1, 'x']]), '﻿A,B\r\n1,x\r\n');

  t.db.prepare("UPDATE task SET title = '=cmd|calc, \"quoted\"' WHERE onboarding_id = 'onb_priya' AND title = 'Order laptop'").run();
  const csv = await download(dana, '/exports/tasks.csv');
  assert.ok(csv.text.includes('"\'=cmd|calc, ""quoted"""'));
  assert.ok(parseCsv(csv.text).some((r) => r[2] === '\'=cmd|calc, "quoted"'));
});

test('a people-team member who is also a new hire does not get their own onboarding in the export', async () => {
  t.db.prepare("UPDATE person SET is_people_team = 1 WHERE id = 'per_leo'").run();
  const leo = t.client();
  await leo.signInAs('per_leo');
  const rows = parseCsv((await download(leo, '/exports/onboardings.csv')).text);
  assert.deepEqual(rows.slice(1).map((r) => r[1]), ['Priya Nair', 'Kai Brooks']);
  const tasks = await download(leo, '/exports/tasks.csv');
  assert.ok(!decode(tasks.text).includes('Leo Grant'));
});
