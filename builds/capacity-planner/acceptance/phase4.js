const fs = require('fs');
const { waitText, BASE, newPage, signInAs, api, txt, bodyText, eq, has, lacks, refused, assert } = require('./lib');

let dana = null; // a second browser session, signed in as Dana, reading Admin → Outbox
async function danaPage(page) {
  if (!dana) { dana = await newPage(page.context().browser()); await signInAs(dana, 'Dana Ruiz'); }
  return dana;
}
// Read every outbox row from the Admin → Outbox page (newest first).
async function outbox(page) {
  const d = await danaPage(page);
  await d.goto(BASE + '/admin/outbox');
  const rows = d.getByTestId('outbox-row');
  const out = [];
  for (let i = 0; i < await rows.count(); i++) {
    const r = rows.nth(i);
    out.push({
      id: await r.getAttribute('data-notification-id'),
      recipient: await txt(r.getByTestId('outbox-recipient')),
      kind: await txt(r.getByTestId('outbox-kind')),
      subject: await txt(r.getByTestId('outbox-subject')),
      status: await txt(r.getByTestId('outbox-status')),
    });
  }
  return out;
}
async function bodyOf(page, id) {
  const d = await danaPage(page);
  await d.goto(BASE + '/admin/outbox');
  await d.locator(`[data-testid="outbox-row"][data-notification-id="${id}"]`).getByTestId('outbox-subject').click();
  await d.getByTestId('outbox-body').waitFor();
  return (await d.getByTestId('outbox-body').innerText()).trim();
}
async function since(page, before) { const now = await outbox(page); const seen = new Set(before.map(n => n.id)); return now.filter(n => !seen.has(n.id)); }
const fmt = ns => ns.map(n => `${n.subject} → ${n.recipient} (${n.status})`).join('; ');
const SLUG = n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-');
async function selectByText(locator, text) {
  const v = await locator.evaluate((el, t) => { const o = [...el.options].find(o => o.textContent.trim() === t) || [...el.options].find(o => o.textContent.trim().startsWith(t + ' (')); return o ? o.value : null; }, text);
  if (v === null) throw new Error('no option ' + text);
  await locator.selectOption(v);
}
async function people(page) { const r = await (await page.request.get(BASE + '/api/dev/people')).json(); return r.people || r; }
async function editBooking(page, person, week, key, hours) {
  await page.goto(BASE + '/?person=' + (await people(page)).find(p => p.name === person).id + '&week=' + week);
  await page.getByTestId('week-detail-edit-' + key).click();
  await page.getByTestId('booking-hours').waitFor();
  const before = await page.getByTestId('booking-hours').inputValue();
  await page.getByTestId('booking-hours').fill(String(hours));
  await page.getByTestId('booking-save').click();
  await page.waitForTimeout(800);
  return before;
}
async function cell(page, slug, week) {
  const h = await txt(page.getByTestId(`cell-hours-${slug}-${week}`));
  const st = await txt(page.getByTestId(`cell-status-${slug}-${week}`));
  return st ? `${h} ${st}` : h;
}
async function download(page, testid) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId(testid).click()]);
  const p = await dl.path();
  return { name: dl.suggestedFilename(), text: fs.readFileSync(p, 'utf8') };
}
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  const [head, ...data] = rows.filter(r => r.length > 1 || r[0] !== '');
  return data.map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

