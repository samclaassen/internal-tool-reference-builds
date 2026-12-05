import { signInAs, go, text, assert, apiAs, BASE } from './lib.mjs';
import { isoToday, addDays, short, openProject, setClock } from './common.mjs';

const T = [
  'Sam creates a client link on Bluebird. In a private window, without signing in, it shows Copperline, "Bluebird · Analytics rollout", the stage tracker at Setup, "2 of 5 done" and five tasks. "Verify access and permissions", Sam\'s comment, email addresses and overdue labels do not appear.',
  'After the page is opened, Bluebird\'s link panel shows a "Last viewed" time. Signed in as Jo, Bluebird has no link actions and a direct request to create one is refused.',
  'Sam revokes the link. Reloading the page shows "This link is not active. Ask your Copperline contact for a new one." A newly created link works; the old one stays inactive.',
  'Dana creates a link for Kestrel: it shows "Live since" the go-live date 4 days ago and "5 of 5 done". With the clock moved 27 days forward, the same link shows the not-active page, and Kestrel is gone from the Live column unless "Show older live projects" is on. Then move the clock back 27 days.',
  'Handoffs lists the six seeded handoffs newest first: Harbor Studio Setup → Training (Sam Okafor → Maya Chen, 3 days ago) at the top, Kestrel Kickoff → Setup (12 days ago) at the bottom.',
  'Signed in as Dana, Projects → Export CSV downloads four rows. Bluebird\'s has stage "setup", progress_percent 33 and overdue 2; Kestrel\'s has days_to_live 10. Signed in as Jo, there is no Export button and a direct request is refused.',
];
const NOT_ACTIVE = 'This link is not active. Ask your Copperline contact for a new one.';

let bluebirdUrl = null, bluebirdPath = null, kestrelUrl = null;

async function createLink(page) {
  await Promise.all([page.waitForNavigation(), page.locator('#link-create').click()]);
  await page.waitForLoadState('load');
  return await page.locator('#link-url').inputValue();
}
async function privateOpen(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  const p = await ctx.newPage();
  const r = await p.goto(url);
  const html = await p.content();
  const t = (await p.locator('body').innerText()).replace(/\s+/g, ' ');
  return { ctx, p, r, html, t };
}

