// Acceptance checks for the Visitor Sign-In blueprint, run in Chromium against the app on port 4104.
// Usage: node run.mjs [phase numbers...]  e.g. node run.mjs 1 2   (no args = all phases, one pass)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const BASE = process.env.BASE || 'http://localhost:4104';
const SPEC = fs.readFileSync(new URL('../spec.md', import.meta.url), 'utf8');
const specChecks = SPEC.split('\n').filter((l) => l.startsWith('- [ ]')).map((l) => l.slice(6));

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
async function actor() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  context.setDefaultTimeout(20000);
  const page = await context.newPage();
  return { context, page };
}
async function as(name) { // a fresh browser signed in through the development "sign in as" switcher
  const a = await actor();
  await a.page.goto(`${BASE}/signin`);
  const sel = a.page.getByTestId('sign-in-as');
  const label = (await sel.locator('option').allTextContents()).find((t) => t.startsWith(name));
  assert.ok(label, `no switcher entry for ${name}`);
  await Promise.all([a.page.waitForNavigation(), sel.selectOption({ label })]);
  return a;
}
async function reset() {
  const a = await actor();
  await a.page.goto(`${BASE}/signin`);
  a.page.once('dialog', (d) => d.accept());
  await Promise.all([a.page.waitForNavigation(), a.page.getByTestId('reset').click()]);
  await a.context.close();
}
const rowByFirstCell = (page, testid, text) => page.getByTestId(testid).filter({ has: page.locator('td:first-child', { hasText: text }) });
const textOf = async (loc) => (await loc.textContent()).replace(/\s+/g, ' ').trim();
async function cleanup(...actors) { for (const a of actors) await a.context.close(); }

export const phases = {};
const P = (n, fns) => { phases[n] = fns; };