module.exports = [
  async function c1(page) {
    dana = null;
    const before = await outbox(page);
    await signInAs(page, 'Ana Lima');
    await page.goto(BASE + '/bookings/new');
    await selectByText(page.getByTestId('booking-person'), 'Sam Okafor');
    await selectByText(page.getByTestId('booking-project'), 'Orchard app redesign');
    await selectByText(page.getByTestId('booking-phase'), 'Design');
    await page.getByTestId('booking-first-week').fill('2026-12-07');
    await page.getByTestId('booking-last-week').fill('2026-12-07');
    await page.getByTestId('booking-hours').fill('20');
    await selectByText(page.getByTestId('booking-unit'), 'a week');
    await page.getByTestId('booking-save').click();
    await page.waitForTimeout(800);
    const n = await since(page, before);
    eq(n.length, 3, fmt(n));
    assert.ok(n.every(x => x.status === 'logged'));
    const S = 'Over capacity: Sam Okafor, week of 7 Dec (36 h of 16 h)';
    assert.ok(n.some(x => x.subject === S && x.recipient === 'Dana Ruiz'));
    assert.ok(n.some(x => x.subject === S && x.recipient === 'Sam Okafor'));
    const nb = n.find(x => x.subject === 'New booking: Orchard app redesign (Design)' && x.recipient === 'Sam Okafor');
    assert.ok(nb);
    eq(await bodyOf(page, nb.id), 'Ana Lima booked you on Orchard app redesign (Design): 20 h a week, week of 7 Dec.');
    assert.ok(n.every(x => x.recipient !== 'Ana Lima'));
    return `3 new, all logged: ${fmt(n)}. New booking body exact. None to Ana Lima.`;
  },
  async function c2(page) {
    const before = await outbox(page);
    const was = await editBooking(page, 'Ben Cho', '2026-11-16', 'brightline-website-build', 16);
    eq(was, '24');
    const n = await since(page, before);
    eq(n.length, 1, fmt(n));
    eq(n[0].subject, 'Booking changed: Brightline website (Build)'); eq(n[0].recipient, 'Ben Cho');
    has(await bodyOf(page, n[0].id), 'Before: 24 h a week, weeks of 16 Nov to 14 Dec. Now: 16 h a week, weeks of 16 Nov to 14 Dec.');
    return `Exactly 1 new: ${fmt(n)}; body has the Before/Now sentence.`;
  },
  async function c3(page) {
    const before = await outbox(page);
    const was = await editBooking(page, 'Priya Nair', '2026-11-30', 'lumen-rebrand-identity', 12);
    eq(was, '10');
    const n = await since(page, before);
    eq(n.length, 0, fmt(n));
    return 'Priya Lumen (Identity) 10 → 12 h a week saved; 0 new notifications.';
  },
  async function c4(page) {
    const before = await outbox(page);
    await page.goto(BASE + '/projects');
    await Promise.all([page.waitForEvent('load'), page.getByTestId('project-link-lumen-rebrand').click()]);
    await page.getByTestId('project-confirm').click();
    await page.getByTestId('project-action-confirm').click();
    await page.waitForTimeout(800);
    const n = await since(page, before);
    eq(n.length, 4, fmt(n));
    const c = r => n.find(x => x.subject === 'Confirmed: Lumen rebrand' && x.recipient === r);
    assert.ok(c('Maya Chen')); assert.ok(c('Priya Nair'));
    has(await bodyOf(page, c('Priya Nair').id), 'Identity, 12 h a week, weeks of 30 Nov to 14 Dec');
    const S = 'Over capacity: Maya Chen, 3 weeks from 30 Nov';
    assert.ok(n.some(x => x.subject === S && x.recipient === 'Dana Ruiz'));
    const m = n.find(x => x.subject === S && x.recipient === 'Maya Chen');
    assert.ok(m);
    const lines = (await bodyOf(page, m.id)).split('\n').map(s => s.trim()).filter(Boolean);
    eq(JSON.stringify(lines), JSON.stringify(['Week of 30 Nov: 44 h booked, 40 h capacity, 4 h over.', 'Week of 7 Dec: 44 h booked, 40 h capacity, 4 h over.', 'Week of 14 Dec: 44 h booked, 40 h capacity, 4 h over.']));
    return `4 new: ${fmt(n)}. Priya's body has "Identity, 12 h a week, weeks of 30 Nov to 14 Dec"; Maya's over-capacity body is exactly the three week lines.`;
  },
  async function c5(page) {
    const before = await outbox(page);
    await page.goto(BASE + '/time-off');
    await selectByText(page.getByTestId('time-off-person'), 'Ben Cho');
    await page.getByTestId('time-off-start').fill('2026-11-30');
    await page.getByTestId('time-off-end').fill('2026-12-01');
    await page.getByTestId('time-off-kind-full').check();
    await page.getByTestId('time-off-save').click();
    await page.waitForTimeout(800);
    const n = await since(page, before);
    eq(n.length, 3, fmt(n));
    assert.ok(n.some(x => x.subject === 'Time off added: Mon 30 Nov – Tue 1 Dec' && x.recipient === 'Ben Cho'));
    const S = 'Over capacity: Ben Cho, week of 30 Nov (24 h of 16 h)';
    assert.ok(n.some(x => x.subject === S && x.recipient === 'Dana Ruiz'));
    assert.ok(n.some(x => x.subject === S && x.recipient === 'Ben Cho'));
    return `New: ${fmt(n)}.`;
  },
  async function c6(page) {
    const before = await outbox(page);
    await signInAs(page, 'Maya Chen');
    await page.goto(BASE + '/time-off');
    await page.getByTestId('time-off-start').fill('2026-12-04');
    await page.getByTestId('time-off-end').fill('2026-12-04');
    await page.getByTestId('time-off-kind-full').check();
    await page.getByTestId('time-off-save').click();
    await page.waitForTimeout(800);
    await page.goto(BASE + '/');
    eq(await cell(page, 'maya-chen', '2026-11-30'), '44/32 Over');
    const n = await since(page, before);
    eq(n.length, 0, fmt(n));
    return 'Maya added Fri 4 Dec; her 30 Nov cell "44/32 Over"; 0 new notifications.';
  },
  async function c7(page) {
    await signInAs(page, 'Ana Lima');
    await page.goto(BASE + '/export');
    await page.getByTestId('export-first-week').fill('2026-11-16');
    await page.getByTestId('export-last-week').fill('2026-11-23');
    const f = await download(page, 'export-weekly-load');
    eq(f.name, 'weekly-load-2026-11-16-to-2026-11-23.csv');
    eq(f.text.split(/\r?\n/)[0], 'person,email,week_start,capacity_hours,confirmed_hours,tentative_hours,booked_hours,free_hours,utilization_pct,status');
    const rows = parseCsv(f.text);
    eq(rows.length, 16);
    const lee = rows.find(r => r.person === 'Lee Park' && r.week_start === '2026-11-16');
    eq(JSON.stringify([lee.capacity_hours, lee.confirmed_hours, lee.tentative_hours, lee.booked_hours, lee.free_hours, lee.utilization_pct, lee.status]), JSON.stringify(['36', '40', '0', '40', '-4', '111', 'over']));
    const maya = rows.find(r => r.person === 'Maya Chen' && r.week_start === '2026-11-23');
    eq(maya.capacity_hours, '0'); eq(maya.utilization_pct, ''); eq(maya.status, 'off');
    return `${f.name}: 16 rows; Lee 2026-11-16: 36,40,0,40,-4,111,over; Maya 2026-11-23: capacity 0, utilization_pct empty, status off.`;
  },
  async function c8(page) {
    await page.goto(BASE + '/export');
    await page.getByTestId('export-first-week').fill('2026-11-23');
    await page.getByTestId('export-last-week').fill('2026-11-23');
    const f = await download(page, 'export-bookings');
    eq(f.name, 'bookings-2026-11-23-to-2026-11-23.csv');
    const rows = parseCsv(f.text);
    const got = rows.map(r => `${r.person} (${r.project}, ${r.phase}, ${r.hours})`);
    eq(JSON.stringify(got), JSON.stringify(['Ben Cho (Brightline website, Build, 16)', 'Ben Cho (Studio website, Refresh, 8)', 'Jo Park (Brightline website, Design, 16)', 'Lee Park (Brightline website, Build, 24)', 'Priya Nair (Studio website, Refresh, 4)', 'Sam Okafor (Brightline website, Build, 16)']));
    assert.ok(rows.every(r => r.person !== 'Maya Chen'));
    return `${f.name}: ${got.join('; ')}; no Maya Chen row.`;
  },
  async function c9(page) {
    await signInAs(page, 'Maya Chen');
    await page.goto(BASE + '/');
    eq(await page.getByTestId('nav-export').count(), 0);
    eq(await page.getByTestId('nav-admin').count(), 0);
    eq(await page.getByTestId('admin-tab-outbox').count(), 0);
    await page.goto(BASE + '/export');
    has(await bodyText(page), 'Planners only.');
    eq(await page.getByTestId('export-form').count(), 0);
    await page.goto(BASE + '/admin/outbox');
    has(await bodyText(page), 'Admins only.');
    eq(await page.getByTestId('outbox-table').count(), 0);
    const a = await api(page, 'GET', '/api/export/weekly-load.csv?first_week=2026-11-16&last_week=2026-11-23');
    refused(a, 'Planners only.');
    const b = await api(page, 'GET', '/api/export/bookings.csv?first_week=2026-11-16&last_week=2026-11-23');
    refused(b, 'Planners only.');
    if (dana) { await dana.context().close(); dana = null; }
    return `Maya: no Export or Admin in nav; /export "Planners only.", /admin/outbox "Admins only."; weekly-load.csv → ${a.status}, bookings.csv → ${b.status}, both "Planners only.".`;
  },
];
