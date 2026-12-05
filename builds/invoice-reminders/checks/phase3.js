const L = require('./lib');
async function pay(p, inv, amount, note) {
  await p.goto(L.BASE + '/invoices/' + inv);
  await p.locator('#pay-amount').fill(amount); if (note) await p.locator('#pay-note').fill(note);
  await p.getByRole('button', { name: 'Record payment' }).click(); await p.waitForLoadState('load');
  return L.mainText(p);
}
function section(t, from, to) { const i = t.indexOf(from); const j = to ? t.indexOf(to, i + from.length) : -1; return t.slice(i, j > i ? j : undefined); }
module.exports = [
 async function payAcme(p) {
  await L.signInAs(p, 'Theo');
  const t = await pay(p, 'inv_1032', '2500', 'Bank transfer');
  L.has(t, 'INV-1032 · Acme Corp'); L.has(t, 'Status\npaid'); L.has(t, '$0.00 of $2,500.00');
  await p.goto(L.BASE + '/run'); const r = await L.mainText(p);
  const acme = section(r, 'Acme Corp', 'Bluebird Ltd');
  L.has(acme, 'INV-1041'); L.hasNot(acme, 'INV-1032'); L.has(acme, 'Total $4,800.00');
  return `Signed in as Theo, recording a $2,500 payment on INV-1032 shows Balance "$0.00 of $2,500.00" and Status paid. Today's run preview then shows Acme Corp's email with INV-1041 only (Heads-up, Total $4,800.00); INV-1032 is not listed anywhere in the email.`;
 },
 async function payBluebird(p) {
  const t = await pay(p, 'inv_1029', '1000');
  L.has(t, '$11,000.00 of $12,000.00');
  await p.goto(L.BASE + '/run'); const r = await L.mainText(p);
  const blue = section(r, 'Bluebird Ltd', 'Skipped');
  L.has(blue, 'Final notice'); L.has(blue, 'Total $11,000.00');
  const body = blue.slice(blue.indexOf('Email text'));
  const t2 = await pay(p, 'inv_1029', '20000');
  const refusal = (t2.match(/[^\n]*(refused|more than|exceeds|larger)[^\n]*/i) || [''])[0];
  L.assert(refusal, 'no refusal shown: ' + t2.slice(0, 400));
  L.has(t2, '$11,000.00 of $12,000.00');
  const d = await L.direct(p, 'POST', '/invoices/inv_1029/payments', 'amount=20000&date=2026-10-15', { accept: 'application/json' });
  L.assert(d.status >= 400 && d.status < 500, 'direct ' + d.status);
  await p.goto(L.BASE + '/invoices/inv_1029'); L.has(await L.mainText(p), '$11,000.00 of $12,000.00');
  return `A $1,000 payment on INV-1029 shows Balance "$11,000.00 of $12,000.00"; the preview's Bluebird Ltd Final notice lists INV-1029 with Total $11,000.00. A $20,000 payment is refused on screen ("${refusal.trim()}") and the balance stays $11,000.00; the same payment sent directly returned ${d.status}.`;
 },
 async function promiseBroken(p) {
  await L.signInAs(p, 'Maya'); await L.setClock(p, '2026-10-21', '10:00');
  const n0 = (await L.outboxRows(p)).length;
  await p.goto(L.BASE + '/run'); const f = await L.runJob(p);
  const rows = await L.outboxRows(p); const fresh = rows.slice(0, rows.length - n0);
  const pb = fresh.find(r => r.includes("Kestrel Schools didn't pay INV-1035 by Oct 20"));
  L.assert(pb && pb.includes('theo@northwind.example'), 'no promise-broken email to Theo: ' + fresh.join(' | '));
  const k = fresh.find(r => r.includes('finance@kestrel.example')); L.assert(k, 'no Kestrel reminder: ' + fresh.join(' | '));
  const em = await L.openOutboxEmail(p, 'finance@kestrel.example');
  L.has(em, 'INV-1035 (14 days overdue');
  await p.goto(L.BASE + '/invoices/inv_1035'); const inv = await L.mainText(p);
  const notes = section(inv, 'Notes', 'Actions');
  const line = (notes.match(/[^\n]*[Pp]romise broken[^\n]*/) || [''])[0]; L.assert(line, 'no broken note: ' + notes);
  return `Signed in as Maya (the Outbox is admin-only), clock set to Wed Oct 21 10:00 with INV-1035 unpaid, "Run job now" reported "${f}". INV-1035's notes now include "${line.trim()}". New outbox rows include "${pb}" and "${k}", whose reminders line reads INV-1035 (14 days overdue).`;
 },
 async function disputeResolve(p) {
  await p.goto(L.BASE + '/invoices/inv_1041');
  await p.locator('#dispute-reason').fill('Acme says the October retainer was cancelled');
  await p.getByRole('button', { name: 'Mark disputed' }).click(); await p.waitForLoadState('load');
  L.has(await L.mainText(p), 'Status\ndisputed');
  await p.goto(L.BASE + '/run'); const r1 = await L.mainText(p);
  const s1 = await L.rowText(p, 'Acme Corp'); L.assert(s1 && /INV-1041/.test(s1) && /[Dd]isputed/.test(s1), 'skip row ' + s1);
  await p.goto(L.BASE + '/invoices/inv_1041');
  await p.locator('form[action$="/resolve-dispute"] textarea, form[action$="/resolve-dispute"] input[type=text]').first().fill('Retainer confirmed by Acme; dispute closed');
  await p.locator('form[action$="/resolve-dispute"] button').click(); await p.waitForLoadState('load');
  const inv = await L.mainText(p); L.has(inv, 'Status\nopen'); L.has(inv, 'Retainer confirmed by Acme');
  await p.goto(L.BASE + '/run'); const s2 = await L.rowText(p, 'Acme Corp');
  L.assert(!s2 || !/[Dd]isputed/.test(s2), 'still skipped as disputed: ' + s2);
  await L.setClock(p, '2026-10-26', '10:00');
  await p.goto(L.BASE + '/run'); const r3 = await L.mainText(p);
  const acme = section(r3, 'Acme Corp', 'Skipped');
  L.has(acme, 'INV-1041'); L.has(acme, '7 days overdue');
  return `Marking INV-1041 disputed ("Acme says the October retainer was cancelled") sets Status disputed, and the next run's preview lists it as skipped: "${s1}". Resolving it with the note "Retainer confirmed by Acme; dispute closed" sets Status open and the note is on the timeline; the preview no longer skips it as disputed (${s2 ? '"' + s2 + '"' : 'no Acme skip row'}). With the clock at Mon Oct 26, the preview includes INV-1041 in Acme Corp's email at its "7 days overdue" step.`;
 },
 async function needsCall(p) {
  await p.goto(L.BASE + '/calls'); const t = await L.mainText(p);
  const row = await L.rowText(p, 'INV-1025');
  L.assert(row && row.includes('Olsen & Co') && row.includes('Final notice sent Sep 30'), 'row ' + row);
  const n = await p.locator('main table tbody tr').count();
  return `Needs a call lists ${n} invoice(s); its row: "${row}".`;
 },
 async function writeOff(p) {
  await L.signInAs(p, 'Theo'); await p.goto(L.BASE + '/invoices/inv_1025');
  const forms = await p.locator('form[action$="/write-off"]').count();
  const d = await L.direct(p, 'POST', '/invoices/inv_1025/write-off', 'reason=' + encodeURIComponent('Theo tries'), { accept: 'application/json' });
  L.assert(forms === 0, 'Theo sees a write-off form'); L.assert(d.status === 403, 'direct ' + d.status);
  await p.reload(); L.has(await L.mainText(p), '$900.00 of $900.00');
  await L.signInAs(p, 'Maya'); await p.goto(L.BASE + '/invoices/inv_1025');
  // a write-off without a reason is refused by the server
  const nr = await L.direct(p, 'POST', '/invoices/inv_1025/write-off', 'reason=', { accept: 'application/json' });
  L.assert(nr.status >= 400 && nr.status < 500, 'no-reason ' + nr.status);
  await p.locator('#wo-reason').fill('Olsen & Co closed; uncollectable');
  await p.locator('form[action$="/write-off"] button').click(); await p.waitForLoadState('load');
  const t = await L.mainText(p); L.has(t, '$0.00 of $900.00'); L.has(t, 'Status\nwritten off');
  return `Signed in as Theo, INV-1025's page offers no write-off form and a direct write-off request returned ${d.status}; the balance stays $900.00. Signed in as Maya, a write-off with no reason returned ${nr.status}; with the reason "Olsen & Co closed; uncollectable" it works: Balance "$0.00 of $900.00", Status written off.`;
 },
];