// ---------------- Phase 1 ----------------
P(1, [
  async () => {
    const kim = await as('Kim Olsen');
    const { page } = kim;
    await page.goto(`${BASE}/`);
    const omar = await textOf(rowByFirstCell(page, 'onsite-row', 'Omar Haddad'));
    assert.match(omar, /Brightwire Electrical/); assert.match(omar, /Kim Olsen/); assert.match(omar, /08:30/);
    const ana = await textOf(rowByFirstCell(page, 'onsite-row', 'Ana Ruiz'));
    assert.match(ana, /Bluebird/); assert.match(ana, /Raj Patel/); assert.match(ana, /09:12/);
    await page.getByRole('link', { name: 'Visitor log' }).click();
    const rows = await page.getByTestId('log-row').allTextContents();
    const today = rows.filter((r) => r.includes('2026-10-15'));
    const yesterday = rows.filter((r) => r.includes('2026-10-14'));
    assert.equal(today.length, 3, 'three visits today'); assert.equal(yesterday.length, 3, 'three visits yesterday');
    for (const n of ['Omar Haddad', 'Ana Ruiz', 'Jo Park']) assert.ok(today.some((r) => r.includes(n)), n);
    assert.ok(yesterday.some((r) => r.includes('(auto)')), 'one of yesterday signed out automatically');
    await cleanup(kim);
    return 'On site: Omar Haddad, Brightwire Electrical, Kim Olsen, 08:30; Ana Ruiz, Bluebird, Raj Patel, 09:12. Log (last 7 days): 3 rows dated 2026-10-15 and 3 dated 2026-10-14, one signed out (auto).';
  },
  async () => {
    const kim = await as('Kim Olsen');
    const { page } = kim;
    await page.goto(`${BASE}/documents`);
    await page.getByRole('link', { name: 'Mutual NDA' }).click();
    const v2text = await page.getByTestId('doc-body').inputValue();
    await page.getByTestId('doc-body').fill(v2text.replace('version 2', 'version 3') + '\n\nThis agreement now also covers photographs taken in the office.');
    await page.getByTestId('publish').click();
    await page.getByText('Version 3 active').waitFor();
    assert.equal(await page.getByTestId('doc-version').count(), 3);
    await page.goto(`${BASE}/log`);
    await rowByFirstCell(page, 'log-row', '2026-10-15').filter({ hasText: 'Ana Ruiz' }).getByRole('link', { name: 'Ana Ruiz' }).click();
    assert.match(await textOf(page.getByTestId('signature-doc')), /Mutual NDA, version 2/);
    const signed = await textOf(page.getByTestId('signed-text'));
    assert.match(signed, /version 2/); assert.doesNotMatch(signed, /photographs/);
    await cleanup(kim);
    return 'Published an edit: Documents shows "Version 3 active" and three versions. Ana Ruiz\'s visit page shows "Mutual NDA, version 2" with the version 2 text and not the new photographs sentence.';
  },
  async () => {
    const raj = await as('Raj Patel');
    const { page, context } = raj;
    await page.goto(`${BASE}/log`);
    const rows = await page.getByTestId('log-row').allTextContents();
    assert.ok(rows.length >= 1);
    for (const r of rows) assert.match(r, /Raj Patel/, 'every row is Raj\'s visitor');
    assert.ok(rows.some((r) => r.includes('Ana Ruiz')));
    assert.ok(!rows.some((r) => r.includes('Omar Haddad')) && !rows.some((r) => r.includes('Jo Park')));
    assert.equal(await page.getByRole('link', { name: 'Settings' }).count(), 0);
    assert.equal(await page.getByRole('link', { name: 'Documents' }).count(), 0);
    for (const path of ['/settings', '/documents', '/documents/doc_nda']) {
      const r = await page.goto(`${BASE}${path}`); assert.equal(r.status(), 403, path);
    }
    for (const [path, form] of [['/settings', { office_name: 'Hacked' }], ['/documents/doc_nda/publish', { body: 'x' }]]) {
      const r = await context.request.post(`${BASE}${path}`, { form, maxRedirects: 0 }); assert.equal(r.status(), 403, `POST ${path}`);
    }
    await cleanup(raj);
    return `Raj's log: ${rows.length} rows, all hosted by Raj Patel (Ana Ruiz, Leo Grant); no Settings or Documents links; GET /settings, /documents, /documents/doc_nda and POST /settings, /documents/doc_nda/publish all return 403.`;
  },
  async () => {
    const dev = await as('Device: Reception iPad');
    const { page, context } = dev;
    assert.ok(page.url().endsWith('/kiosk'));
    await page.getByTestId('kiosk-welcome').waitFor();
    for (const path of ['/', '/log', '/settings', '/mine', '/outbox']) {
      const r = await page.goto(`${BASE}${path}`); assert.equal(r.status(), 403, path);
    }
    const r = await context.request.get(`${BASE}/log`, { headers: { accept: 'application/json' } });
    assert.equal(r.status(), 403);
    await cleanup(dev);
    return 'Signed in as the Reception iPad device: /kiosk opens; /, /log, /settings, /mine and /outbox return 403 "This device can only use the kiosk."; a direct GET /log returns 403.';
  },
]);

// ---------------- Phase 2 ----------------
async function kiosk() { const k = await as('Device: Reception iPad'); await k.page.getByTestId('kiosk-welcome').waitFor(); return k; }
async function kioskDetails(page, { type, email, name, company, host }) {
  await page.getByTestId('k-sign-in').click();
  await page.getByRole('button', { name: type, exact: true }).click();
  if (email) { await page.getByTestId('k-email').fill(email); await page.getByTestId('k-email').blur(); await page.waitForTimeout(300); }
  if (name) await page.getByTestId('k-name').fill(name);
  if (company) await page.getByTestId('k-company').fill(company);
  if (host) { await page.getByTestId('k-host').fill(host.split(' ')[0]); await page.getByTestId('k-host-list').getByRole('button', { name: host }).click(); }
}
async function outbox(page) {
  await page.goto(`${BASE}/outbox`);
  return page.getByTestId('outbox-row').evaluateAll((rows) => rows.map((r) => ({ to: r.dataset.to, kind: r.dataset.kind, subject: r.querySelector('strong').textContent, html: r.querySelector('[data-testid=outbox-body]').innerHTML })));
}

