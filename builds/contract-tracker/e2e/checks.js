'use strict';
const assert = require('node:assert/strict');

const pdf = (bytes) => { const b = Buffer.alloc(bytes, 0x20); b.write('%PDF-1.4\n'); return b; };

const P1 = [
  // 1. Key dates
  async (h, ev) => {
    const p = await h.as('Grace');
    await p.goto('/contracts');
    const acme = await h.rowText(p, 'C-001'); const zd = await h.rowText(p, 'C-002'); const oc = await h.rowText(p, 'C-005');
    assert.match(acme, /Notice deadline Nov 2, 2026/); assert.match(zd, /Notice deadline Nov 15, 2026/); assert.match(oc, /Ends with 30 days' notice/);
    ev(`List: C-001 "${acme.match(/Notice deadline[^$]*?2026/)[0]}", C-002 "${zd.match(/Notice deadline[^$]*?2026/)[0]}", C-005 "Ends with 30 days' notice".`);
    for (const [n, re] of [['C-001', /Notice deadline Nov 2, 2026/], ['C-002', /Notice deadline Nov 15, 2026/], ['C-005', /Ends with 30 days' notice/]]) {
      await p.goto('/contracts/' + n);
      assert.match(await p.locator('[data-testid=contract-key-date]').textContent(), re);
    }
    ev('Same key dates on each contract page.');
    await h.done(p);
  },
  // 2. Confidential warehouse lease
  async (h, ev) => {
    const o = await h.as('Omar');
    await o.goto('/contracts');
    assert.equal(await o.locator('[data-testid=contract-row-C-006]').count(), 0);
    const rows = await o.locator('[data-testid^=contract-row-]').count();
    ev(`Omar's list: ${rows} contracts, no C-006.`);
    assert.deepEqual(await h.search(o, 'warehouse'), []);
    assert.deepEqual(await h.search(o, 'C-006'), []);
    ev('Omar searching "warehouse" and "C-006": no results.');
    const r1 = await o.request.get('/contracts/C-006');
    const r2 = await o.request.get('/contracts/C-006', { headers: { Accept: 'application/json' } });
    assert.equal(r1.status(), 404); assert.equal(r2.status(), 404);
    assert.ok(!(await r1.text()).includes('Lakeside'));
    ev('Direct GET /contracts/C-006 as Omar: 404 (HTML and JSON), no contract data.');
    await h.done(o);
    const g = await h.as('Grace');
    await g.goto('/contracts');
    assert.equal(await g.locator('[data-testid=contract-row-C-006]').count(), 1);
    assert.deepEqual(await h.search(g, 'warehouse'), ['C-006']);
    const r3 = await g.request.get('/contracts/C-006');
    assert.equal(r3.status(), 200);
    await g.goto('/contracts/C-006');
    assert.match(await g.locator('[data-testid=contract-title]').textContent(), /Warehouse lease/);
    ev('Grace: C-006 in the list, found by "warehouse", page loads (200).');
    await h.done(g);
  },
  // 3. Validation and uploads
  async (h, ev) => {
    const g = await h.as('Grace');
    await g.goto('/contracts/C-002/edit');
    await g.fill('input[name=renewal_term_months]', '');
    assert.ok(await g.locator('input[name=auto_renew]').isChecked());
    await g.click('[data-testid=save-contract]');
    await g.waitForLoadState('load');
    const err = await g.locator('[data-testid=form-error]').textContent();
    assert.match(err, /renewal term/i);
    ev(`UI save as Grace refused: "${err.trim()}".`);
    const api = await g.request.post('/contracts/C-002', { headers: { 'Content-Type': 'application/json' }, data: { title: 'Zendesk subscription', counterparty_id: 'cp_zendesk', type: 'Software', owner_id: 'p_ben', start_date: '2025-12-16', end_date: '2026-12-15', auto_renew: true, renewal_term_months: '', notice_days: 30, annual_value: 2280 } });
    assert.equal(api.status(), 422);
    await g.goto('/contracts/C-002');
    assert.match(await g.locator('[data-testid=details]').textContent(), /Auto-renews for 12 months/);
    ev('Direct POST: 422; contract still auto-renews for 12 months.');
    // uploads
    await g.goto('/contracts/C-002');
    await g.fill('#upload input[name=label]', 'Original');
    await g.setInputFiles('#upload input[type=file]', { name: 'big.pdf', mimeType: 'application/pdf', buffer: pdf(30 * 1024 * 1024) });
    await g.click('#upload button');
    await g.locator('[data-testid=upload-result]').filter({ hasText: /25 MB/ }).waitFor();
    ev(`30 MB PDF refused in the UI: "${(await g.locator('[data-testid=upload-result]').textContent()).trim()}".`);
    await g.setInputFiles('#upload input[type=file]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await g.click('#upload button');
    await g.locator('[data-testid=upload-result]').filter({ hasText: /Only PDF/ }).waitFor();
    ev('Text file refused in the UI: "Only PDF files can be uploaded."');
    const big = await g.request.post('/contracts/C-002/documents?label=x&filename=big.pdf', { headers: { 'Content-Type': 'application/pdf' }, data: pdf(30 * 1024 * 1024) });
    const txt = await g.request.post('/contracts/C-002/documents?label=x&filename=fake.pdf', { headers: { 'Content-Type': 'application/pdf' }, data: Buffer.from('not a pdf') });
    assert.equal(big.status(), 413); assert.equal(txt.status(), 415);
    ev(`Direct uploads: 30 MB → ${big.status()}, non-PDF bytes named .pdf → ${txt.status()}.`);
    assert.match(await g.locator('[data-testid=documents]').textContent(), /No documents yet/);
    await g.setInputFiles('#upload input[type=file]', { name: 'zendesk-order-form.pdf', mimeType: 'application/pdf', buffer: pdf(200 * 1024) });
    await Promise.all([g.waitForEvent('load'), g.click('#upload button')]);
    assert.match(await g.locator('[data-testid=documents]').textContent(), /Original/);
    ev('No document stored by the refused uploads; a 200 KB PDF is accepted.');
    await h.done(g);
  },
  // 4. Search "lease" as Priya
  async (h, ev) => {
    const p = await h.as('Priya');
    const found = await h.search(p, 'lease');
    assert.deepEqual(found, ['C-004']);
    assert.match(await h.rowText(p, 'C-004'), /Van lease/);
    ev(`Priya searching "lease": ${found.join(', ')} (Van lease) only.`);
    await h.done(p);
  },
];

module.exports = { 1: P1 };

const P2 = [
  async (h, ev) => {
    const g = await h.as('Grace');
    await g.goto('/outbox');
    const m0 = await h.runJob(g);
    let box = await h.outbox();
    assert.equal(box.length, 0);
    ev(`Oct 15 run: "${m0}"; outbox empty.`);
    await h.moveClock(g, '2026-10-16');
    const m1 = await h.runJob(g);
    box = await h.outbox();
    assert.deepEqual(box.map((x) => [x.to, x.subject]), [['ben@harborlogistics.example', 'Notice deadline in 30 days: Zendesk subscription (Nov 15)']]);
    ev(`Oct 16 run: "${m1}"; outbox: 1 email to ben@harborlogistics.example "${box[0].subject}" (${box[0].status}).`);
    const m2 = await h.runJob(g);
    box = await h.outbox();
    assert.equal(box.length, 1);
    ev(`Second Oct 16 run: "${m2}"; outbox still 1 email.`);
    await h.done(g);
  },
  async (h, ev) => {
    const g = await h.as('Grace');
    await g.goto('/contracts/C-004');
    assert.equal((await g.locator('[data-testid=status]').textContent()).trim(), 'active');
    await h.moveClock(g, '2026-11-01');
    const m = await h.runJob(g);
    await g.goto('/contracts/C-004');
    assert.equal((await g.locator('[data-testid=status]').textContent()).trim(), 'ended');
    assert.match(await g.locator('[data-testid=events]').textContent(), /contract\.ended/);
    ev(`Nov 1 run: "${m}"; Van lease (C-004) status active → ended, contract.ended in its event log.`);
    await h.done(g);
  },
  async (h, ev) => {
    const o = await h.as('Omar');
    await h.moveClock(o, '2026-11-05');
    const before = (await h.outbox()).length;
    const direct = await o.request.post('/contracts/C-001/decision', { headers: { 'Content-Type': 'application/json' }, data: { decision: 'cancel', notice_sent_on: '2026-11-05', note: 'Direct request without confirmation' } });
    assert.equal(direct.status(), 409);
    ev(`Direct cancel without confirmation: ${direct.status()} "${(await direct.json()).error}".`);
    await h.record(o, 'C-001', 'cancel', 'Notice emailed to Acme legal', '2026-11-05');
    assert.match(h.lastDialog || '', /after the notice deadline \(Nov 2, 2026\)/);
    ev(`Omar asked to confirm: "${h.lastDialog}" (accepted).`);
    const late = (await o.locator('[data-testid=late-notice]').textContent()).trim();
    assert.equal(late, 'Late notice: check with the counterparty');
    assert.equal((await o.locator('[data-testid=status]').textContent()).trim(), 'ending');
    await o.goto('/contracts');
    assert.match(await h.rowText(o, 'C-001'), /Late notice/);
    ev(`C-001 shows "${late}", status ending; the list shows "Late notice".`);
    const box = (await h.outbox()).slice(before);
    const to = (who) => box.filter((x) => x.to === who).map((x) => x.subject);
    assert.ok(to('omar@harborlogistics.example').includes('Late notice: Acme master services agreement; check with Acme Corp'));
    assert.ok(to('grace@harborlogistics.example').includes('Late notice: Acme master services agreement; check with Acme Corp'));
    assert.ok(to('grace@harborlogistics.example').includes('Cancel recorded: Acme master services agreement (notice sent Nov 5)'));
    ev(`Emails: ${box.map((x) => `${x.to} "${x.subject}"`).join('; ')}.`);
    await h.done(o);
  },
  async (h, ev) => {
    const b = await h.as('Ben');
    await h.moveClock(b, '2026-11-10');
    await h.record(b, 'C-002', 'cancel', 'Moving support to the help desk tool', '2026-11-10');
    assert.equal(h.lastDialog, null);
    assert.equal((await b.locator('[data-testid=status]').textContent()).trim(), 'ending');
    assert.equal(await b.locator('[data-testid=late-notice]').count(), 0);
    ev('Nov 10: Ben records Cancel on Zendesk, notice sent Nov 10 (no confirmation asked, not late); status ending.');
    await h.moveClock(b, '2026-12-16');
    const m = await h.runJob(b);
    await b.goto('/contracts/C-002');
    assert.equal((await b.locator('[data-testid=status]').textContent()).trim(), 'ended');
    const terms = await b.locator('[data-testid=terms] li').count();
    assert.equal(terms, 1);
    assert.match(await b.locator('[data-testid=current-term]').textContent(), /Dec 16, 2025 to Dec 15, 2026/);
    const renewed = (await h.outbox()).filter((x) => x.subject.startsWith('Renewed: Zendesk'));
    assert.equal(renewed.length, 0);
    ev(`Dec 16 run: "${m}"; Zendesk status ended, still one term (Dec 16, 2025 to Dec 15, 2026), no "Renewed" email.`);
    await h.done(b);
  },
  async (h, ev) => {
    const t = await h.reset();
    ev(`Reset (today ${t}).`);
    const g = await h.as('Grace');
    await h.moveClock(g, '2026-12-16');
    const m = await h.runJob(g);
    await g.goto('/contracts/C-002');
    const term = (await g.locator('[data-testid=current-term]').textContent()).trim();
    const key = (await g.locator('[data-testid=contract-key-date]').textContent()).trim();
    assert.equal(term, 'Dec 16, 2026 to Dec 15, 2027');
    assert.match(key, /^Notice deadline Nov 15, 2027/);
    assert.match(await g.locator('[data-testid=terms]').textContent(), /Dec 16, 2026 to Dec 15, 2027 \(auto renewed\)/);
    ev(`Dec 16 run: "${m}"; Zendesk current term "${term}", key date "${key}", terms history adds "Dec 16, 2026 to Dec 15, 2027 (auto renewed)".`);
    const box = await h.outbox();
    const r = box.filter((x) => x.to === 'ben@harborlogistics.example' && x.subject === 'Renewed: Zendesk subscription, now to Dec 15, 2027');
    assert.equal(r.length, 1);
    ev(`Email to ben@harborlogistics.example: "${r[0].subject}".`);
    await h.done(g);
  },
];
module.exports[2] = P2;

const text = async (p, sel) => (await p.locator(sel).innerText()).replace(/\s+/g, ' ').trim();
const P3 = [
  async (h, ev) => {
    const g = await h.as('Grace');
    await g.goto('/');
    const a = await text(g, '[data-testid=notice-C-001]'); const z = await text(g, '[data-testid=notice-C-002]'); const v = await text(g, '[data-testid=expiring-C-004]');
    assert.match(a, /Acme master services agreement.*Nov 2, 2026/); assert.match(z, /Zendesk subscription.*Nov 15, 2026/); assert.match(v, /Van lease.*Oct 31, 2026/);
    ev(`Grace's dashboard: notice deadlines "Acme … Nov 2, 2026", "Zendesk … Nov 15, 2026"; expiring "Van lease … Oct 31, 2026".`);
    const gLease = await text(g, '[data-testid="committed-Lease"]');
    await h.done(g);
    const o = await h.as('Omar');
    await o.goto('/');
    assert.match(await text(o, '[data-testid=notice-C-001]'), /Nov 2, 2026/);
    assert.match(await text(o, '[data-testid=notice-C-002]'), /Nov 15, 2026/);
    assert.match(await text(o, '[data-testid=expiring-C-004]'), /Oct 31, 2026/);
    const body = await o.locator('main').textContent();
    assert.ok(!/Warehouse|Lakeside/.test(body));
    const oLease = await text(o, '[data-testid="committed-Lease"]');
    assert.notEqual(oLease, gLease);
    ev(`Omar sees the same three items and no confidential contract anywhere on the page; committed Lease for Omar "${oLease}" vs Grace "${gLease}" (the warehouse lease is left out of Omar's figures).`);
    await h.done(o);
  },
  async (h, ev) => {
    const o = await h.as('Omar');
    await o.goto('/');
    assert.equal(await o.locator('[data-testid=waiting-C-001]').count(), 1);
    const before = await text(o, '[data-testid="committed-Customer agreement"]');
    const totalBefore = await text(o, '[data-testid=committed-total]');
    await h.record(o, 'C-001', 'renew', 'Renewing on the same terms', null);
    await o.goto('/');
    assert.equal(await o.locator('[data-testid=waiting-C-001]').count(), 0);
    assert.equal(await o.locator('[data-testid=waiting-C-002]').count(), 1);
    const after = await text(o, '[data-testid="committed-Customer agreement"]');
    assert.equal(before, 'Customer agreement $35,836');
    assert.equal(after, 'Customer agreement $120,000');
    const totalAfter = await text(o, '[data-testid=committed-total]');
    ev(`Omar records Renew on Acme: it leaves "Decisions waiting" (Zendesk remains); committed Customer agreement ${before.replace('Customer agreement ', '')} → ${after.replace('Customer agreement ', '')} (109 of 365 days → the full 12 months with the renewal); total ${totalBefore} → ${totalAfter}.`);
    await h.done(o);
  },
  async (h, ev) => {
    const p = await h.as('Priya');
    await p.goto('/');
    const href = await p.locator('[data-testid=calendar-link]').getAttribute('href');
    const r = await p.request.get(href);
    assert.equal(r.status(), 200);
    const ics = await r.text();
    assert.match(ics, /DTSTART;VALUE=DATE:20261031\r\nDTEND;VALUE=DATE:20261101\r\nSUMMARY:Contract ends: Van lease/);
    assert.ok(!/Warehouse/.test(ics));
    ev(`Priya's feed ${href.replace(/cal-priya-\w+/, 'cal-priya-…')}: "Contract ends: Van lease" on 20261031, ${ics.split('BEGIN:VEVENT').length - 1} events, no warehouse lease.`);
    await h.done(p);
    const g = await h.as('Grace');
    await g.goto('/');
    const gi = await (await g.request.get(await g.locator('[data-testid=calendar-link]').getAttribute('href'))).text();
    assert.match(gi, /Contract ends: Warehouse lease/);
    ev("Grace's feed does include \"Contract ends: Warehouse lease\".");
    await h.done(g);
  },
];
module.exports[3] = P3;

async function exportCsv(p) {
  await p.goto('/contracts');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-testid=export]')]);
  const file = await dl.path();
  const raw = require('node:fs').readFileSync(file, 'utf8').trim().split(/\r\n/);
  const parse = (line) => { const out = []; let cur = ''; let q = false; for (let i = 0; i < line.length; i++) { const ch = line[i]; if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
  const [head, ...rows] = raw.map(parse);
  return { head, rows: rows.map((r) => Object.fromEntries(head.map((k, i) => [k, r[i]]))), name: dl.suggestedFilename() };
}
const P4 = [
  async (h, ev) => {
    const g = await h.as('Grace');
    const ge = await exportCsv(g);
    assert.deepEqual(ge.head, ['number', 'title', 'counterparty', 'type', 'owner', 'confidential', 'annual value', 'start', 'end', 'auto-renew', 'renewal term', 'notice days', 'notice deadline', 'decision', 'status']);
    assert.deepEqual(ge.rows.map((r) => r.number), ['C-001', 'C-002', 'C-003', 'C-004', 'C-005', 'C-006']);
    assert.equal(ge.rows[0]['notice deadline'], '2026-11-02');
    ev(`Grace's ${ge.name}: ${ge.rows.length} rows (${ge.rows.map((r) => r.number).join(', ')}) with a "notice deadline" column (C-001 ${ge.rows[0]['notice deadline']}, C-002 ${ge.rows[1]['notice deadline']}).`);
    await h.done(g);
    const o = await h.as('Omar');
    const oe = await exportCsv(o);
    assert.deepEqual(oe.rows.map((r) => r.number), ['C-001', 'C-002', 'C-003', 'C-004', 'C-005']);
    assert.ok(!oe.rows.some((r) => /Warehouse/.test(r.title)));
    const direct = await (await o.request.get('/export.csv')).text();
    assert.ok(!/Warehouse/.test(direct));
    ev(`Omar's export: ${oe.rows.length} rows, no warehouse lease (also absent from a direct GET /export.csv).`);
    await h.done(o);
  },
  async (h, ev) => {
    const g = await h.as('Grace');
    const ge = await exportCsv(g);
    const z = ge.rows.find((r) => r.number === 'C-002'); const oc = ge.rows.find((r) => r.number === 'C-005');
    assert.equal(z['notice deadline'], '2026-11-15');
    assert.equal(oc['notice deadline'], '');
    ev(`Zendesk subscription notice deadline "${z['notice deadline']}"; Office cleaning notice deadline "" (end "${oc.end}", notice days ${oc['notice days']}).`);
    await h.done(g);
  },
  async (h, ev) => {
    const g = await h.as('Grace');
    await g.goto('/people');
    await g.click('[data-testid=deactivate-p_priya]');
    await g.waitForLoadState('load');
    const msg = await text(g, '[data-testid=error]');
    assert.match(msg, /Priya Nair owns 2 active contracts/);
    await g.goto('/people');
    assert.match(await text(g, '[data-testid=person-p_priya]'), /Active/);
    const r = await g.request.post('/people/p_priya/deactivate', { headers: { Accept: 'application/json' } });
    assert.equal(r.status(), 409);
    ev(`Grace deactivating Priya: refused, "${msg}"; Priya still Active; direct POST → ${r.status()}.`);
    await h.done(g);
  },
];
module.exports[4] = P4;
