const L = require('./lib'); const fs = require('fs');
module.exports = [
 async function benFeed(p) {
  await L.signInAs(p, 'Ben'); await p.goto(L.BASE + '/'); 
  await p.locator('header, nav').getByRole('link', { name: 'Calendar' }).first().click(); await p.waitForLoadState('load');
  const link = await p.locator('main input[readonly], main input[type=text], main input[type=url]').first().inputValue();
  L.assert(/\/calendar\/[^/]+\.ics$/.test(link), 'link ' + link);
  const path = link.replace(/^https?:\/\/[^/]+/, '');
  const r1 = await fetch(L.BASE + path); const ics = await r1.text();
  L.assert(r1.status === 200 && /text\/calendar/.test(r1.headers.get('content-type')), 'feed ' + r1.status + ' ' + r1.headers.get('content-type'));
  const ev = ics.replace(/\r\n[ \t]/g, '').split('BEGIN:VEVENT').slice(1).map(e => ({ s: (e.match(/SUMMARY:(.*)/) || [])[1], d: (e.match(/DTSTART[^:]*:(\d{8})/) || [])[1], desc: (e.match(/DESCRIPTION:(.*)/) || [])[1] }));
  L.assert(ev.length > 0, 'no events');
  for (const e of ev) L.assert(/Barista/.test(e.s + e.desc) && /06:00/.test(e.s + e.desc) && /14:00/.test(e.s + e.desc), 'event ' + JSON.stringify(e));
  const days = ev.map(e => e.d).sort();
  L.assert(days.includes('20261019') && days.includes('20261012'), 'days ' + days);
  L.assert(!days.some(d => d >= '20261026'), 'draft week in feed: ' + days);
  L.assert(!/Oct 2[6-9]|Oct 3[01]|Nov 1/.test(ics), 'draft week text in feed');

  await p.getByRole('button', { name: /new link/i }).click(); await p.waitForLoadState('load');
  const link2 = await p.locator('main input[readonly], main input[type=text], main input[type=url]').first().inputValue();
  L.assert(link2 !== link, 'link unchanged');
  await p.goto(L.BASE + path); const oldText = (await p.locator('body').innerText()).trim();
  const r2 = await fetch(L.BASE + path); const r3 = await fetch(L.BASE + link2.replace(/^https?:\/\/[^/]+/, ''));
  L.assert(r2.status === 404 && /Not found/.test(oldText) && r3.status === 200, `old ${r2.status} "${oldText}" new ${r3.status}`);
  return `Signed in as Ben, the Calendar page gives the feed link /calendar/…ics (text/calendar); it lists ${ev.length} events, all his published Barista 06:00 to 14:00 shifts on ${days.map(d => d.slice(4, 6) + '/' + d.slice(6)).join(', ')} (e.g. SUMMARY "${ev[0].s}", DESCRIPTION "${ev[0].desc}"), none from the draft week of Oct 26. After "Make a new link", the old link shows "${oldText}" (HTTP ${r2.status}) and the new one returns ${r3.status}.`;
 },
 async function csv(p) {
  await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/schedule?week=2026-10-19');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('main').getByRole('link', { name: /Export CSV/ }).or(p.locator('main').getByRole('button', { name: /Export CSV/ })).first().click()]);
  const file = '/tmp/ss-export.csv'; await dl.saveAs(file);
  const lines = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/);
  const header = lines[0]; const rows = lines.slice(1).map(l => l.split(','));
  L.assert(/Person/i.test(header) && /Position/i.test(header) && /Hours/i.test(header) && /Cost/i.test(header), header);
  L.assert(rows.length === 24, 'rows ' + rows.length);
  for (const r of rows) L.assert(r.length === 7 && /^\d+(\.\d+)?$/.test(r[5]) && /^\$?[\d,.]+$/.test(r[6]), 'row ' + r);
  const wed = rows.filter(r => r[2] === '2026-10-21' && r[1] === 'Barista' && r[3] === '14:00');
  L.assert(wed.length === 1 && wed[0][0] === 'Open', 'Wed closing ' + JSON.stringify(wed));
  L.assert(!rows.some(r => r[0] === 'Ana Lima' && r[2] === '2026-10-21'), 'Ana still has Wed');
  const hrs = rows.reduce((a, r) => a + +r[5], 0); const cost = rows.reduce((a, r) => a + Math.round(+r[6].replace(/[$,]/g, '') * 100), 0);
  return `Signed in as Rosa, Export CSV on the week of Oct 19 downloads "${dl.suggestedFilename()}" with the header "${header}" and 24 rows, one per shift, each with hours and cost (they add up to ${hrs} hours and $${(cost / 100).toFixed(2)}). Ana's dropped Wednesday Oct 21 closing shift is the row "${wed[0].join(',')}".`;
 },
 async function print(p) {
  await p.goto(L.BASE + '/schedule?week=2026-10-19');
  const pp = p.context().waitForEvent('page', { timeout: 3000 }).catch(() => null);
  await p.locator('main').getByRole('link', { name: /^Print/ }).or(p.locator('main').getByRole('button', { name: /^Print/ })).first().click();
  const np = (await pp) || p; await np.waitForLoadState('load');
  const t = await np.locator('body').innerText();
  L.assert(/Oct 19/.test(t), 'print page ' + t.slice(0, 300));
  const rows = await np.locator('table tbody tr').count();
  await np.emulateMedia({ media: 'print' });
  const pdf = await np.pdf({ preferCSSPageSize: true, printBackground: true });
  const s = pdf.toString('latin1');
  const pages = (s.match(/\/Type\s*\/Page[^s]/g) || []).length;
  const mb = s.match(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/);
  L.assert(pages === 1, 'pages ' + pages); L.assert(mb && +mb[1] > +mb[2], 'mediabox ' + (mb && mb[0]));
  fs.writeFileSync('/tmp/ss-print.pdf', pdf);
  return `The Print view of the week of Oct 19 ("${t.split('\n').find(l => /Week of/.test(l)) || ''}", ${rows} grid rows) printed by Chromium with its own @page settings is ${pages} page, ${mb[1]} x ${mb[2]} pt (landscape).`;
 },
];
