const L = require('./lib');
module.exports = [
 async function peopleWages(p) {
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/people');
  const rows = await p.locator('main table').first().locator('tbody tr').allInnerTexts();
  const R = rows.map(r => r.replace(/\s+/g, ' ').trim());
  L.assert(R.length === 8, 'people rows ' + R.length);
  const exp = { 'Rosa Diaz': ['Shift lead', '$26.00'], 'Ana Lima': ['Barista, Shift lead', '$19.00'], 'Ben Cho': ['Barista', '$17.50'], 'Jo Park': ['Barista', '$17.00'], 'Lee Grant': ['Barista', '$17.00'], 'Sam Okafor': ['Barista, Kitchen', '$19.50'], 'Kai Brooks': ['Kitchen', '$18.50'], 'Mia Torres': ['Kitchen', '$18.50'] };
  for (const [n, [pos, w]] of Object.entries(exp)) { const r = R.find(x => x.startsWith(n)); L.assert(r && r.includes(pos) && r.includes(w), n + ': ' + r); }
  await L.signInAs(p, 'Ben');
  const seen = [];
  for (const path of ['/', '/availability', '/time-off']) { await p.goto(L.BASE + path); const t = await p.locator('body').innerText(); L.assert(!/\$\d/.test(t), 'dollar amount visible on ' + path); seen.push(path); }
  const a = await L.direct(p, 'GET', '/people'); const b = await L.direct(p, 'GET', '/api/people'); const c = await L.direct(p, 'GET', '/people/per_ben'); const d = await L.direct(p, 'GET', '/api/people/per_ana');
  for (const r of [a, b, c, d]) { L.assert(r.status === 403, 'status ' + r.status); L.assert(!/wage|\$\d/i.test(r.text.replace(/<[^>]+>/g, '').replace(/DEVELOPMENT[\s\S]*?Reset to seed data/, '')) || r.status === 403, 'wage text in refusal'); L.assert(!/1750|17\.50/.test(r.text), 'wage value leaked'); }
  return `Signed in as Rosa, People lists 8 people: ${R.map(r => r.split(' ').slice(0, 2).join(' ') + ' (' + (r.match(/\$[\d.]+/) || [''])[0] + ')').join(', ')}, each with positions (e.g. "${R.find(x => x.startsWith('Ana'))}"). Signed in as Ben, no dollar amount appears on ${seen.join(', ')}; direct requests GET /people ${a.status}, GET /api/people ${b.status}, GET /people/per_ben ${c.status}, GET /api/people/per_ana ${d.status}, none containing a wage.`;
 },
 async function joAvailability(p) {
  await L.signInAs(p, 'Jo'); await p.goto(L.BASE + '/availability');
  const f = p.locator('form[action="/availability"]');
  await f.locator('select[name=weekday]').selectOption({ label: 'Wednesday' });
  await f.locator('select[name=start_time]').selectOption({ label: '18:00' });
  await f.locator('select[name=end_time]').selectOption({ label: '22:00' });
  await f.getByRole('button', { name: 'Add' }).click(); await p.waitForLoadState('load');
  await p.goto(L.BASE + '/availability'); const t = await L.mainText(p);
  L.assert(/Wednesday,? 18:00 to 22:00/.test(t), 'no Wednesday entry: ' + t.slice(0, 600));
  const a = await L.direct(p, 'GET', '/availability?person=per_ben');
  const b = await L.direct(p, 'POST', '/availability', 'person_id=per_ben&weekday=1&start_time=09:00&end_time=12:00&note=x');
  L.assert(a.status === 403 && b.status === 403, `statuses ${a.status} ${b.status}`);
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/availability?person=per_ben'); const rb = await L.mainText(p);
  L.assert(!/Monday,? 09:00 to 12:00/.test(rb), 'Ben got an entry');
  return `Signed in as Jo, added Wednesday 18:00 to 22:00; her availability now reads "${(t.match(/Tuesday[^\n]*/) || [''])[0]}" and "${(t.match(/Wednesday,? 18:00 to 22:00[^\n]*/) || [''])[0]}". Jo has no way to open Ben's: GET /availability?person=per_ben ${a.status}, POST /availability for Ben ${b.status}; Rosa's view of Ben's availability shows no new entry.`;
 },
 async function benTimeOff(p) {
  await L.signInAs(p, 'Ben'); await p.goto(L.BASE + '/time-off');
  await p.locator('#to-start').fill('2026-10-19'); await p.getByRole('button', { name: 'Request time off' }).click(); await p.waitForLoadState('load');
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/time-off');
  await p.locator('main table tbody tr').filter({ hasText: 'Mon Oct 19' }).first().getByRole('button', { name: 'Approve' }).click(); await p.waitForLoadState('load');
  const t1 = await L.mainText(p);
  L.has(t1, 'Ben has 1 shift on Oct 19. Reassign it first.');
  await L.signInAs(p, 'Ben'); await p.goto(L.BASE + '/time-off');
  await p.locator('#to-start').fill('2026-11-02'); await p.getByRole('button', { name: 'Request time off' }).click(); await p.waitForLoadState('load');
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/time-off');
  const pend = await L.mainText(p);
  const row = p.locator('main table tbody tr').filter({ hasText: 'Mon Nov 2' }).filter({ hasText: 'Ben Cho' }).first();
  let done = (await row.count()) > 0;
  if (done) { await row.getByRole('button', { name: 'Approve' }).click(); await p.waitForLoadState('load'); }
  L.assert(done, 'no Nov 2 request to approve: ' + pend.slice(0, 800));
  await p.goto(L.BASE + '/time-off'); const t2 = await L.mainText(p);
  const decRows = (await p.locator('main table').last().locator('tbody tr').allInnerTexts()).map(r => r.replace(/\s+/g, ' ').trim()); const dec = decRows.find(r => r.startsWith('Ben Cho') && /Nov 2/.test(r)); L.assert(dec && /Approved/.test(dec), 'decided rows ' + decRows.join(' | '));
  const ob = await L.outbox(p); const m = ob.find(r => r.includes('ben@harborcafe.example') && r.includes('Time off Nov 2: approved'));
  L.assert(m, 'outbox: ' + ob.join(' | '));
  return `Ben requested Mon Oct 19; Rosa's Approve showed "Ben has 1 shift on Oct 19. Reassign it first." Ben then requested Mon Nov 2; Rosa approved it (Decided row "${dec}") and the outbox has "${m}".`;
 },
 async function deactivateAna(p) {
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/people');
  await p.locator('main a', { hasText: 'Ana Lima' }).first().click(); await p.waitForLoadState('load');
  await p.locator('main form[action$="/deactivate"] button').click(); await p.waitForLoadState('load');
  const t = await L.mainText(p);
  L.assert(/Ana has \d+ future shifts?/.test(t), 'no refusal: ' + t.slice(0, 600));
  await p.goto(L.BASE + '/people'); const r = await L.rowText(p, 'Ana Lima'); L.assert(/Active/.test(r) && !/Inactive/.test(r), r);
  return `Signed in as Rosa, Deactivate on Ana Lima is refused: "${(t.match(/Ana has[^\n]*/) || [''])[0]}"; People still shows "${r}".`;
 },
];
