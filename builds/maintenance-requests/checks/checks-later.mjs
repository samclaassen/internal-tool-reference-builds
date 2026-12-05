// Phase 2 to 4 checks. Each returns an evidence string; any failed assertion fails the check.
import fs from 'node:fs';
export default function ({ page, ctx, BASE, rows, signInAs, signOut, moveClockTo, runJob, wo, state, assert }) {
  const browser = ctx.browser();
  // Read the Outbox screen as Nora in a separate browser window, so the main session is untouched.
  async function emails() {
    const c = await browser.newContext({ viewport: { width: 1440, height: 1050 } }); const p = await c.newPage(); p.setDefaultTimeout(20000);
    await p.goto(BASE + '/signin'); await p.selectOption('[data-testid="sign-in-as"]', { label: 'Nora Diaz (admin)' }); await p.click('form[action="/dev/sign-in-as"] button'); await p.waitForURL(/work-orders/);
    await p.goto(BASE + '/outbox');
    const list = await p.locator('[data-testid="email"]').evaluateAll(trs => trs.map(tr => ({ to: tr.children[1].textContent.trim(), subject: tr.querySelector('summary').textContent.trim(), body: tr.querySelector('pre').textContent, status: tr.children[3].textContent.trim() })));
    await c.close(); return list;
  }
  const click = async (sel) => { await page.click(sel); await page.waitForLoadState(); };
  const formIn = (action) => `form[action="${action}"]`;
  async function submitRequest(title, name, email) {
    await page.goto(BASE + '/r/loc_eastside');
    await page.fill('#title', title); await page.fill('#requester_name', name); await page.fill('#requester_email', email);
    await click('form[action="/r"] button'); return (await page.textContent('[data-testid="request-number"]')).trim();
  }
  const text = (sel = 'main') => page.textContent(sel);
  const clock = async () => (await page.textContent('[data-testid="dev-today"]')).trim();

  return {
    2: [
      async () => {
        await signInAs('Raj Patel'); await page.goto(BASE + '/requests');
        const f = page.locator('[data-testid="request"][data-number="REQ-0031"] [data-testid="convert-form"]');
        await f.locator('select[name="priority"]').selectOption({ label: 'Medium (due in 3 days)' }); await f.locator('button').click(); await page.waitForURL(/WO-0105/);
        assert.equal(await text('[data-testid="wo-number"]'), 'WO-0105'); assert.equal(await text('[data-testid="wo-due"]'), 'Sun Oct 18');
        const leo = (await emails()).filter(e => e.to === 'leo@example.com');
        assert.ok(leo.some(e => e.subject === 'REQ-0031 is now work order WO-0105'), JSON.stringify(leo));
        return `Raj converted REQ-0031 (Medium) → WO-0105, due "Sun Oct 18"; outbox to leo@example.com: "REQ-0031 is now work order WO-0105" (logged)`;
      },
      async () => {
        await signOut(); const num = await submitRequest('Walk-in door squeaks', 'Ana Ruiz', 'ana@example.com');
        await signInAs('Raj Patel'); await page.goto(BASE + '/requests');
        const f = page.locator(`[data-testid="request"][data-number="${num}"] [data-testid="decline-form"]`);
        await f.locator('button').click(); await page.waitForLoadState();
        assert.match(await text('[data-testid="action-error"]'), /Give a reason for declining/);
        const direct = await page.request.post(`${BASE}/requests/${num}/decline`, { data: { reason: '' }, headers: { accept: 'application/json' } }); assert.equal(direct.status(), 400);
        await page.locator(`[data-testid="request"][data-number="${num}"] [data-testid="decline-form"] input[name="reason"]`).fill('Hinges are covered by the landlord; we passed it on.');
        await page.locator(`[data-testid="request"][data-number="${num}"] [data-testid="decline-form"] button`).click(); await page.waitForLoadState();
        const e = (await emails()).find(x => x.to === 'ana@example.com' && x.subject === `${num} was declined`);
        assert.ok(e && e.body.includes('Hinges are covered by the landlord'), 'decline email with reason');
        return `${num}: Decline without reason → "Give a reason for declining." (direct POST 400); with reason → email "${num} was declined" containing the reason`;
      },
      async () => {
        await signInAs('Mia Chen'); await wo('WO-0102');
        const row = page.locator('[data-testid="checklist-item"][data-label="Temperature"]');
        await row.locator('input[name="value"]').fill('45'); await row.locator('form').first().locator('button').click(); await page.waitForLoadState();
        const r2 = page.locator('[data-testid="checklist-item"][data-label="Temperature"]');
        assert.match(await r2.textContent(), /45 °F/); assert.match(await r2.textContent(), /Flagged/);
        await click('[data-testid="follow-up"]');
        const num = (await text('[data-testid="wo-number"]')).trim(); const desc = await text('[data-testid="wo-description"]');
        assert.match(desc, /45 °F/); assert.match(desc, /WO-0102/);
        return `Mia entered 45 on WO-0102 Temperature → "Flagged: out of range" + "Create a follow-up work order"; created ${num}: "${desc.trim()}"`;
      },
      async () => {
        await signInAs('Mia Chen'); await wo('WO-0103');
        await click(formIn('/work-orders/WO-0103/resume') + ' button'); assert.equal(await text('[data-testid="wo-status"]'), 'In progress');
        await page.fill(formIn('/work-orders/WO-0103/complete') + ' textarea', 'Replaced the curtain.'); await click(formIn('/work-orders/WO-0103/complete') + ' button');
        assert.equal((await text('[data-testid="action-error"]')).trim(), 'Finish or mark not applicable: Check door seal.'); assert.equal(await text('[data-testid="wo-status"]'), 'In progress');
        const row = page.locator('[data-testid="checklist-item"][data-label="Check door seal"]');
        await row.locator('input[name="na_reason"]').fill('Door seal is on the other side of the machine; checked last week.'); await row.locator('form').nth(1).locator('button').click(); await page.waitForLoadState();
        await page.fill(formIn('/work-orders/WO-0103/complete') + ' textarea', 'Replaced the curtain.'); await click(formIn('/work-orders/WO-0103/complete') + ' button');
        assert.equal(await text('[data-testid="wo-status"]'), 'Done');
        return 'WO-0103 resumed; Complete refused with "Finish or mark not applicable: Check door seal."; after N/A with a reason, completed with note → Done';
      },
      async () => {
        await signInAs('Raj Patel'); await wo('WO-0101');
        await page.fill(formIn('/work-orders/WO-0101/time') + ' input[name="minutes"]', '30'); await click(formIn('/work-orders/WO-0101/time') + ' button');
        await page.fill(formIn('/work-orders/WO-0101/parts') + ' input[name="name"]', 'Gasket'); await page.fill(formIn('/work-orders/WO-0101/parts') + ' input[name="unit_cost"]', '18.50'); await click(formIn('/work-orders/WO-0101/parts') + ' button');
        assert.equal(await text('[data-testid="wo-minutes"]'), '30 minutes'); assert.equal(await text('[data-testid="wo-parts"]'), '$18.50');
        await page.click('a:text-is("Walk-in cooler")'); await page.waitForLoadState();
        const tr = page.locator('[data-testid="asset-history"] tr[data-number="WO-0101"]'); const t = await tr.textContent();
        assert.match(t, /30 min/); assert.match(t, /\$18\.50/);
        return `WO-0101 shows "30 minutes" and "$18.50"; Walk-in cooler history row WO-0101: 30 min, $18.50 (asset totals ${await text('[data-testid="asset-minutes"]')}, ${await text('[data-testid="asset-parts"]')})`;
      },
      async () => {
        await signInAs('Raj Patel'); await wo('WO-0101');
        await page.fill(formIn('/work-orders/WO-0101/complete') + ' textarea', 'Replaced the door gasket; cooler holding 37°F.'); await click(formIn('/work-orders/WO-0101/complete') + ' button');
        assert.equal(await text('[data-testid="wo-status"]'), 'Done');
        const e = (await emails()).find(x => x.to === 'tara@juniperkitchens.example' && x.subject === 'Fixed: Walk-in cooler warm');
        assert.ok(e && e.body.includes('Replaced the door gasket; cooler holding 37°F.'), 'Fixed email with note');
        return 'WO-0101 completed; outbox to tara@juniperkitchens.example: "Fixed: Walk-in cooler warm" with the completion note';
      },
    ],
    3: [
      async () => {
        await signInAs('Nora Diaz'); assert.equal(await clock(), 'Thu Oct 15, 2026');
        await runJob();
        const all = await emails(); const raj = all.filter(e => e.to === 'raj@juniperkitchens.example' && /overdue work order/.test(e.subject)); const mia = all.filter(e => e.to === 'mia@juniperkitchens.example' && /overdue/.test(e.subject));
        assert.equal(raj.length, 1); assert.match(raj[0].body, /WO-0099/); assert.equal(mia.length, 0);
        await runJob(); assert.equal((await emails()).filter(e => /overdue work order/.test(e.subject)).length, 1, 'second run same day sends no second digest');
        const noSecret = await page.request.post(BASE + '/api/jobs/daily'); assert.equal(noSecret.status(), 401);
        const withSecret = await page.request.post(BASE + '/api/jobs/daily', { headers: { 'x-cron-secret': 'test-cron-secret' } }); assert.equal(withSecret.status(), 200);
        return `Job on Thu Oct 15: Raj got "${raj[0].subject}" listing WO-0099; Mia got none; a second run sent no duplicate; POST /api/jobs/daily without CRON_SECRET → 401, with it → 200`;
      },
      async () => {
        await signInAs('Nora Diaz'); await moveClockTo('2027-01-03'); assert.equal(await clock(), 'Sun Jan 3, 2027');
        await runJob();
        await page.goto(BASE + '/work-orders?tab=open');
        const hvac = await rows().evaluateAll(els => els.filter(e => /Change HVAC filters/.test(e.textContent)).map(e => e.dataset.number));
        assert.deepEqual(hvac, ['WO-0099']);
        await wo('WO-0099'); assert.equal((await text('[data-testid="next-due-flag"]')).trim(), 'Next due Jan 10 too');
        return 'Clock → Sun Jan 3, 2027; job ran; only one open "Change HVAC filters" work order (WO-0099), flagged "Next due Jan 10 too"';
      },
      async () => {
        await signInAs('Raj Patel'); await wo('WO-0099');
        await click(formIn('/work-orders/WO-0099/start') + ' button');
        await page.fill(formIn('/work-orders/WO-0099/complete') + ' textarea', 'Swapped all four filters.'); await click(formIn('/work-orders/WO-0099/complete') + ' button');
        assert.equal(await text('[data-testid="wo-status"]'), 'Done');
        await signInAs('Mia Chen'); await wo('WO-0100');
        await click(formIn('/work-orders/WO-0100/start') + ' button');
        for (const label of ['Drain and sanitize', 'Replace water filter']) { await page.locator(`[data-testid="checklist-item"][data-label="${label}"] form`).first().locator('button').click(); await page.waitForLoadState(); }
        const q = page.locator('[data-testid="checklist-item"][data-label="Test ice quality"] form').first(); await q.locator('select').selectOption({ label: 'Pass' }); await q.locator('button').click(); await page.waitForLoadState();
        await page.fill(formIn('/work-orders/WO-0100/complete') + ' textarea', 'Cleaned and sanitized; new filter.'); await click(formIn('/work-orders/WO-0100/complete') + ' button');
        assert.equal(await text('[data-testid="wo-status"]'), 'Done');
        await page.goto(BASE + '/pm');
        const hv = (await page.textContent('[data-testid="schedule"][data-title="Change HVAC filters"] [data-testid="next-due"]')).trim();
        const ice = (await page.textContent('[data-testid="schedule"][data-title="Clean ice machine"] [data-testid="next-due"]')).trim();
        assert.equal(hv, 'Sun Jan 10, 2027'); assert.equal(ice, 'Wed Feb 3, 2027');
        return `Completed WO-0099 (Raj) and WO-0100 (Mia) on Jan 3; Preventive maintenance: Change HVAC filters next due "${hv}", Clean ice machine next due "${ice}"`;
      },
      async () => {
        await signInAs('Nora Diaz'); await moveClockTo('2027-01-08'); assert.equal(await clock(), 'Fri Jan 8, 2027');
        await page.goto(BASE + '/work-orders?tab=open'); const before = await rows().evaluateAll(els => els.map(e => e.dataset.number));
        await runJob();
        await page.goto(BASE + '/work-orders?tab=open'); const after = await rows().evaluateAll(els => els.map(e => ({ n: e.dataset.number, t: e.textContent })));
        const fresh = after.filter(x => !before.includes(x.n));
        assert.equal(fresh.length, 2, JSON.stringify(fresh.map(f => f.n)));
        const hv = fresh.find(x => /Change HVAC filters/.test(x.t)), hood = fresh.find(x => /Hood inspection/.test(x.t));
        assert.ok(hv && /Sun Jan 10/.test(hv.t) && /Raj Patel/.test(hv.t), 'HVAC due Jan 10 Raj'); assert.ok(hood && /Fri Jan 15/.test(hood.t) && /Raj Patel/.test(hood.t), 'Hood due Jan 15 Raj');
        await runJob();
        await page.goto(BASE + '/work-orders?tab=open'); const again = await rows().evaluateAll(els => els.map(e => e.dataset.number));
        assert.equal(again.length, after.length);
        return `Clock → Fri Jan 8, 2027; job created ${hv.n} Change HVAC filters due Sun Jan 10 and ${hood.n} Hood inspection due Fri Jan 15, both Raj Patel; second run: open list still ${again.length} work orders`;
      },
    ],
    4: [
      async () => {
        await signInAs('Nora Diaz'); await page.goto(BASE + '/reports');
        await page.selectOption('[data-testid="report-month"]', { label: 'September 2026' }); await click('form[action="/reports"] button');
        const pct = (await text('[data-testid="pm-compliance"]')).trim(); const card = await page.locator('[data-testid="pm-compliance"]').locator('..').textContent();
        assert.equal(pct, '80%'); assert.match(card, /4 of 5 on time/);
        return `Reports, September 2026: preventive maintenance compliance "${pct}", "4 of 5 on time"`;
      },
      async () => {
        await signInAs('Nora Diaz'); await page.goto(BASE + '/reports');
        const row = page.locator('[data-testid="ttc"] tr[data-number="WO-0104"]'); assert.equal((await row.locator('[data-testid="days"]').textContent()).trim(), '4 days');
        const avg = (await text('[data-testid="avg-ttc"]')).trim();
        const east = (await page.textContent('[data-testid="cost-location"] tr[data-name="Eastside"] [data-testid="cost"]')).trim();
        const down = (await page.textContent('[data-testid="cost-location"] tr[data-name="Downtown"] [data-testid="cost"]')).trim();
        assert.equal(east, '$24.00'); assert.equal(down, '$0');
        return `Average time to complete, last 30 days: ${avg}, table includes WO-0104 at "4 days"; cost by location (October 2026): Eastside ${east}, Downtown ${down}`;
      },
      async () => {
        await signInAs('Nora Diaz'); await page.goto(BASE + '/reports');
        const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="export-wo"]')]);
        const csv = fs.readFileSync(await dl.path(), 'utf8'); const lines = csv.trim().split(/\r?\n/); const head = lines[0].split(',');
        assert.deepEqual(head, ['number', 'title', 'location', 'asset', 'priority', 'assignee', 'status', 'created', 'due', 'completed', 'minutes', 'parts_cost', 'request_number', 'schedule']);
        const nums = lines.slice(1).map(l => l.split(',')[0]);
        const api = await page.request.get(BASE + '/api/work-orders?tab=all').then(r => r.json());
        const expected = api.filter(w => w.created_on >= '2026-10-01' && w.created_on <= '2026-10-31').map(w => w.number).sort();
        assert.deepEqual(nums, expected);
        const w104 = lines.find(l => l.startsWith('WO-0104,')).split(','); assert.equal(w104[10], '50'); assert.equal(w104[11], '24.00');
        await signInAs('Mia Chen');
        const r = await page.request.get(BASE + dl.url().replace(/^.*?\/reports/, '/reports')); assert.equal(r.status(), 403);
        const ui = await page.goto(BASE + '/reports'); assert.equal(ui.status(), 403);
        return `Nora downloaded ${dl.suggestedFilename()}: ${nums.length} rows (${nums.join(', ')}) = every work order created in October; WO-0104 minutes 50, parts_cost 24.00; as Mia the export URL and /reports → 403`;
      },
    ],
  };
}