export const checks = [
  { phase: 4, text: T[0], fn: async ({ page, browser }) => {
    await signInAs(page, 'Sam Okafor');
    bluebirdPath = await openProject(page, 'Bluebird');
    bluebirdUrl = await createLink(page);
    assert(/\/p\/[A-Za-z0-9_-]{22,}$/.test(bluebirdUrl), 'url ' + bluebirdUrl);
    const { ctx, p, r, html, t } = await privateOpen(browser, bluebirdUrl);
    const cookies = await ctx.cookies();
    assert(r.status() === 200, 'status ' + r.status());
    assert(t.includes('Copperline') && t.includes('Bluebird · Analytics rollout'), 'header: ' + t.slice(0, 200));
    const cur = await p.locator('[aria-current="step"]').getAttribute('data-stage');
    assert(cur === 'setup', 'tracker at ' + cur);
    assert(t.includes('2 of 5 done'), 'count: ' + t);
    const n = await p.locator('li.task').count();
    assert(n === 5, 'tasks ' + n);
    for (const bad of ['Verify access and permissions', "Waiting on the client's data export", 'Waiting on the client&#39;s data export', 'copperline.example']) assert(!html.includes(bad), 'page contains ' + bad);
    assert(!/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(html), 'email address in page');
    assert(!/overdue/i.test(html), 'overdue label in page');
    const tasks = (await p.locator('li.task').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ')).join('; ');
    const h = r.headers();
    await ctx.close();
    return `Signed-out context (${cookies.length} cookies) at /p/<token>: 200; "${t.slice(0, 120)}"; tracker aria-current = setup; "2 of 5 done"; tasks: ${tasks}. HTML has no "Verify access and permissions", no comment, no email address, no "overdue". Headers: cache-control ${h['cache-control']}, x-robots-tag ${h['x-robots-tag']}, referrer-policy ${h['referrer-policy']}.`;
  } },
  { phase: 4, text: T[1], fn: async ({ page }) => {
    await signInAs(page, 'Sam Okafor');
    await go(page, bluebirdPath);
    const lv = (await page.locator('#link-last-viewed').innerText()).trim();
    assert(/^Last viewed .*\d{1,2}:\d{2}/.test(lv), 'last viewed: ' + lv);
    await signInAs(page, 'Jo Park');
    await go(page, bluebirdPath);
    const panel = page.locator('#client-link');
    const btns = await panel.locator('button').count();
    assert(btns === 0, 'Jo sees link buttons: ' + btns);
    const r1 = await apiAs(page, 'POST', bluebirdPath + '/link', { form: {} });
    const r2 = await apiAs(page, 'POST', bluebirdPath + '/link/replace', { form: {} });
    const r3 = await apiAs(page, 'POST', bluebirdPath + '/link/revoke', { form: {} });
    assert(r1.status === 403 && r2.status === 403 && r3.status === 403, `Jo statuses ${r1.status} ${r2.status} ${r3.status}`);
    const pt = (await panel.innerText()).replace(/\s+/g, ' ');
    return `Sam's panel: "${lv}". Jo's panel: "${pt.slice(0, 200)}", 0 buttons; direct POST create/replace/revoke -> ${r1.status}/${r2.status}/${r3.status}.`;
  } },
  { phase: 4, text: T[2], fn: async ({ page, browser }) => {
    await signInAs(page, 'Sam Okafor');
    await go(page, bluebirdPath);
    await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Revoke link' }).click()]);
    const a = await privateOpen(browser, bluebirdUrl);
    assert(a.t.includes(NOT_ACTIVE), 'revoked page: ' + a.t);
    await a.ctx.close();
    await go(page, bluebirdPath);
    const fresh = await createLink(page);
    assert(fresh !== bluebirdUrl, 'same url');
    const b = await privateOpen(browser, fresh);
    assert(b.r.status() === 200 && b.t.includes('Bluebird · Analytics rollout'), 'new link: ' + b.t.slice(0, 200));
    await b.ctx.close();
    const c = await privateOpen(browser, bluebirdUrl);
    assert(c.t.includes(NOT_ACTIVE), 'old link active again');
    await c.ctx.close();
    return `Old link after revoke -> ${a.r.status()} "${NOT_ACTIVE}". New link -> ${b.r.status()} with "Bluebird · Analytics rollout". Old link again -> ${c.r.status()} not-active page.`;
  } },
  { phase: 4, text: T[3], fn: async ({ page, browser }) => {
    await signInAs(page, 'Dana Ruiz');
    await openProject(page, 'Kestrel');
    kestrelUrl = await createLink(page);
    const a = await privateOpen(browser, kestrelUrl);
    const live = short(isoToday(-4));
    assert(a.t.includes('Live since ' + live) && a.t.includes('5 of 5 done'), 'kestrel page: ' + a.t);
    await a.ctx.close();
    const now = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
    await setClock(page, isoToday(27), now);
    const b = await privateOpen(browser, kestrelUrl);
    assert(b.t.includes(NOT_ACTIVE), 'not expired: ' + b.t.slice(0, 200));
    await b.ctx.close();
    await go(page, '/');
    const liveCol = (await page.locator('#col-live').innerText()).replace(/\s+/g, ' ');
    assert(!liveCol.includes('Kestrel'), 'Kestrel still in Live: ' + liveCol);
    await go(page, '/?older=1');
    const liveCol2 = (await page.locator('#col-live').innerText()).replace(/\s+/g, ' ');
    assert(liveCol2.includes('Kestrel'), 'Kestrel not shown with older: ' + liveCol2);
    await setClock(page, isoToday(0), now);
    await go(page, '/');
    const back = (await page.locator('#col-live').innerText()).replace(/\s+/g, ' ');
    assert(back.includes('Kestrel'), 'Kestrel not back after clock back');
    return `Kestrel page: "Live since ${live}", "5 of 5 done". Clock +27 days (${isoToday(27)} ${now}): link -> ${b.r.status()} not-active page; Live column "${liveCol}"; with Show older live projects: "${liveCol2}". Clock back to ${isoToday(0)}: Kestrel in Live again.`;
  } },
  { phase: 4, text: T[4], fn: async ({ page }) => {
    await signInAs(page, 'Maya Chen');
    await go(page, '/handoffs');
    const items = (await page.locator('li.handoff').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
    assert(items.length === 6, 'handoffs ' + items.length + ': ' + items.join(' | '));
    const top = items[0], bottom = items[5];
    assert(top.includes('Harbor Studio') && top.includes('Setup → Training') && top.includes('Sam Okafor → Maya Chen') && top.includes('3 days ago'), 'top: ' + top);
    assert(bottom.includes('Kestrel') && bottom.includes('Kickoff → Setup') && bottom.includes('12 days ago'), 'bottom: ' + bottom);
    const times = await page.locator('li.handoff time').evaluateAll((ts) => ts.map((t) => t.getAttribute('datetime')));
    for (let i = 1; i < times.length; i++) assert(times[i - 1] >= times[i], 'not newest first');
    return `Six handoffs, newest first: ${items.map((s) => s.replace(' Open project', '')).join(' | ')}`;
  } },
  { phase: 4, text: T[5], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    await go(page, '/projects');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Export CSV/ }).or(page.getByRole('button', { name: /Export CSV/ })).first().click()]);
    const fs = await import('node:fs');
    const csv = fs.readFileSync(await dl.path(), 'utf8').replace(/^﻿/, '');
    const lines = csv.trim().split(/\r?\n/);
    const head = lines[0].split(',');
    const want = 'client,project,template,stage,status,owner,start_date,live_date,tasks_total,tasks_done,tasks_skipped,tasks_open,overdue,progress_percent,days_in_stage,days_to_live';
    assert(lines[0] === want, 'header ' + lines[0]);
    assert(lines.length === 5, 'rows ' + (lines.length - 1));
    const rows = lines.slice(1).map((l) => Object.fromEntries(l.split(',').map((v, i) => [head[i], v])));
    const bb = rows.find((r) => r.client === 'Bluebird'), ke = rows.find((r) => r.client === 'Kestrel');
    assert(bb.stage === 'setup' && bb.progress_percent === '33' && bb.overdue === '2', 'Bluebird ' + JSON.stringify(bb));
    assert(ke.days_to_live === '10', 'Kestrel ' + JSON.stringify(ke));
    await signInAs(page, 'Jo Park');
    await go(page, '/projects');
    const btn = await page.getByRole('link', { name: /Export CSV/ }).or(page.getByRole('button', { name: /Export CSV/ })).count();
    assert(btn === 0, 'Jo sees export');
    const r = await apiAs(page, 'GET', '/projects/export.csv');
    assert(r.status === 403 && !r.body.includes('Bluebird'), 'Jo direct ' + r.status);
    return `Dana's download ${dl.suggestedFilename()}: header "${lines[0]}", 4 rows. Bluebird: ${lines.find((l) => l.startsWith('Bluebird'))}. Kestrel: ${lines.find((l) => l.startsWith('Kestrel'))}. Jo: no Export button; GET /projects/export.csv -> ${r.status}.`;
  } },
];