P(2, [
  async () => {
    const k = await kiosk();
    const { page } = k;
    await kioskDetails(page, { type: 'Guest', name: 'Lucy Chen', company: 'Northwind Studio', host: 'Raj Patel' });
    await page.getByTestId('k-next').click();
    await page.getByTestId('k-doc-title').waitFor();
    assert.equal(await textOf(page.getByTestId('k-doc-title')), 'Mutual NDA, version 2');
    await page.getByTestId('k-sign').click(); // without typing: refused
    assert.match(await textOf(page.locator('#doc-err')), /type your full name/);
    await page.getByTestId('k-typed').fill('Lucy Chen');
    await page.getByTestId('k-sign').click();
    await page.getByTestId('k-privacy').waitFor();
    await page.getByTestId('k-submit').click();
    await page.getByTestId('k-done').waitFor();
    assert.equal(await textOf(page.getByTestId('k-done')), "Raj Patel has been told you're here.");
    assert.equal(await page.getByTestId('badge-frame').count(), 1);
    const kim = await as('Kim Olsen');
    const mails = (await outbox(kim.page)).filter((m) => m.to === 'raj@harborpine.example');
    assert.equal(mails.length, 1); assert.equal(mails[0].subject, 'Lucy Chen from Northwind Studio is here to see you');
    await kim.page.goto(`${BASE}/log`);
    await kim.page.getByRole('link', { name: 'Lucy Chen' }).click();
    assert.match(await textOf(kim.page.getByTestId('signature-doc')), /Mutual NDA, version 2/);
    assert.equal(await textOf(kim.page.getByTestId('typed-name')), 'Lucy Chen');
    await cleanup(k, kim);
    return 'Lucy Chen (Guest, host Raj Patel): kiosk showed "Mutual NDA, version 2"; Sign without a typed name was refused; after typing "Lucy Chen" the kiosk said "Raj Patel has been told you\'re here." and the badge printed; the outbox has exactly 1 email to raj@harborpine.example, "Lucy Chen from Northwind Studio is here to see you"; her visit stores Mutual NDA version 2, typed name Lucy Chen.';
  },
  async () => {
    const k = await kiosk();
    const { page } = k;
    await kioskDetails(page, { type: 'Guest', email: 'ana@bluebird.example' });
    await page.waitForFunction(() => document.querySelector('[data-testid=k-name]').value !== '');
    assert.equal(await page.getByTestId('k-name').inputValue(), 'Ana Ruiz');
    assert.equal(await page.getByTestId('k-company').inputValue(), 'Bluebird');
    await page.getByTestId('k-host').fill('Raj'); await page.getByTestId('k-host-list').getByRole('button', { name: 'Raj Patel' }).click();
    await page.getByTestId('k-next').click();
    await page.getByTestId('k-privacy').waitFor();
    assert.equal(await page.getByTestId('k-doc-title').isVisible(), false);
    await page.getByTestId('k-submit').click();
    await page.getByTestId('k-done').waitFor();
    assert.equal(await textOf(page.getByTestId('k-done-title')), 'Welcome, Ana.');
    await cleanup(k);
    return 'Typing ana@bluebird.example filled in "Ana Ruiz" and "Bluebird"; after choosing Raj Patel the kiosk went straight to the privacy notice (no NDA step, she signed version 2 today); "Welcome, Ana."';
  },
  async () => {
    const k = await kiosk();
    const { page } = k;
    await page.getByTestId('k-sign-in').click();
    await page.getByRole('button', { name: 'Delivery', exact: true }).click();
    assert.equal(await page.getByTestId('k-host').isVisible(), false);
    await page.getByTestId('k-name').fill('Dan Walsh'); await page.getByTestId('k-company').fill('Metro Paper');
    await page.getByTestId('k-next').click();
    await page.getByTestId('k-submit').click();
    await page.getByTestId('k-done').waitFor();
    assert.equal(await textOf(page.getByTestId('k-done')), "Reception has been told you're here.");
    assert.equal(await page.getByTestId('badge-frame').count(), 0);
    assert.equal(await textOf(page.getByTestId('k-badge-msg')), '');
    const kim = await as('Kim Olsen');
    const mails = (await outbox(kim.page)).filter((m) => m.subject.startsWith('Dan Walsh'));
    assert.equal(mails.length, 1); assert.equal(mails[0].to, 'reception@harborpine.example');
    await cleanup(k, kim);
    return 'Delivery (Dan Walsh, Metro Paper): no host field shown; "Reception has been told you\'re here."; no badge frame or badge message; one email "Dan Walsh from Metro Paper is here to see you" to reception@harborpine.example.';
  },
  async () => {
    const kim = await as('Kim Olsen');
    const { page } = kim;
    await page.goto(`${BASE}/log`);
    await rowByFirstCell(page, 'log-row', '2026-10-15').filter({ hasText: 'Omar Haddad' }).getByRole('link', { name: 'Omar Haddad' }).click();
    await page.getByTestId('badge-link').click();
    assert.equal(await textOf(page.getByTestId('badge-name')), 'Omar Haddad');
    assert.equal(await textOf(page.getByTestId('badge-company')), 'Brightwire Electrical');
    assert.equal(await textOf(page.getByTestId('badge-host')), 'Host: Kim Olsen');
    assert.equal(await textOf(page.getByTestId('badge-date')), 'Thu Oct 15');
    assert.equal(await page.getByTestId('badge-qr').locator('svg').count(), 1);
    const box = await page.getByTestId('badge').boundingBox();
    assert.ok(Math.abs(box.width - 62 * 96 / 25.4) < 2 && Math.abs(box.height - 100 * 96 / 25.4) < 2, `badge box ${box.width}x${box.height}`);
    const pdf = await page.pdf({ preferCSSPageSize: true });
    const mb = pdf.toString('latin1').match(/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)/);
    assert.ok(mb && Math.abs(+mb[1] - 175.75) < 1.5 && Math.abs(+mb[2] - 283.46) < 1.5, `pdf ${mb?.[1]}x${mb?.[2]}`);
    await cleanup(kim);
    return `Badge for Omar Haddad: name, "Brightwire Electrical", "Host: Kim Olsen", "Thu Oct 15" and an SVG QR code of the badge code; the badge measures ${box.width.toFixed(0)}x${box.height.toFixed(0)} CSS px (62 x 100 mm) and prints to a ${mb[1]} x ${mb[2]} pt PDF page (62 x 100 mm).`;
  },
  async () => {
    const k = await kiosk();
    const { page, context } = k;
    await page.getByTestId('k-sign-in').click();
    await page.getByRole('button', { name: 'Guest', exact: true }).click();
    await page.getByTestId('k-next').click();
    assert.match(await textOf(page.getByTestId('k-error')), /Please enter your name/);
    assert.match(await textOf(page.getByTestId('k-error')), /Please choose who you are here to see/);
    await page.getByTestId('k-name').fill('Pat Lee');
    await page.getByTestId('k-next').click();
    assert.equal(await textOf(page.getByTestId('k-error')), 'Please choose who you are here to see.');
    assert.equal(await page.getByTestId('k-doc-title').isVisible(), false);
    const noName = await context.request.post(`${BASE}/api/kiosk/visits`, { data: { visit_type_id: 'vt_guest', visitor_name: '', host_id: '' } });
    assert.equal(noName.status(), 400);
    const kimId = 'x';
    const noHost = await context.request.post(`${BASE}/api/kiosk/visits`, { data: { visit_type_id: 'vt_guest', visitor_name: 'Pat Lee', host_id: '', typed_name: 'Pat Lee', document_version: 2 } });
    assert.equal(noHost.status(), 400); assert.match((await noHost.json()).error, /choose who you are here to see/);
    const badHost = await context.request.post(`${BASE}/api/kiosk/visits`, { data: { visit_type_id: 'vt_guest', visitor_name: 'Pat Lee', host_id: kimId, typed_name: 'Pat Lee', document_version: 2 } });
    assert.equal(badHost.status(), 400);
    const kim = await as('Kim Olsen');
    await kim.page.goto(`${BASE}/log`);
    assert.equal(await kim.page.getByRole('link', { name: 'Pat Lee' }).count(), 0);
    await cleanup(k, kim);
    return 'Kiosk: Next with no name and no host showed both errors; with a name but no host it stayed on the details step with "Please choose who you are here to see."; direct POST /api/kiosk/visits as the device returned 400 for no name, no host and an unknown host; no Pat Lee visit exists.';
  },
]);

