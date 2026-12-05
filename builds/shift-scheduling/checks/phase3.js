const L = require('./lib');
function reqCard(p, ...texts) { let c = p.locator('main li.reqcard'); for (const t of texts) c = c.filter({ hasText: t }); return c; }
async function emails(p, subject) { const ob = await L.outbox(p); return ob.filter(r => r.includes(subject)).map(r => (r.match(/(\w+)@harborcafe/) || [])[1]).sort(); }
async function myCard(p, hasText) { return p.locator('main form').filter({ hasText }).first(); }
module.exports = [
 async function leeSwap(p) {
  await L.signInAs(p, 'Lee'); await p.goto(L.BASE + '/');
  const t = await L.mainText(p);
  const offer = t.split('\n').slice(t.split('\n').findIndex(l => l.includes('Jo Park asked you')), t.split('\n').findIndex(l => l.includes('Jo Park asked you')) + 2).join(' ');
  L.assert(/Jo Park asked you to take/.test(offer) && /Sat Oct 17/.test(offer), 'offer ' + offer);
  await p.getByRole('button', { name: 'Accept swap' }).click(); await p.waitForLoadState('load');
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/requests');
  const card = reqCard(p, 'Swap', 'Jo Park', 'Lee Grant', 'Sat Oct 17'); L.assert(await card.count() === 1, 'swap card ' + await card.count());
  const ct = (await card.innerText()).replace(/\s+/g, ' ').trim();
  await card.getByRole('button', { name: 'Approve' }).click(); await p.waitForLoadState('load');
  await p.goto(L.BASE + '/schedule?week=2026-10-12');
  const lee = (await (await L.gridRow(p, 'Lee Grant')).locator('th, td').nth(6).innerText()).replace(/\s+/g, ' ').trim();
  const jo = (await (await L.gridRow(p, 'Jo Park')).locator('th, td').nth(6).innerText()).replace(/\s+/g, ' ').trim();
  L.assert(lee.includes('08:00') && !jo.includes('08:00'), `Lee Sat "${lee}" Jo Sat "${jo}"`);
  const to = await emails(p, 'Approved: your swap for Sat Oct 17');
  L.assert(JSON.stringify(to) === '["jo","lee"]', 'emailed ' + to);
  return `Signed in as Lee Grant, My shifts shows "${offer}"; after Accept swap, Rosa's Requests shows "${ct}". Rosa pressed Approve: in the week of Oct 12 Lee's Saturday cell reads "${lee}" and Jo's is empty; the outbox has "Approved: your swap for Sat Oct 17" to ${to.join(' and ')}.`;
 },
 async function benClaim(p) {
  await L.signInAs(p, 'Ben'); await p.goto(L.BASE + '/');
  const f = p.locator('main form[action="/my/claims"]').filter({ has: p.locator('input[value="shf_next_weekend_6"]') });
  const offered = (await p.locator('main').innerText()).match(/Sat Oct 24[^\n]*08:00 to 16:00[^\n]*/);
  await f.getByRole('button', { name: 'Claim this shift' }).click(); await p.waitForLoadState('load');
  const t = await L.mainText(p); L.has(t, 'Ben would have 40 hours this week (35 maximum).');
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/requests'); L.assert(await reqCard(p, 'Ben Cho', 'Sat Oct 24').count() === 0, 'Ben claim pending');
  return `Signed in as Ben, the open shift "${offered && offered[0]}" is offered; Claim this shift is refused with "${(t.match(/[^\n]*Ben would have 40 hours this week \(35 maximum\)\.[^\n]*/) || [''])[0].trim()}", and nothing reaches Rosa's Requests.`;
 },
 async function miaNotOffered(p) {
  await L.signInAs(p, 'Mia'); await p.goto(L.BASE + '/');
  const t = await L.mainText(p); L.hasNot(t, 'Sat Oct 24 · Barista'); L.hasNot(t, 'Barista');
  const claimForms = await p.locator('main form[action="/my/claims"]').count();
  const r = await L.direct(p, 'POST', '/my/claims', 'shift_id=shf_next_weekend_6');
  L.assert(r.status === 403 || r.status === 404, 'direct claim ' + r.status);
  const msg = (r.text.replace(/<[^>]+>/g, '\n').split('\n').find(l => /can only claim|not eligible|positions you hold/i.test(l)) || '').trim();
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/requests'); L.assert(await reqCard(p, 'Mia Torres').count() === 0, 'Mia claim pending');
  return `Signed in as Mia Torres (Kitchen only), My shifts has ${claimForms} claim buttons and the word "Barista" appears nowhere ("${(t.match(/Open shifts you can claim\n+[^\n]*/) || [''])[0].replace(/\n+/g, ': ')}"). A direct POST /my/claims for the open Barista shift returns ${r.status} "${msg}", and no claim reaches Rosa's Requests.`;
 },
 async function twoClaims(p) {
  await L.signInAs(p, 'Lee'); await p.goto(L.BASE + '/');
  await p.locator('main form[action="/my/claims"]').filter({ has: p.locator('input[value="shf_next_weekend_6"]') }).getByRole('button', { name: 'Claim this shift' }).click(); await p.waitForLoadState('load');
  await L.signInAs(p, 'Ana'); await p.goto(L.BASE + '/');
  await p.locator('main form[action="/my/claims"]').filter({ has: p.locator('input[value="shf_next_weekend_6"]') }).getByRole('button', { name: 'Claim this shift' }).click(); await p.waitForLoadState('load');
  await p.goto(L.BASE + '/'); const at = await L.mainText(p); L.has(at, '2nd in line');
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/requests');
  const lc = reqCard(p, 'Claim', 'Lee Grant', 'Sat Oct 24'); const ac = reqCard(p, 'Claim', 'Ana Lima', 'Sat Oct 24');
  L.assert(await lc.count() === 1 && await ac.count() === 1, 'claim cards');
  const lt = (await lc.innerText()).replace(/\s+/g, ' ').trim(); const att = (await ac.innerText()).replace(/\s+/g, ' ').trim();
  L.assert(/1st in line/.test(lt) && /2nd in line/.test(att), `${lt} / ${att}`);
  await lc.getByRole('button', { name: 'Approve' }).click(); await p.waitForLoadState('load');
  await p.goto(L.BASE + '/schedule?week=2026-10-19');
  const lee = (await (await L.gridRow(p, 'Lee Grant')).locator('th, td').nth(6).innerText()).replace(/\s+/g, ' ').trim();
  L.assert(lee.includes('08:00'), 'Lee Sat ' + lee);
  await p.goto(L.BASE + '/requests'); const rq = await L.mainText(p);
  const dec = await emails(p, 'Declined: your claim for Sat Oct 24'); L.assert(JSON.stringify(dec) === '["ana"]', 'declined emails ' + dec);
  await L.signInAs(p, 'Ana'); await p.goto(L.BASE + '/'); const a2 = await L.mainText(p); L.hasNot(a2, '2nd in line');
  return `Lee claimed the open Saturday Oct 24 shift, then Ana claimed it; Ana's My shifts shows "2nd in line". Rosa's Requests: "${lt}" and "${att}". Approving Lee's claim puts it in Lee's Saturday cell ("${lee}"); Ana's claim is declined and the outbox has "Declined: your claim for Sat Oct 24" to ${dec.join(', ')}.`;
 },
 async function anaDrop(p) {
  await L.signInAs(p, 'Ana'); await p.goto(L.BASE + '/');
  const f = p.locator('main form[action="/my/drops"]').filter({ has: p.locator('input[value="shf_next_closing_3"]') });
  await f.locator('xpath=ancestor::details[1]/summary').click();
  await f.locator('[name=reason]').fill('Family visit that evening');
  await f.getByRole('button').last().click(); await p.waitForLoadState('load');
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/requests');
  const card = reqCard(p, 'Drop', 'Ana Lima', 'Wed Oct 21'); L.assert(await card.count() === 1, 'drop card');
  const ct = (await card.innerText()).replace(/\s+/g, ' ').trim(); L.has(ct, 'Family visit that evening');
  await card.getByRole('button', { name: 'Approve' }).click(); await p.waitForLoadState('load');
  await p.goto(L.BASE + '/schedule?week=2026-10-19');
  const open = (await (await L.gridRow(p, 'Open shifts')).locator('th, td').nth(3).innerText()).replace(/\s+/g, ' ').trim();
  L.assert(open.includes('14:00'), 'open Wed ' + open);
  const ann = await emails(p, 'Open shift: Barista, Wed Oct 21, 14:00 to 22:00');
  L.assert(JSON.stringify(ann) === '["ben","jo","lee","sam"]', 'announced to ' + ann);
  return `Ana asked to drop her Wednesday Oct 21 closing shift with the reason "Family visit that evening"; Rosa's Requests card read "${ct}". After Approve, the Open shifts row's Wednesday reads "${open}" and "Open shift: Barista, Wed Oct 21, 14:00 to 22:00" went to the other baristas: ${ann.join(', ')}.`;
 },
 async function copyDraft(p) {
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/schedule?week=2026-10-26');
  await p.locator('main form[action="/weeks"]').filter({ hasText: /Copy last week/ }).getByRole('button').first().click(); await p.waitForLoadState('load');
  await p.goto(L.BASE + '/schedule?week=2026-10-26'); const t = await L.mainText(p);
  L.has(t, 'Draft'); const ids = await p.locator('main a[href^="/shifts/shf"]').evaluateAll(as => as.map(a => a.getAttribute('href').split('/').pop()));
  const total = (t.match(/Week total[^\n]*/) || [''])[0];
  L.assert(ids.length >= 20, 'copied shifts ' + ids.length);
  await L.signInAs(p, 'Ben');
  await p.goto(L.BASE + '/'); const my = await L.mainText(p); L.hasNot(my, 'Oct 26'); L.hasNot(my, 'Oct 27');
    const a = await L.direct(p, 'GET', '/schedule?week=2026-10-26'); const b = await L.direct(p, 'GET', '/api/schedule?week=2026-10-26'); const c = await L.direct(p, 'GET', '/shifts/' + ids[0]);
  const d = await L.direct(p, 'POST', '/my/drops', 'shift_id=' + ids[0] + '&reason=test'); const e = await L.direct(p, 'POST', '/my/claims', 'shift_id=' + ids[0]);
  for (const r of [a, b, c, d, e]) L.assert(r.status === 403 || r.status === 404, 'status ' + r.status);
  L.assert(!/06:00/.test(a.text.replace(/<[^>]+>/g, ' ').replace(/DEVELOPMENT[\s\S]*?Reset to seed data/, '')) || a.status === 404, 'draft shifts in body');
  return `Rosa copied the week of Oct 19 into a draft for Oct 26 ("${total}", ${ids.length} shifts). Signed in as Ben, My shifts shows nothing from that week, and direct requests are refused: GET /schedule?week=2026-10-26 ${a.status}, GET /api/schedule?week=2026-10-26 ${b.status}, GET /shifts/${ids[0]} ${c.status}, POST /my/drops ${d.status}, POST /my/claims ${e.status}.`;
 },
];
