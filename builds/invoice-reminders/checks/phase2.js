const L = require('./lib');
module.exports = [
 async function preview(p) {
  await L.signInAs(p, 'Maya'); await p.goto(L.BASE + '/run');
  const t = await L.mainText(p);
  L.has(t, '2 emails to send');
  const acme = t.slice(t.indexOf('Acme Corp'), t.indexOf('Bluebird Ltd'));
  L.has(acme, 'INV-1032'); L.has(acme, 'INV-1041'); L.has(acme, 'Total $7,300.00'); L.has(acme, 'To\nap@acme.example');
  const blue = t.slice(t.indexOf('Bluebird Ltd'), t.indexOf('Skipped'));
  L.has(blue, 'Final notice'); L.has(blue, 'nina@northwind.example (account owner Nina Shah)'); L.has(blue, 'INV-1029');
  const k = await L.rowText(p, 'Kestrel Schools'); const h = await L.rowText(p, 'Harbor Clinic');
  L.assert(/Promised to pay by Oct 20/.test(k), k); L.assert(/Customer paused/.test(h), h);
  return `Signed in as Maya, Today's run (Thu Oct 15) previews 2 emails: Acme Corp to ap@acme.example, template "7 days overdue", INV-1032 (7 days overdue) and INV-1041 (Heads-up), Total $7,300.00; Bluebird Ltd Final notice to payables@bluebird.example, Cc "nina@northwind.example (account owner Nina Shah)", INV-1029 $12,000.00. Skipped: "${k}"; "${h}".`;
 },
 async function heldOnce(p) {
  const before = await L.outboxRows(p); const nb = before.length;
  await p.goto(L.BASE + '/run');
  const f1 = await L.runJob(p);
  const after = await L.outboxRows(p);
  L.assert(after.length === nb + 2, `outbox ${nb} -> ${after.length}`);
  const fresh = after.slice(0, 2);
  L.assert(fresh.some(r => r.includes('ap@acme.example') && r.endsWith('held')), fresh.join(' | '));
  L.assert(fresh.some(r => r.includes('payables@bluebird.example') && r.includes('nina@northwind.example') && r.endsWith('held')), fresh.join(' | '));
  const f2 = await L.runJob(p);
  const again = await L.outboxRows(p);
  L.assert(again.length === after.length, 'second run added ' + (again.length - after.length));
  // direct cron endpoint with a wrong secret
  const bad = await fetch(L.BASE + '/jobs/reminders', { method: 'POST', headers: { 'x-cron-secret': 'wrong' } });
  const good = await fetch(L.BASE + '/jobs/reminders', { method: 'POST', headers: { 'x-cron-secret': 'dev-cron-secret' } });
  const gj = await good.json();
  const third = await L.outboxRows(p);
  L.assert(bad.status === 401 && third.length === after.length, `bad ${bad.status}, outbox ${third.length}`);
  return `With sending off, "Run job now" reported "${f1}". Outbox went from ${nb} to ${after.length} rows; the new ones: "${fresh[0]}" and "${fresh[1]}". Running the job again reported "${f2}" and the outbox stayed at ${again.length}. POST /jobs/reminders with a wrong secret returned ${bad.status}; with the secret it returned daily_run "${gj.daily_run}" and the outbox still had ${third.length} rows.`;
 },
 async function badMergeField(p) {
  await p.goto(L.BASE + '/schedule');
  await p.locator('main table').nth(1).locator('tbody tr').filter({ hasText: '7 days overdue' }).first().getByRole('link', { name: 'Edit' }).click();
  await p.waitForLoadState('load');
  const body = p.locator('main textarea').first();
  const orig = await body.inputValue();
  await body.fill(orig + '\nAmount: {amount_due}');
  await p.getByRole('button', { name: /Save/ }).first().click(); await p.waitForLoadState('load');
  const t = await L.mainText(p);
  L.has(t, "{amount_due} isn't a merge field.");
  await p.goto(L.BASE + '/schedule'); await p.locator('main table').nth(1).locator('tbody tr').filter({ hasText: '7 days overdue' }).first().getByRole('link', { name: 'Edit' }).click();
  const now = await p.locator('main textarea').first().inputValue();
  L.assert(!now.includes('{amount_due}'), 'template was saved');
  return `Signed in as Maya, editing the "7 days overdue" template and adding "Amount: {amount_due}" to the body, then saving, showed "{amount_due} isn't a merge field."; reopening the template shows the body without {amount_due} (nothing saved).`;
 },
 async function weekend(p) {
  await p.goto(L.BASE + '/'); await L.setClock(p, '2026-10-17', '10:00');
  const n0 = (await L.outboxRows(p)).length; await p.goto(L.BASE + '/run');
  const f = await L.runJob(p); const n1 = (await L.outboxRows(p)).length;
  L.assert(n1 === n0, 'saturday added ' + (n1 - n0));
  await p.goto(L.BASE + '/'); await L.setClock(p, '2026-10-19', '10:00');
  await p.goto(L.BASE + '/run'); const f2 = await L.runJob(p);
  const rows = await L.outboxRows(p);
  L.assert(rows.length === n0 + 1, 'monday added ' + (rows.length - n0));
  L.assert(rows[0].includes('ap@acme.example') && rows[0].includes('Oct 19'), rows[0]);
  const em = await L.openOutboxEmail(p, 'Oct 19, 2026');
  L.has(em, 'INV-1041 (Due today'); L.hasNot(em, 'INV-1032 (');
  const reminders = em.slice(em.indexOf('Reminders'), em.indexOf('Hello')).replace(/\s+/g, ' ');
  return `Clock set to Sat Oct 17 10:00: "Run job now" reported "${f}" and the outbox stayed at ${n0} rows. Clock set to Mon Oct 19 10:00: the job reported "${f2}" and wrote one email: "${rows[0]}"; its ${reminders.trim()} (INV-1032 not included, its 7 days overdue step was already sent).`;
 },
 async function theoSwitch(p) {
  await L.signInAs(p, 'Theo');
  const nav = (await p.locator('header nav a').allInnerTexts()).join(', '); L.hasNot(nav, 'Settings');
  await p.goto(L.BASE + '/settings'); const vis = (await L.mainText(p)).replace(/\s+/g, ' ').trim();
  const r1 = await L.direct(p, 'POST', '/settings/sending', 'enabled=1&confirm=yes');
  const r2 = await L.direct(p, 'POST', '/settings', 'sending_enabled=1');
  await L.signInAs(p, 'Maya'); await p.goto(L.BASE + '/settings'); const s = await L.mainText(p);
  L.assert(r1.status === 403, 'r1 ' + r1.status); L.assert(r2.status === 403, 'r2 ' + r2.status);
  L.has(s, 'Sending to customers\n\nOff');
  return `Signed in as Theo, Settings shows "${vis.slice(0, 90)}" and the menu is "${nav}" (no Settings). Direct POST /settings/sending enabled=1&confirm=yes returned ${r1.status}; POST /settings sending_enabled=1 returned ${r2.status}. Signed in as Maya afterwards, Settings still says "Sending to customers: Off".`;
 },
];