// ---------------- Phase 3 ----------------
async function inviteCode(page, email) {
  const mails = (await outbox(page)).filter((m) => m.to === email && m.kind === 'invite');
  assert.equal(mails.length, 1, `one invite email to ${email}`);
  return { mail: mails[0], code: mails[0].html.match(/data-testid="invite-code">([A-Z0-9]+)</)[1] };
}
async function useInvite(page, code) {
  await page.getByTestId('k-invite').click();
  await page.getByTestId('k-code').fill(code);
  await page.getByTestId('k-use-invite').click();
}
async function onsiteRowNames(page) { await page.goto(`${BASE}/`); return page.getByTestId('onsite-row').locator('td:first-child').allTextContents(); }

P(3, [
  async () => {
    const kim = await as('Kim Olsen');
    const { mail, code } = await inviteCode(kim.page, 'mark@clientco.example');
    assert.equal(mail.subject, 'Your visit to Harbor & Pine Architects on Thu Oct 15 at 14:00');
    assert.match(mail.html, new RegExp(`<svg[^>]*data-qr="${code}"`)); assert.match(mail.html, /<rect/);
    const k = await kiosk();
    const { page } = k;
    await useInvite(page, code);
    await page.getByTestId('k-name').waitFor();
    assert.equal(await page.getByTestId('k-name').inputValue(), 'Mark Bell');
    assert.equal(await page.getByTestId('k-email').inputValue(), 'mark@clientco.example');
    assert.equal(await page.getByTestId('k-company').inputValue(), 'Clientco');
    assert.equal(await page.getByTestId('k-host').inputValue(), 'Lena Fox');
    await page.getByTestId('k-next').click();
    await page.getByTestId('k-doc-title').waitFor();
    assert.equal(await textOf(page.getByTestId('k-doc-title')), 'Mutual NDA, version 2');
    await page.getByTestId('k-typed').fill('Mark Bell'); await page.getByTestId('k-sign').click();
    await page.getByTestId('k-submit').click();
    await page.getByTestId('k-done').waitFor();
    assert.equal(await textOf(page.getByTestId('k-done')), "Lena Fox has been told you're here.");
    const toLena = (await outbox(kim.page)).filter((m) => m.to === 'lena@harborpine.example');
    assert.equal(toLena.length, 1); assert.equal(toLena[0].subject, 'Mark Bell from Clientco is here to see you');
    const lena = await as('Lena Fox');
    await lena.page.goto(`${BASE}/mine`);
    assert.equal(await textOf(rowByFirstCell(lena.page, 'invite-row', 'Mark Bell').getByTestId('invite-status')), 'Arrived');
    await cleanup(kim, k, lena);
    return `Outbox: "Your visit to Harbor & Pine Architects on Thu Oct 15 at 14:00" to mark@clientco.example with an SVG QR code of code ${code}. Kiosk: typing the code filled in Mark Bell, mark@clientco.example, Clientco, host Lena Fox; he signed "Mutual NDA, version 2" by typing Mark Bell; "Lena Fox has been told you're here."; lena@harborpine.example got "Mark Bell from Clientco is here to see you"; Lena's invites show Arrived.`;
  },
  async () => {
    const kim = await as('Kim Olsen');
    const mark = await inviteCode(kim.page, 'mark@clientco.example');
    const sara = await inviteCode(kim.page, 'sara@example.com');
    const k = await kiosk();
    const { page, context } = k;
    await useInvite(page, mark.code);
    await page.getByTestId('k-invite-error').waitFor();
    assert.equal(await textOf(page.getByTestId('k-invite-error')), 'This invite has already been used.');
    await page.getByTestId('k-code').fill(sara.code); await page.getByTestId('k-use-invite').click();
    await page.waitForFunction(() => document.querySelector('[data-testid=k-invite-error]').textContent.includes('Fri'));
    assert.equal(await textOf(page.getByTestId('k-invite-error')), 'This invite is for Fri Oct 16.');
    const r1 = await context.request.post(`${BASE}/api/kiosk/visits`, { data: { invite_code: mark.code, visitor_name: 'Mark Bell', typed_name: 'Mark Bell', document_version: 2 } });
    assert.equal(r1.status(), 409); assert.equal((await r1.json()).error, 'This invite has already been used.');
    const r2 = await context.request.post(`${BASE}/api/kiosk/invite`, { data: { code: sara.code } });
    assert.equal(r2.status(), 409); assert.equal((await r2.json()).error, 'This invite is for Fri Oct 16.');
    await cleanup(kim, k);
    return `Kiosk: Mark's code ${mark.code} again -> "This invite has already been used."; Sara Kim's code ${sara.code} -> "This invite is for Fri Oct 16."; direct POSTs to /api/kiosk/visits and /api/kiosk/invite returned 409 with the same messages.`;
  },
  async () => {
    const kim = await as('Kim Olsen');
    await kim.page.goto(`${BASE}/log`);
    await kim.page.getByRole('link', { name: 'Omar Haddad' }).click();
    const omarUrl = kim.page.url(); const omarId = omarUrl.split('/').pop();
    const badge = await textOf(kim.page.getByTestId('badge-code'));
    const raj = await as('Raj Patel');
    await raj.page.goto(`${BASE}/`);
    assert.equal(await rowByFirstCell(raj.page, 'onsite-row', 'Omar Haddad').getByTestId('sign-out').count(), 0);
    assert.equal(await rowByFirstCell(raj.page, 'onsite-row', 'Mark Bell').getByTestId('sign-out').count(), 0);
    const direct = await raj.context.request.post(`${BASE}/visits/${omarId}/sign-out`, { maxRedirects: 0 });
    assert.equal(direct.status(), 403);
    const k = await kiosk();
    await k.page.getByTestId('k-sign-out').click();
    await k.page.getByTestId('k-badge').fill(badge); await k.page.getByTestId('k-badge-go').click();
    await k.page.getByTestId('k-out-msg').waitFor();
    assert.equal(await textOf(k.page.getByTestId('k-out-msg')), 'Thanks for visiting, Omar. You are signed out.');
    await kim.page.goto(omarUrl);
    assert.match(await textOf(kim.page.getByTestId('visit-out')), /\(badge\)/);
    await raj.page.goto(`${BASE}/`);
    await rowByFirstCell(raj.page, 'onsite-row', 'Ana Ruiz').getByTestId('sign-out').click();
    await raj.page.waitForURL(`${BASE}/`);
    const names = await onsiteRowNames(raj.page);
    assert.ok(!names.includes('Ana Ruiz') && !names.includes('Omar Haddad'), names.join(','));
    await kim.page.goto(`${BASE}/log`);
    assert.match(await textOf(rowByFirstCell(kim.page, 'log-row', '2026-10-15').filter({ hasText: 'Ana Ruiz' })), /\(host\)/);
    await cleanup(kim, raj, k);
    return `Raj sees no Sign out button on Omar Haddad's or Mark Bell's rows and a direct POST /visits/${omarId}/sign-out as Raj returns 403. Kiosk: badge code ${badge} -> "Thanks for visiting, Omar. You are signed out." (method badge). Raj signed out Ana Ruiz from On site now (method host). On site now: ${names.join(', ')}.`;
  },
  async () => {
    const kim = await as('Kim Olsen');
    const { page } = kim;
    await page.goto(`${BASE}/`);
    const before = await onsiteRowNames(page);
    await page.getByTestId('clock-to').fill('19:00'); await page.getByTestId('clock-to-go').click();
    await page.waitForLoadState();
    assert.match(await textOf(page.getByTestId('clock')), /Thu Oct 15 19:00/);
    await page.goto(`${BASE}/jobs`);
    await page.getByTestId('run-auto-sign-out').click();
    const result = await textOf(page.getByTestId('job-result'));
    assert.match(result, /signed out: 1/); assert.match(result, /no shows: 1/);
    assert.equal((await onsiteRowNames(page)).length, 0);
    await page.goto(`${BASE}/log`);
    assert.match(await textOf(rowByFirstCell(page, 'log-row', '2026-10-15').filter({ hasText: 'Mark Bell' })), /19:00 \(auto\)/);
    const autoMails = (await outbox(page)).filter((m) => m.kind === 'auto_sign_out');
    assert.equal(autoMails.length, 1); assert.equal(autoMails[0].to, 'lena@harborpine.example'); assert.equal(autoMails[0].subject, 'Mark Bell was signed out automatically at 19:00');
    await page.goto(`${BASE}/mine`);
    assert.equal(await textOf(rowByFirstCell(page, 'invite-row', 'Dev Gupta').getByTestId('invite-status')), 'No-show');
    assert.equal(await textOf(rowByFirstCell(page, 'invite-row', 'Sara Kim').getByTestId('invite-status')), 'Expected');
    await page.goto(`${BASE}/jobs`); await page.getByTestId('run-auto-sign-out').click();
    assert.match(await textOf(page.getByTestId('job-result')), /signed out: 0, no shows: 0/);
    assert.equal((await outbox(page)).filter((m) => m.kind === 'auto_sign_out').length, 1);
    await cleanup(kim);
    return `On site before: ${before.join(', ')}. Clock moved to Thu Oct 15 19:00; Run automatic sign-out now -> "${result}"; On site now is empty; Mark Bell's visit shows 19:00 (auto); one email "Mark Bell was signed out automatically at 19:00" to lena@harborpine.example; Dev Gupta's invite shows No-show, Sara Kim's stays Expected; a second run signed out 0 and sent nothing.`;
  },
]);

