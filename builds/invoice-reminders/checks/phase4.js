const L = require('./lib'); const fs = require('fs');
function parseCsv(s) {
  s = s.replace(/^﻿/, ''); const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) { const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c; }
  if (cell || row.length) { row.push(cell); rows.push(row); } return rows.filter(r => r.join('') !== '');
}
async function download(p, linkName) {
  const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('main').getByRole('link', { name: linkName }).first().click()]);
  const path = await dl.path(); return { name: dl.suggestedFilename(), rows: parseCsv(fs.readFileSync(path, 'utf8')) };
}
const money = s => s.replace(/[$,]/g, '');
module.exports = [
 async function agingByCustomer(p) {
  await L.signInAs(p, 'Maya'); await p.goto(L.BASE + '/aging');
  await p.getByRole('link', { name: 'By customer' }).click(); await p.waitForLoadState('load');
  const screen = [];
  const trs = p.locator('main table tbody tr, main table tfoot tr'); const n = await trs.count();
  for (let i = 0; i < n; i++) { const tds = await trs.nth(i).locator('td').allInnerTexts(); screen.push(tds.map(x => x.trim())); }
  const name = r => r[0].split('\n')[0].replace(/\s*Paused$/, '').trim();
  const blue = screen.find(r => name(r) === 'Bluebird Ltd'); const olsen = screen.find(r => name(r) === 'Olsen & Co');
  L.assert(blue[2] === '$12,000.00' && blue[1] === '$0.00', 'blue ' + blue);
  L.assert(olsen[3] === '$900.00' && olsen[2] === '$0.00', 'olsen ' + olsen);
  const { name: fname, rows } = await download(p, 'Export CSV');
  const body = rows.slice(1);
  L.assert(body.length === screen.length, `csv rows ${body.length} vs screen ${screen.length}`);
  for (let i = 0; i < screen.length; i++) {
    const s = screen[i]; const c = body[i];
    const sName = i === screen.length - 1 ? 'Total' : name(s);
    L.assert(c[0] === sName, `row ${i} name ${c[0]} vs ${sName}`);
    for (let k = 1; k <= 6; k++) L.assert(Number(c[k]) === Number(money(s[k])), `row ${sName} col ${k}: ${c[k]} vs ${s[k]}`);
  }
  return `Signed in as Maya, Aging report > By customer shows ${screen.length - 1} customers and a total row; Bluebird Ltd: ${blue.slice(1).join(' | ')} ($12,000.00 in 1 to 30 days); Olsen & Co: ${olsen.slice(1).join(' | ')} ($900.00 in 31 to 60 days); total row ${screen[screen.length - 1].slice(1).join(' | ')}. Export CSV downloaded ${fname} with header "${rows[0].join(',')}" and ${body.length} rows that match the screen cell for cell, ending "${body[body.length - 1].join(',')}".`;
 },
 async function remindersSent(p) {
  await p.goto(L.BASE + '/run'); const f = await L.runJob(p);
  await p.goto(L.BASE + '/reports/reminders'); await p.getByRole('link', { name: 'This week' }).click(); await p.waitForLoadState('load');
  const t = await L.mainText(p);
  const rows = (await p.locator('main table tbody tr').allInnerTexts()).map(r => r.replace(/\s+/g, ' ').trim());
  L.assert(rows.length === 2, 'rows ' + rows.join(' | '));
  const acme = rows.find(r => r.includes('Acme Corp')); const blue = rows.find(r => r.includes('Bluebird Ltd'));
  L.assert(acme && /INV-1032/.test(acme) && /INV-1041/.test(acme) && /7 days overdue/.test(acme) && /held/.test(acme), 'acme ' + acme);
  L.assert(blue && /INV-1029/.test(blue) && /Final notice/.test(blue) && /held/.test(blue), 'blue ' + blue);
  const range = (t.match(/Oct 12, 2026 to Oct 18, 2026[^\n]*/) || [''])[0];
  const { name, rows: csv } = await download(p, 'Export CSV');
  L.assert(csv[0].slice(0, 6).join(',') === 'date,customer,invoices,step,to,status', 'header ' + csv[0]);
  const body = csv.slice(1); L.assert(body.length === 2, 'csv rows ' + body.length);
  const ca = body.find(r => r[1] === 'Acme Corp'); const cb = body.find(r => r[1] === 'Bluebird Ltd');
  L.assert(ca[0] === '2026-10-15' && /INV-1032/.test(ca[2]) && /INV-1041/.test(ca[2]) && ca[3] === '7 days overdue' && ca[4] === 'ap@acme.example' && ca[5] === 'held', 'csv acme ' + ca);
  L.assert(cb[0] === '2026-10-15' && /INV-1029/.test(cb[2]) && cb[3] === 'Final notice' && cb[4] === 'payables@bluebird.example' && cb[5] === 'held', 'csv blue ' + cb);
  return `Signed in as Maya, "Run job now" reported "${f}". Reminders sent, This week ("${range}"): "${acme}"; "${blue}". Export CSV downloaded ${name}: header "${csv[0].join(',')}", rows "${ca.join(',')}" and "${cb.join(',')}".`;
 },
 async function theoReports(p) {
  await L.signInAs(p, 'Theo');
  const nav = (await p.locator('header nav a').allInnerTexts()).join(', ');
  await p.goto(L.BASE + '/aging?view=customer'); const a = await L.mainText(p); L.has(a, 'Bluebird Ltd');
  const d1 = await download(p, 'Export CSV');
  await p.goto(L.BASE + '/reports/reminders'); const r = await L.mainText(p);
  const rows = await p.locator('main table tbody tr').count(); L.assert(rows === 2, 'theo rows ' + rows);
  const d2 = await download(p, 'Export CSV');
  L.assert(d1.rows.length === 8 && d2.rows.length === 3, `csv rows ${d1.rows.length} ${d2.rows.length}`);
  return `Signed in as Theo (menu: ${nav}), Aging report by customer shows the same 6 customers and Export CSV downloaded ${d1.name} (header plus ${d1.rows.length - 1} rows, last "${d1.rows[d1.rows.length - 1].join(',')}"); Reminders sent this week shows the 2 held emails and Export CSV downloaded ${d2.name} (header plus ${d2.rows.length - 1} rows).`;
 },
];
