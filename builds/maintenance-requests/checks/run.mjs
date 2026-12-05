// Acceptance checks for the Maintenance Requests blueprint. Usage: node run.mjs 1 [2 3 4] [--out file.json]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const BASE = process.env.BASE || 'http://localhost:4101';
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? args[outIdx + 1] : null;
const phases = args.filter((a, i) => /^\d$/.test(a) && (outIdx < 0 || i !== outIdx + 1)).map(Number);
const spec = fs.readFileSync(new URL('../spec.md', import.meta.url), 'utf8');
const specChecks = {}; let cur = 0;
for (const line of spec.split('\n')) { const m = line.match(/^### Phase (\d)/); if (m) cur = +m[1]; if (line.startsWith('- [ ] ')) (specChecks[cur] ||= []).push(line.slice(6)); }

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
const page = await ctx.newPage(); page.setDefaultTimeout(20000);
const rows = (p = page) => p.locator('[data-testid="wo-row"]');
async function reset() { await page.goto(BASE + '/signin'); await page.click('[data-testid="reset-seed"]'); await page.waitForURL(/signin/); }
async function signInAs(name) { await page.goto(BASE + '/signin'); const opt = page.locator('[data-testid="sign-in-as"] option', { hasText: name }); await page.selectOption('[data-testid="sign-in-as"]', { label: (await opt.textContent()).trim() }); await page.click('[data-testid="dev-bar"] form[action="/dev/sign-in-as"] button'); await page.waitForURL(/work-orders/); }
async function signOut() { await ctx.clearCookies(); }
async function moveClockTo(ymd) { await page.fill('[data-testid="clock-to"]', ymd); await page.click('form[action="/dev/clock"] button'); await page.waitForLoadState(); }
async function runJob() { await page.click('[data-testid="run-job"]'); await page.waitForLoadState(); }
async function wo(n) { await page.goto(`${BASE}/work-orders/${n}`); }
async function act(label) { await page.click(`[data-testid="actions"] button:text-is("${label}")`); await page.waitForLoadState(); }
async function outbox() { return page.request.get(BASE + '/api/outbox').then(r => r.json()); }
const state = {};

const CHECKS = {
  1: [
    async () => {
      await signInAs('Nora Diaz');
      await page.goto(BASE + '/work-orders?tab=open');
      const nums = await rows().evaluateAll(els => els.map(e => e.dataset.number));
      assert.equal(nums[0], 'WO-0099'); assert.equal(nums[1], 'WO-0101');
      const first = rows().nth(0); assert.match(await first.textContent(), /Overdue by 5 days/);
      const second = rows().nth(1); assert.match(await second.textContent(), /High/); assert.match(await second.textContent(), /Today/);
      await page.click('[data-testid="tab-done"]');
      assert.ok((await rows().evaluateAll(els => els.map(e => e.dataset.number))).includes('WO-0104'));
      return `Open tab order ${nums.join(', ')}; WO-0099 "Overdue by 5 days", WO-0101 High due Today; Done tab lists WO-0104`;
    },
    async () => {
      await page.goto(BASE + '/assets/labels');
      const href = await page.locator('[data-testid="qr-link"][data-asset="Ice machine"]').getAttribute('href');
      await signOut();
      await page.goto(BASE + href);
      assert.equal(await page.locator('#location_id option:checked').textContent(), 'Downtown');
      assert.match(await page.locator('#asset_id option:checked').textContent(), /^Ice machine/);
      await page.fill('#title', 'Leaking onto the floor'); await page.fill('#requester_name', 'Sam Cook'); await page.fill('#requester_email', 'cook@juniperkitchens.example');
      await page.click('form[action="/r"] button');
      assert.equal(await page.textContent('[data-testid="request-number"]'), 'REQ-0032');
      state.statusLink = await page.getAttribute('[data-testid="status-link"]', 'href');
      assert.match(state.statusLink, /^\/s\/[A-Za-z0-9_-]{20,}$/);
      return `Signed out, ${href} prefilled Downtown / Ice machine; submitted → REQ-0032 with status link ${state.statusLink.slice(0, 10)}…`;
    },
    async () => {
      await page.goto(BASE + state.statusLink);
      const text = await page.textContent('main');
      assert.match(text, /REQ-0032: Leaking onto the floor/); assert.doesNotMatch(text, /REQ-0031|REQ-0030|Mop sink|Walk-in cooler warm/);
      const r = await page.goto(BASE + '/s/wrongtoken123456789');
      assert.equal(r.status(), 404); assert.match(await page.textContent('main'), /Request not found\./);
      return 'Status page shows only REQ-0032; wrong token → 404 "Request not found."';
    },
    async () => {
      await signOut();
      await page.goto(BASE + '/work-orders/WO-0101'); assert.match(page.url(), /\/signin\?next=/); assert.match(await page.textContent('main'), /Sign in/);
      await page.goto(BASE + '/requests'); assert.match(page.url(), /\/signin\?next=/);
      const a = await page.request.get(BASE + '/api/work-orders/WO-0101'); assert.equal(a.status(), 401);
      const b = await page.request.get(BASE + '/api/requests'); assert.equal(b.status(), 401);
      const c = await page.request.get(BASE + '/work-orders/WO-0101', { maxRedirects: 0, headers: { accept: 'application/json' } }); assert.equal(c.status(), 401);
      return 'Signed out: /work-orders/WO-0101 and /requests redirect to /signin; GET /api/work-orders/WO-0101, GET /api/requests and a JSON GET of the work order → 401';
    },
  ],
};
const extra = new URL('./checks-later.mjs', import.meta.url);
if (fs.existsSync(extra)) Object.assign(CHECKS, (await import(extra)).default({ page, ctx, BASE, rows, reset, signInAs, signOut, moveClockTo, runJob, wo, act, outbox, state, assert }));

const run = { startedAt: new Date().toISOString(), finishedAt: null, phases: phases.length, passed: 0, total: 0, items: [] };
for (const ph of phases) {
  await reset();
  const list = CHECKS[ph] || []; const texts = specChecks[ph];
  for (let i = 0; i < texts.length; i++) {
    const item = { phase: ph, text: texts[i], status: 'fail', evidence: '' };
    try { if (!list[i]) throw new Error('no script'); item.evidence = await list[i](); item.status = 'pass'; run.passed++; }
    catch (e) { item.evidence = String(e.message || e).split('\n').slice(0, 4).join(' '); }
    run.total++; run.items.push(item);
    console.log(`${item.status === 'pass' ? 'PASS' : 'FAIL'} P${ph}.${i + 1} ${texts[i].slice(0, 70)}\n     ${item.evidence}`);
  }
}
run.finishedAt = new Date().toISOString();
console.log(`${run.passed}/${run.total}`);
if (out) fs.writeFileSync(out, JSON.stringify(run, null, 2));
await browser.close();
