const L = require('./lib');
const W = '2026-10-19';
const BARISTAS = ['ana', 'ben', 'jo', 'lee', 'sam'];
const ALL8 = ['rosa', 'ana', 'ben', 'jo', 'lee', 'sam', 'kai', 'mia'];
async function stillAssigned(p, row, day, txt) { await p.goto(L.BASE + '/schedule?week=' + W); const r = await L.gridRow(p, row); const c = (await r.locator('th, td').nth(L_DAY(day)).innerText()).replace(/\s+/g, ' ').trim(); L.assert(c.includes(txt), `${row} ${day} cell: ${c}`); return c; }
function L_DAY(d) { return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(d) + 1; }
module.exports = [
 async function joTuesday(p) {
  await L.signInAs(p, 'Rosa');
  const lbl = await L.openShift(p, W, 'Ben Cho', 'Tue', '06:00');
  await L.choosePerson(p, 'Jo Park'); const t = await L.saveShift(p);
  L.has(t, 'Jo is unavailable on Tuesdays (classes).');
  const t2 = await L.saveShift(p); // try to save without a note
  L.has(t2, 'Jo is unavailable on Tuesdays (classes).'); L.has(t2, 'Not saved yet');
  const msg = (t2.match(/[^\n]*(override note|note is required|5 to 200)[^\n]*/i) || [''])[0];
  await p.locator('main').getByRole('link', { name: 'Cancel' }).click(); await p.waitForLoadState('load');
  const cell = await stillAssigned(p, 'Ben Cho', 'Tue', '06:00');
  const jo = await L.gridRow(p, 'Jo Park'); const jt = (await jo.locator('th, td').nth(2).innerText()).trim();
  L.assert(!jt.includes('06:00'), 'Jo got Tuesday: ' + jt);
  return `Signed in as Rosa, reassigning Tuesday Oct 20's opening shift (${lbl}) from Ben Cho to Jo Park shows "Jo is unavailable on Tuesdays (classes)."; pressing "Save with override note" with the note empty does not save (page still warns; "${msg}"). After Cancel the grid still shows Ben's Tuesday cell "${cell}" and nothing in Jo's.`;
 },
 async function anaFriday(p) {
  const lbl = await L.openShift(p, W, 'Jo Park', 'Fri', '06:00');
  await L.choosePerson(p, 'Ana Lima'); const t = await L.saveShift(p);
  L.has(t, "Only 8 hours of rest after Thursday's shift (10 hours minimum).");
  await p.locator('main').getByRole('link', { name: 'Cancel' }).click(); await p.waitForLoadState('load');
  const cell = await stillAssigned(p, 'Jo Park', 'Fri', '06:00');
  return `Reassigning Friday Oct 23's opening shift (${lbl}) from Jo Park to Ana Lima (who closes Thursday at 22:00) warns "Only 8 hours of rest after Thursday's shift (10 hours minimum)."; cancelled, Jo's Friday cell still reads "${cell}".`;
 },
 async function benSaturday(p) {
  const lbl = await L.openShift(p, W, 'Open shifts', 'Sat', '08:00');
  await L.choosePerson(p, 'Ben Cho'); const t = await L.saveShift(p);
  L.has(t, 'Ben would have 40 hours this week (35 maximum).');
  await p.locator('main textarea[name=override_note]').fill('Covering this week');
  const t2 = await L.saveShift(p);
  await p.goto(L.BASE + '/schedule?week=' + W); const ben = await L.gridRow(p, 'Ben Cho'); const sat = (await ben.locator('th, td').nth(6).innerText()).replace(/\s+/g, ' ').trim();
  L.assert(sat.includes('08:00'), 'Ben Sat ' + sat);
  await p.goto(L.BASE + '/events'); const ev = await L.mainText(p);
  L.has(ev, 'Covering this week');
  const evLine = ev.split('\n').find(l => l.includes('Covering this week'));
  // make it open again
  await L.openShift(p, W, 'Ben Cho', 'Sat', '08:00');
  await p.locator('main').getByRole('button', { name: /open shift/i }).first().click(); await p.waitForLoadState('load');
  let t3 = await L.mainText(p);
  if (/override note/i.test(t3) && await p.locator('main textarea[name=override_note]').count()) { /* no warning expected for an open shift */ }
  await p.goto(L.BASE + '/schedule?week=' + W); const open = await L.gridRow(p, 'Open shifts'); const osat = (await open.locator('th, td').nth(6).innerText()).replace(/\s+/g, ' ').trim();
  L.assert(osat.includes('08:00') && osat.includes('$144.00'), 'open Sat ' + osat);
  return `Assigning Ben Cho the open Saturday Oct 24 shift (${lbl}) warns "Ben would have 40 hours this week (35 maximum)."; saved with the note "Covering this week" (Ben's Saturday cell then "${sat}"); the Event log shows "${evLine.trim()}". Then "Make this an open shift": the Open shifts row's Saturday reads "${osat}".`;
 },
 async function hardRefusals(p) {
  await L.openShift(p, W, 'Mia Torres', 'Sat', '07:00');
  await L.choosePerson(p, 'Kai Brooks'); const t = await L.saveShift(p);
  L.has(t, 'Kai has approved time off Oct 24 to 25.');
  L.assert(await p.locator('main textarea[name=override_note]').count() === 0 || /refused/i.test(t), 'override offered for hard conflict');
  const forced = await L.direct(p, 'POST', p.url().replace(L.BASE, ''), 'date=2026-10-24&position_id=' + encodeURIComponent(await p.locator('main select[name=position_id]').inputValue()) + '&start_time=07:00&end_time=15:00&person_id=per_kai&override_note=' + encodeURIComponent('Forcing this one'));
  await L.openShift(p, W, 'Kai Brooks', 'Wed', '07:00');
  await L.choosePerson(p, 'Lee Grant'); const t2 = await L.saveShift(p);
  L.has(t2, "Lee isn't set up for Kitchen.");
  await p.goto(L.BASE + '/schedule?week=' + W);
  const mia = (await (await L.gridRow(p, 'Mia Torres')).locator('th, td').nth(6).innerText()).replace(/\s+/g, ' ');
  const kai = (await (await L.gridRow(p, 'Kai Brooks')).locator('th, td').nth(3).innerText()).replace(/\s+/g, ' ');
  L.assert(mia.includes('07:00') && kai.includes('07:00'), `unchanged? Mia Sat ${mia} / Kai Wed ${kai}`);
  return `Assigning Kai Brooks to Saturday Oct 24's kitchen shift is refused: "Kai has approved time off Oct 24 to 25." (no override offered; a direct POST with an override note also leaves it with Mia, HTTP ${forced.status}). Assigning Lee Grant to Wednesday Oct 21's kitchen shift is refused: "Lee isn't set up for Kitchen." Both shifts stay with Mia and Kai.`;
 },
 async function footer(p) {
  await p.goto(L.BASE + '/schedule?week=' + W);
  const labor = await L.rowText(p, 'Labor', 'main table tfoot,'); const hours = await L.rowText(p, 'Hours', 'main table tfoot,');
  const t = await L.mainText(p);
  L.assert(labor && labor.split(' ')[1] === '$632.00', 'labor row ' + labor);
  L.has(t, '192 hours'); L.has(t, '$3,792.00');
  const open = await L.gridRow(p, 'Open shifts'); const osat = (await open.locator('th, td').nth(6).innerText()).replace(/\s+/g, ' ').trim();
  L.assert(osat.includes('$144.00'), osat);
  const total = (t.match(/Week total[^\n]*/) || [''])[0];
  return `Footer rows: "${hours}" and "${labor}" (Monday $632.00); "${total}"; the open Saturday block reads "${osat}".`;
 },
 async function publish(p) {
  await L.signInAs(p, 'Ben'); const before = await L.direct(p, 'GET', '/schedule?week=' + W);
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/schedule?week=' + W);
  await p.locator('main form[action$="/publish"] button').click(); await p.waitForLoadState('load');
  const t = await L.mainText(p); L.hasNot(t, 'Draft: staff cannot');
  const ob = await L.outbox(p);
  const sched = ob.filter(r => r.includes('Your shifts for the week of Oct 19'));
  const per = ALL8.map(n => [n, sched.filter(r => r.includes(n + '@harborcafe.example')).length]);
  L.assert(sched.length === 8 && per.every(([, c]) => c === 1), 'schedule emails ' + JSON.stringify(per));
  const ann = ob.filter(r => r.includes('Open shift: Barista, Sat Oct 24, 08:00 to 16:00'));
  const annTo = ann.map(r => (r.match(/(\w+)@harborcafe/) || [])[1]).sort();
  L.assert(JSON.stringify(annTo) === JSON.stringify([...BARISTAS].sort()), 'announced to ' + annTo);
  await L.signInAs(p, 'Ben'); await p.goto(L.BASE + '/schedule?week=' + W); const bt = await L.mainText(p);
  L.has(bt, 'Oct 19'); L.has(bt, '06:00'); L.assert(!/\$\d/.test(bt), 'Ben sees money');
  return `Before publishing, Ben's request for the week of Oct 19 returned ${before.status}. Rosa pressed Publish: the outbox has 8 "Your shifts for the week of Oct 19" emails, one each to ${per.map(x => x[0]).join(', ')}, and 5 "Open shift: Barista, Sat Oct 24, 08:00 to 16:00" emails to ${annTo.join(', ')}. Signed in as Ben, the week of Oct 19 now shows (names and times, no costs).`;
 },
 async function leeChange(p) {
  await L.signInAs(p, 'Rosa');
  await L.openShift(p, W, 'Lee Grant', 'Mon', '14:00');
  await p.locator('main select[name=start_time]').selectOption({ label: '15:00' });
  const t = await L.saveShift(p);
  await p.goto(L.BASE + '/outbox');
  const rows = p.locator('main table tbody tr').filter({ hasText: 'lee@harborcafe.example' }).filter({ hasText: 'changed' });
  L.assert(await rows.count() === 1, 'lee change emails ' + await rows.count());
  const subj = (await rows.first().innerText()).replace(/\s+/g, ' ').trim();
  await rows.first().locator('summary').first().click();
  const body = (await rows.first().innerText());
  L.assert(/14:00/.test(body) && /15:00/.test(body) && /Before/i.test(body) && /After/i.test(body), 'body ' + body.slice(0, 800));
  const lines = body.split('\n').filter(l => /Before|After/.test(l)).map(s => s.trim()).join(' / ');
  return `Changing Lee Grant's published Monday Oct 19 closing shift to start at 15:00 put one email to Lee in the outbox ("${subj}") whose body reads: ${lines}.`;
 },
];
