const { waitText, BASE, signInAs, api, txt, bodyText, eq, has, lacks, refused, assert } = require('./lib');

const WEEKS = ['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04'];
const SLUG = n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-');
// Section 14 "Resulting Schedule"
const GRID = {
  'Ana Lima': ['0/40', '0/24', '4/40', '4/40', '4/40', '0/32', '0/32', '0/40'],
  'Ben Cho': ['32/32', '32/24 Over', '32/32', '32/32', '24/32', '0/32', '0/32', '0/32'],
  'Jo Park': ['16/24', '16/24', '24/24', '24/24', '0/24', '0/0 Off', '0/24', '0/24'],
  'Lee Park': ['40/36 Over', '24/24', '40/40', '40/40', '40/40', '0/32', '0/32', '0/40'],
  'Maya Chen': ['40/40', '0/0 Off', '44/40 Tentative over', '44/40 Tentative over', '44/40 Tentative over', '24/32', '0/32', '0/40'],
  'Priya Nair': ['10/30', '4/12', '10/30', '10/30', '10/30', '0/24', '0/24', '0/30'],
  'Sam Okafor': ['0/40', '16/24', '16/40', '16/16', '16/40', '0/32', '0/32', '0/40'],
  'Tom Bennett': ['0/40', '0/24', '0/40', '0/40', '0/40', '0/32', '0/32', '0/40'],
};

async function cell(page, name, week) {
  const s = SLUG(name);
  const h = await txt(page.getByTestId(`cell-hours-${s}-${week}`));
  const st = await txt(page.getByTestId(`cell-status-${s}-${week}`));
  return st ? `${h} ${st}` : h;
}
async function people(page) { const r = await (await page.request.get(BASE + '/api/dev/people')).json(); return r.people || r; }
async function selectByText(locator, text) {
  const v = await locator.evaluate((el, t) => { const o = [...el.options].find(o => o.textContent.trim() === t) || [...el.options].find(o => o.textContent.trim().startsWith(t + ' (')); return o ? o.value : null; }, text);
  if (v === null) throw new Error('no option ' + text);
  await locator.selectOption(v);
}
async function fillBooking(page, { person, project, phase, first, last, hours, unit }) {
  if (person) await selectByText(page.getByTestId('booking-person'), person);
  if (project) await selectByText(page.getByTestId('booking-project'), project);
  if (phase) await selectByText(page.getByTestId('booking-phase'), phase);
  if (first) await page.getByTestId('booking-first-week').fill(first);
  if (last) await page.getByTestId('booking-last-week').fill(last);
  if (hours !== undefined) await page.getByTestId('booking-hours').fill(String(hours));
  if (unit) await selectByText(page.getByTestId('booking-unit'), unit);
}
async function save(page) {
  await page.getByTestId('booking-save').click();
  await page.waitForTimeout(600);
}

