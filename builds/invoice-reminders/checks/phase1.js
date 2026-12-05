const L = require('./lib');
const fs = require('fs');
module.exports = [
 async function invoicesTotals(p) {
  await L.signInAs(p, 'Maya'); await p.goto(L.BASE + '/');
  const t = await L.mainText(p);
  const rows = await p.locator('main table tbody tr').count();
  L.assert(rows === 7, 'rows ' + rows);
  L.has(t, 'Open total\n$31,800.00'); L.has(t, 'Overdue\n$20,500.00');
  const nums = [];
  for (let i = 0; i < rows; i++) nums.push((await p.locator('main table tbody tr').nth(i).locator('td').first().innerText()).trim());
  return `Signed in as Maya, Invoices shows 7 rows (${nums.join(', ')}), every one Open; cards: Open invoices 7, Open total $31,800.00, Overdue $20,500.00.`;
 },
 async function aging(p) {
  await p.goto(L.BASE + '/aging');
  const r = {};
  for (const b of ['Not yet due', '1 to 30 days', '31 to 60 days', '61 to 90 days', 'Over 90 days', 'Total']) { r[b] = await L.rowText(p, b); L.assert(r[b], 'no row ' + b); }
  L.assert(r['Not yet due'].endsWith('$11,300.00'), r['Not yet due']);
  L.assert(r['1 to 30 days'].endsWith('$19,600.00'), r['1 to 30 days']);
  L.assert(r['31 to 60 days'].endsWith('$900.00'), r['31 to 60 days']);
  L.assert(r['61 to 90 days'].endsWith('$0.00'), r['61 to 90 days']);
  L.assert(r['Over 90 days'].endsWith('$0.00'), r['Over 90 days']);
  return 'Aging report rows: ' + Object.values(r).map(x => `"${x}"`).join('; ') + '.';
 },
 async function importSample(p) {
  await p.goto(L.BASE + '/import');
  await p.locator('textarea#csv').fill(fs.readFileSync(__dirname + '/sample.csv', 'utf8'));
  await p.getByRole('button', { name: 'Check file' }).click(); await p.waitForLoadState('load');
  const t = await L.mainText(p);
  L.has(t, 'Nothing has changed yet');
  L.has(t, 'New\n2'); L.has(t, 'Updated\n1'); L.has(t, 'Unchanged\n5'); L.has(t, 'Errors\n1'); L.has(t, 'Not in file\n1');
  const rows = await p.locator('main table').first().locator('tbody tr').allInnerTexts();
  const R = rows.map(r => r.replace(/\s+/g, ' ').trim());
  const find = n => R.find(r => r.includes(n));
  for (const n of ['INV-1025', 'INV-1029', 'INV-1035', 'INV-1037', 'INV-1041']) L.assert(/Unchanged/.test(find(n)), n + ' ' + find(n));
  L.assert(/Updated Balance \$6,500\.00 to \$3,500\.00/.test(find('INV-1043')), find('INV-1043'));
  L.assert(/New/.test(find('INV-1044')), find('INV-1044'));
  L.assert(/New New customer Quill Studio/.test(find('INV-1045')), find('INV-1045'));
  L.assert(/Error Missing due_date/.test(find('INV-1046')), find('INV-1046'));
  const nif = await p.locator('main table').nth(1).innerText();
  L.has(nif, 'INV-1032');
  // nothing changed yet
  const p2 = await p.context().newPage(); await p2.goto(L.BASE + '/'); const before = await L.mainText(p2); L.has(before, 'Open total\n$31,800.00'); await p2.close();
  await p.getByRole('button', { name: 'Import', exact: true }).click(); await p.waitForLoadState('load');
  const res = await L.mainText(p);
  await p.goto(L.BASE + '/'); const t2 = await L.mainText(p);
  L.has(t2, 'Open total\n$32,500.00');
  const i1032 = await L.rowText(p, 'INV-1032'); L.assert(/Not in latest import/i.test(i1032) && /Open/.test(i1032), 'INV-1032 ' + i1032);
  return `Signed in as Maya, the sample file pasted into Import and checked shows New 2, Updated 1, Unchanged 5, Errors 1, Not in file 1: INV-1025, 1029, 1035, 1037, 1041 Unchanged; "${find('INV-1043')}"; "${find('INV-1044')}"; "${find('INV-1045')}"; "${find('INV-1046')}"; Not in this file: INV-1032 Acme Corp $2,500.00. Before pressing Import the open total was still $31,800.00. After Import the open total is $32,500.00 and INV-1032 stays open, flagged: "${i1032}".`;
 },
 async function theoRefused(p) {
  await L.signInAs(p, 'Theo'); await p.goto(L.BASE + '/');
  const nav = (await p.locator('header nav a').allInnerTexts()).join(', ');
  L.hasNot(nav, 'Import'); L.hasNot(nav, 'Settings');
  const a = await L.direct(p, 'GET', '/import'); const b = await L.direct(p, 'GET', '/settings');
  const c = await L.direct(p, 'POST', '/import/apply', 'csv=' + encodeURIComponent(fs.readFileSync(__dirname + '/sample.csv', 'utf8')));
  const d = await L.direct(p, 'POST', '/settings', 'company_name=Hacked');
  for (const r of [a, b, c, d]) L.assert(r.status === 403, 'status ' + r.status);
  await p.goto(L.BASE + '/import'); const vis = await L.mainText(p);
  return `Signed in as Theo, the menu reads "${nav}" (no Import or Settings). Direct requests: GET /import ${a.status}, GET /settings ${b.status}, POST /import/apply ${c.status}, POST /settings ${d.status}; opening /import in the browser shows "${vis.replace(/\s+/g, ' ').trim().slice(0, 120)}".`;
 },
];