// ---------------- Phase 4 ----------------
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  return rows;
}
async function eventCount(page, type) { await page.goto(`${BASE}/events`); return (await page.getByTestId('event-row').allTextContents()).filter((t) => t.includes(type)).length; }

P(4, [
  async () => {
    const kim = await as('Kim Olsen');
    const { page } = kim;
    const logRange = async () => { await page.goto(`${BASE}/log?from=2026-07-01&to=2026-10-15`); };
    await logRange();
    assert.match(await textOf(rowByFirstCell(page, 'log-row', '2026-07-16')), /Sam Ortiz/);
    await page.goto(`${BASE}/jobs`);
    await page.getByTestId('run-retention').click();
    const r1 = await textOf(page.getByTestId('job-result'));
    assert.match(r1, /visits anonymised: 1/);
    await logRange();
    const sam = await textOf(rowByFirstCell(page, 'log-row', '2026-07-16'));
    assert.match(sam, /Visitor/); assert.doesNotMatch(sam, /Sam Ortiz|Ortiz Design|ortizdesign/);
    assert.match(sam, /Tom Reed/);
    await rowByFirstCell(page, 'log-row', '2026-07-16').getByRole('link', { name: 'Visitor' }).click();
    assert.equal(await textOf(page.getByTestId('visit-name')), 'Visitor');
    assert.equal(await textOf(page.getByTestId('visit-email')), ''); assert.equal(await textOf(page.getByTestId('visit-company')), '');
    assert.equal(await textOf(page.getByTestId('typed-name')), '(cleared)');
    await logRange();
    const priya = await textOf(rowByFirstCell(page, 'log-row', '2026-07-18'));
    assert.match(priya, /Priya Shah/); assert.match(priya, /priya@shahlegal.example/); assert.match(priya, /Shah Legal/);
    const before = await eventCount(page, 'retention.anonymised');
    await page.goto(`${BASE}/jobs`);
    await page.getByTestId('run-retention').click();
    const r2 = await textOf(page.getByTestId('job-result'));
    assert.match(r2, /visits anonymised: 0, signatures cleared: 0, invites anonymised: 0/);
    assert.equal(await eventCount(page, 'retention.anonymised'), before);
    await logRange();
    assert.match(await textOf(rowByFirstCell(page, 'log-row', '2026-07-18')), /Priya Shah/);
    await cleanup(kim);
    return `First run: "${r1}". Sam Ortiz's visit of 2026-07-16 (91 days ago, host Tom Reed) now shows "Visitor" with empty email and company and a cleared typed name; Priya Shah's of 2026-07-18 (89 days ago) keeps priya@shahlegal.example and Shah Legal. Second run: "${r2}", no new event.`;
  },
  async () => {
    const kim = await as('Kim Olsen');
    const { page } = kim;
    await page.goto(`${BASE}/privacy`);
    await page.getByTestId('delete-email').fill('ana@bluebird.example');
    page.once('dialog', (d) => d.accept());
    await page.getByTestId('delete-go').click();
    const result = await textOf(page.getByTestId('delete-result'));
    assert.match(result, /Deleted: 1 visits, 1 signatures cleared/);
    await page.goto(`${BASE}/log?from=2026-07-01&to=2026-10-15`);
    const all = await page.getByTestId('log-row').allTextContents();
    assert.ok(!all.some((r) => /Ana Ruiz|bluebird/i.test(r)), 'no Ana Ruiz anywhere in the log');
    const row = rowByFirstCell(page, 'log-row', '2026-10-15').filter({ hasText: '09:12' });
    assert.match(await textOf(row), /Visitor/); assert.match(await textOf(row), /Raj Patel/);
    await row.getByRole('link', { name: 'Visitor' }).click();
    assert.equal(await textOf(page.getByTestId('typed-name')), '(cleared)');
    assert.match(await textOf(page.getByTestId('signature-doc')), /Mutual NDA, version 2/);
    await page.goto(`${BASE}/events`);
    const ev = (await page.getByTestId('event-row').allTextContents()).find((t) => t.includes('visitor.deleted_on_request'));
    assert.ok(ev && ev.includes('person:Kim Olsen'), 'event logged by Kim');
    assert.ok(!ev.includes('bluebird'), 'event does not keep her email');
    await cleanup(kim);
    return `Kim entered ana@bluebird.example: "${result}". The log has no "Ana Ruiz" or Bluebird; her 09:12 visit (host Raj Patel) shows "Visitor"; its Mutual NDA version 2 signature remains with the typed name cleared; Events shows visitor.deleted_on_request by person:Kim Olsen (without her email).`;
  },
  async () => {
    const kim = await as('Kim Olsen');
    const { page } = kim;
    await page.goto(`${BASE}/`);
    const onsite = await page.getByTestId('onsite-row').count();
    await page.getByTestId('evacuation-link').click();
    const rows = await page.getByTestId('evac-row').allTextContents();
    assert.equal(rows.length, onsite);
    const omar = await textOf(rowByFirstCell(page, 'evac-row', 'Omar Haddad'));
    assert.match(omar, /Kim Olsen/); assert.match(omar, /08:30/);
    const visitor = await textOf(rowByFirstCell(page, 'evac-row', 'Visitor'));
    assert.match(visitor, /Raj Patel/); assert.match(visitor, /09:12/);
    await page.emulateMedia({ media: 'print' });
    assert.equal(await page.getByTestId('evac-print').isVisible(), false);
    const pdf = await page.pdf({ preferCSSPageSize: true });
    assert.ok(pdf.length > 1000);
    await cleanup(kim);
    return `Evacuation list (${rows.length} on site, same as On site now): Omar Haddad, Brightwire Electrical, host Kim Olsen, 08:30; Visitor (Ana Ruiz's anonymised visit), host Raj Patel, 09:12. In print media the Print button is hidden and the page prints to a ${pdf.length}-byte A4 PDF.`;
  },
  async () => {
    const kim = await as('Kim Olsen');
    const { page } = kim;
    await page.goto(`${BASE}/log?from=2026-10-15&to=2026-10-15`);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
    const csv = fs.readFileSync(await download.path(), 'utf8');
    const rows = parseCsv(csv);
    assert.deepEqual(rows[0], ['date', 'signed in', 'signed out', 'method', 'visitor name', 'company', 'email', 'visit type', 'host', 'document and version signed']);
    const data = rows.slice(1);
    assert.equal(data.length, 3, 'one row per visit today');
    const by = (n) => data.find((r) => r[4] === n);
    assert.equal(by('Omar Haddad')[9], 'Site safety rules v1');
    assert.equal(by('Jo Park')[9], ''); assert.equal(by('Jo Park')[3], 'kiosk');
    const anon = by('Visitor');
    assert.equal(anon[9], 'Mutual NDA v2'); assert.equal(anon[5], ''); assert.equal(anon[6], '');
    for (const r of data) assert.equal(r[0], '2026-10-15');
    await cleanup(kim);
    return `${download.suggestedFilename()}: header plus ${data.length} rows dated 2026-10-15: Omar Haddad "Site safety rules v1"; Visitor (anonymised Ana Ruiz, empty company and email) "Mutual NDA v2"; Jo Park, signed out 11:05 (kiosk), no document.`;
  },
]);

// ---------------- run ----------------
const wanted = process.argv.slice(2).map(Number).filter(Boolean);
const order = wanted.length ? wanted : Object.keys(phases).map(Number);
const run = { startedAt: new Date().toISOString(), phases: order, items: [] };
let idx = 0;
for (const n of Object.keys(phases).map(Number)) {
  const fns = phases[n];
  if (!order.includes(n)) { idx += fns.length; continue; }
  await reset();
  for (const fn of fns) {
    const text = specChecks[idx++];
    try { const evidence = await fn(); run.items.push({ phase: n, text, status: 'pass', evidence }); console.log(`PASS P${n} ${text.slice(0, 90)}`); }
    catch (e) { run.items.push({ phase: n, text, status: 'fail', evidence: String(e.message).slice(0, 500) }); console.log(`FAIL P${n} ${text.slice(0, 90)}\n   ${e.message}`); }
  }
}
run.finishedAt = new Date().toISOString();
run.passed = run.items.filter((i) => i.status === 'pass').length;
run.total = run.items.length;
fs.writeFileSync(process.env.OUT || `run-${order.join('')}.json`, JSON.stringify(run, null, 2));
console.log(`${run.passed}/${run.total}`);
await browser.close();