module.exports = [
  async function c1(page) {
    await signInAs(page, 'Maya Chen');
    await page.goto(BASE + '/');
    const heads = [];
    for (const w of WEEKS) heads.push(await txt(page.getByTestId('schedule-week-' + w)));
    eq(heads[0].startsWith('16 Nov'), true); eq(heads[7].startsWith('4 Jan 2027'), true);
    const rows = page.locator('[data-testid^="schedule-row-"]');
    const names = [];
    for (let i = 0; i < await rows.count(); i++) names.push(await txt(rows.nth(i).locator('[data-testid^="schedule-person-name-"]')));
    eq(JSON.stringify(names), JSON.stringify(Object.keys(GRID)));
    let n = 0;
    for (const [name, cells] of Object.entries(GRID)) for (let i = 0; i < 8; i++) { eq(await cell(page, name, WEEKS[i]), cells[i], `${name} ${WEEKS[i]}`); n++; }
    return `Headers ${heads[0]} … ${heads[7]}; rows ${names.join(', ')}; all ${n} cells match section 14 (e.g. Lee 16 Nov "40/36 Over", Ben 23 Nov "32/24 Over", Maya 23 Nov "0/0 Off", 30 Nov "44/40 Tentative over", Jo 21 Dec "0/0 Off").`;
  },
  async function c2(page) {
    await page.goto(BASE + '/');
    eq(await txt(page.getByTestId('team-hours-2026-11-16')), '138/282');
    eq(await txt(page.getByTestId('team-util-2026-11-16')), '49%');
    eq(await txt(page.getByTestId('team-hours-2026-11-23')), '92/156');
    eq(await txt(page.getByTestId('team-util-2026-11-23')), '59%');
    eq(await txt(page.getByTestId('cell-8w-util-maya-chen')), '52%');
    eq(await txt(page.getByTestId('cell-8w-tentative-maya-chen')), '74% with tentative');
    eq(await txt(page.getByTestId('cell-8w-util-tom-bennett')), '0%');
    await selectByText(page.getByTestId('schedule-skill-filter'), 'Frontend');
    await page.waitForURL(/skill=/);
    const rows = page.locator('[data-testid^="schedule-row-"]');
    const names = [];
    for (let i = 0; i < await rows.count(); i++) names.push(await txt(rows.nth(i).locator('[data-testid^="schedule-person-name-"]')));
    eq(JSON.stringify(names), JSON.stringify(['Lee Park', 'Sam Okafor', 'Tom Bennett']));
    eq(await txt(page.getByTestId('team-hours-2026-11-23')), '40/72');
    eq(await txt(page.getByTestId('team-util-2026-11-23')), '56%');
    return 'Team 16 Nov "138/282" "49%", 23 Nov "92/156" "59%"; Maya 8 weeks "52%" "74% with tentative"; Tom "0%"; Frontend filter → Lee Park, Sam Okafor, Tom Bennett, Team 23 Nov "40/72" "56%".';
  },
  async function c3(page) {
    await page.goto(BASE + '/');
    await page.getByTestId('cell-link-priya-nair-2026-11-23').click();
    await page.getByTestId('week-detail').waitFor();
    const d = await txt(page.getByTestId('week-detail'));
    for (const s of ['Mon 23 Nov: 6 h', 'Tue 24 Nov: 6 h', 'Wed 25 Nov: Time off', 'Thu 26 Nov: Thanksgiving', 'Fri 27 Nov: Day after Thanksgiving', 'Sat 28 Nov: Not a working day', 'Sun 29 Nov: Not a working day', 'Capacity: 12 h', 'Studio website (Refresh): 4 h · 2 h a day · Confirmed', 'Booked: 4 h of 12 h']) has(d, s);
    eq(await txt(page.getByTestId('week-detail-heading')), 'Priya Nair, week of 23 Nov');
    await page.goto(BASE + '/');
    await page.getByTestId('cell-link-lee-park-2026-11-16').click();
    await page.getByTestId('week-detail').waitFor();
    has(await txt(page.getByTestId('week-detail-day-2026-11-20')), 'Fri 20 Nov: 4 h (time off 4 h)');
    return 'Priya 23 Nov panel: Mon/Tue 6 h, Wed Time off, Thu Thanksgiving, Fri Day after Thanksgiving, Sat/Sun Not a working day, "Capacity: 12 h", "Studio website (Refresh): 4 h · 2 h a day · Confirmed", "Booked: 4 h of 12 h". Lee 16 Nov: "Fri 20 Nov: 4 h (time off 4 h)".';
  },
  async function c4(page) {
    await signInAs(page, 'Maya Chen');
    await page.goto(BASE + '/');
    eq(await page.getByTestId('schedule-add-booking').count(), 0);
    await page.goto(BASE + '/bookings/new');
    has(await bodyText(page), 'Planners only.');
    eq(await page.getByTestId('booking-form').count(), 0);
    const ppl = await people(page);
    const opts = await (await page.request.get(BASE + '/api/booking-options')).json().catch(() => null);
    const sam = ppl.find(p => p.name === 'Sam Okafor');
    const r = await api(page, 'POST', '/api/bookings', { person_id: sam.id, phase_id: 'x', first_week: '2026-12-07', last_week: '2026-12-07', unit: 'per_week', hours: 20 });
    refused(r, 'Planners only.');
    return `No Add booking button; /bookings/new shows "Planners only." and no form; POST /api/bookings → ${r.status} "${r.json.error}".`;
  },
  async function c5(page) {
    await signInAs(page, 'Ana Lima');
    await page.goto(BASE + '/bookings/new');
    await fillBooking(page, { person: 'Sam Okafor', project: 'Orchard app redesign', phase: 'Design', first: '2026-12-07', last: '2026-12-07', hours: 20, unit: 'a week' });
    await waitText(page.getByTestId('booking-preview-week-2026-12-07'), 'Week of 7 Dec: 36 h of 16 h · Over by 20 h');
    await waitText(page.getByTestId('booking-preview-phase'), 'Orchard app redesign (Design): 164 h of 160 h · Over by 4 h');
    await save(page);
    await page.goto(BASE + '/');
    eq(await cell(page, 'Sam Okafor', '2026-12-07'), '36/16 Over');
    return 'Preview "Week of 7 Dec: 36 h of 16 h · Over by 20 h" and "Orchard app redesign (Design): 164 h of 160 h · Over by 4 h"; saved; Sam 7 Dec "36/16 Over".';
  },
  async function c6(page) {
    await page.goto(BASE + '/bookings/new');
    await fillBooking(page, { person: 'Priya Nair', project: 'Lumen rebrand', phase: 'Identity' });
    const box = page.getByTestId('booking-tentative');
    eq(await box.isChecked(), true);
    eq(await box.isDisabled(), true);
    await fillBooking(page, { first: '2026-11-30', last: '2026-11-30', hours: 2, unit: 'a day' });
    await save(page);
    await page.goto(BASE + '/');
    eq(await cell(page, 'Priya Nair', '2026-11-30'), '20/30');
    const ppl = await people(page);
    const opts = await (await page.request.get(BASE + '/api/booking-options')).json();
    const lumen = JSON.stringify(opts);
    const priya = ppl.find(p => p.name === 'Priya Nair');
    const proj = (opts.projects || []).find(p => p.name === 'Lumen rebrand');
    const phaseId = proj.phases[0].id;
    const r = await api(page, 'POST', '/api/bookings', { person_id: priya.id, phase_id: phaseId, first_week: '2026-12-07', last_week: '2026-12-07', unit: 'per_week', hours: 2, tentative: false });
    refused(r, 'Lumen rebrand is tentative, so its bookings are too.');
    return `Tentative ticked and disabled on Lumen rebrand; 2 h a day, week of 30 Nov saved; Priya 30 Nov "20/30" (no status); POST tentative:false → ${r.status} "${r.json.error}".`;
  },
  async function c7(page) {
    await page.goto(BASE + '/bookings/new');
    const err = page.getByTestId('booking-form-error');
    await fillBooking(page, { person: 'Tom Bennett', project: 'Studio website', phase: 'Refresh', first: '2026-11-30', last: '2026-11-30', hours: 25, unit: 'a day' });
    await save(page);
    eq(await txt(err), 'Enter 0.25 to 24 hours a day, in steps of 0.25.');
    eq(await page.getByTestId('booking-hours').inputValue(), '25');
    await fillBooking(page, { hours: '10.1', unit: 'a week' });
    await save(page);
    eq(await txt(err), 'Enter 0.25 to 168 hours a week, in steps of 0.25.');
    await fillBooking(page, { hours: 10 });
    await page.getByTestId('booking-last-week').fill('2026-11-23');
    await save(page);
    eq(await txt(err), "The last week can't be before the first week.");
    const ppl = await people(page);
    const opts = await (await page.request.get(BASE + '/api/booking-options')).json();
    const phaseId = opts.projects.find(p => p.name === 'Studio website').phases[0].id;
    const r = await api(page, 'POST', '/api/bookings', { person_id: ppl.find(p => p.name === 'Tom Bennett').id, phase_id: phaseId, first_week: '2026-11-18', last_week: '2026-11-23', unit: 'per_week', hours: 10 });
    refused(r, 'Weeks start on a Monday.');
    return `25 h a day, 10.1 h a week and last week 23 Nov before 30 Nov refused inline with the exact messages (typed values kept); POST first_week 2026-11-18 → ${r.status} "Weeks start on a Monday."`;
  },
  async function c8(page) {
    await page.goto(BASE + '/?person=' + (await people(page)).find(p => p.name === 'Ben Cho').id + '&week=2026-11-16');
    await page.getByTestId('week-detail-edit-brightline-website-build').click();
    await page.getByTestId('booking-hours').waitFor();
    eq(await page.getByTestId('booking-hours').inputValue(), '24');
    await page.getByTestId('booking-hours').fill('16');
    await save(page);
    await page.goto(BASE + '/');
    eq(await cell(page, 'Ben Cho', '2026-11-16'), '24/32');
    eq(await cell(page, 'Ben Cho', '2026-11-23'), '24/24');
    await page.goto(BASE + '/?person=' + (await people(page)).find(p => p.name === 'Jo Park').id + '&week=2026-11-16');
    await page.getByTestId('week-detail-edit-brightline-website-design').click();
    await page.getByTestId('booking-delete').click();
    await page.getByTestId('booking-delete-confirm').click();
    await page.waitForTimeout(600);
    await page.goto(BASE + '/');
    eq(await cell(page, 'Jo Park', '2026-11-16'), '0/24');
    eq(await cell(page, 'Jo Park', '2026-11-23'), '0/24');
    return 'Ben Build 24 → 16 h a week: Ben 16 Nov "24/32", 23 Nov "24/24" (no status). Jo Design booking deleted: Jo 16 Nov and 23 Nov "0/24".';
  },
  async function c9(page) {
    await signInAs(page, 'Maya Chen');
    await page.goto(BASE + '/time-off');
    const err = page.getByTestId('time-off-form-error');
    const add = async (d) => {
      await page.getByTestId('time-off-start').fill(d);
      await page.getByTestId('time-off-end').fill(d);
      await page.getByTestId('time-off-kind-full').check();
      await page.getByTestId('time-off-save').click();
      await page.waitForTimeout(600);
    };
    await add('2026-12-04');
    await page.goto(BASE + '/');
    eq(await cell(page, 'Maya Chen', '2026-11-30'), '44/32 Tentative over');
    await page.goto(BASE + '/time-off');
    await add('2026-11-16');
    eq(await txt(err), "Time off can't start in the past. Ask a planner to record it.");
    await page.goto(BASE + '/time-off');
    await add('2026-11-24');
    eq(await txt(err), 'Overlaps your time off, Mon 23 – Wed 25 Nov.');
    const list = await (await page.request.get(BASE + '/api/time-off')).json();
    const all = JSON.stringify(list);
    const rows = list.time_off || list.upcoming && [...list.upcoming, ...(list.past || [])] || list;
    const lee = rows.find(t => (t.person_name || (t.person && t.person.name)) === 'Lee Park');
    const r = await api(page, 'DELETE', '/api/time-off/' + lee.id);
    refused(r, 'You can only remove your own time off.');
    await signInAs(page, 'Ana Lima');
    await page.goto(BASE + '/time-off');
    await page.getByTestId('time-off-delete-lee-park-2026-11-20').click();
    await page.getByTestId('time-off-delete-confirm').click();
    await page.waitForTimeout(600);
    await page.goto(BASE + '/');
    eq(await cell(page, 'Lee Park', '2026-11-16'), '40/40');
    return `Maya: Fri 4 Dec saved → 30 Nov "44/32 Tentative over"; Mon 16 Nov → "Time off can't start in the past. Ask a planner to record it."; Tue 24 Nov → "Overlaps your time off, Mon 23 – Wed 25 Nov."; DELETE Lee's → ${r.status} "${r.json.error}". Ana removed Lee's Fri 20 Nov → Lee 16 Nov "40/40".`;
  },
];
