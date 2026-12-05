import fs from 'node:fs';
import {
  go, text, assert, apiAs, signInAs, submitAndWait, errorText, setClock, addDays, short, BASE,
  today, currentMonday, outboxRows,
} from './common.mjs';
import { CRON } from './lib.mjs';

async function runJobNow(page) {
  await submitAndWait(page, page.locator('#dev-tools').getByRole('button', { name: 'Run the hourly job now' }));
  return (await errorText(page)) || (await text(page, 'main')).slice(0, 200);
}

const reminderRows = (rows, mondayIso) => rows.filter((r) => r.subject === `Please submit your timesheet for the week of ${short(mondayIso)}`);

export const checks = [
  {
    phase: 4,
    text: 'Moving the clock to Friday 15:00 and running the job reminds everyone whose current week is a draft, once; running it again sends nothing new.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const mon = await currentMonday(page);
      // Before 15:00 nothing is due
      await setClock(page, addDays(mon, 4), '14:00');
      await runJobNow(page);
      let rows = await outboxRows(page);
      assert(reminderRows(rows, mon).length === 0, 'no reminders before 15:00');
      await setClock(page, addDays(mon, 4), '15:00');
      const s1 = await runJobNow(page);
      rows = await outboxRows(page);
      const rem = reminderRows(rows, mon);
      const to = rem.map((r) => r.to).sort();
      const everyone = ['ben', 'dana', 'jo', 'lee', 'maya', 'sam'].map((n) => `${n}@fernway.example`);
      assert(JSON.stringify(to) === JSON.stringify(everyone), 'reminded everyone with a draft current week once: ' + to.join(', '));
      // Lee's reminder notes he is under capacity
      await page.locator('main tr').filter({ has: page.locator('td[data-label=To]', { hasText: 'lee@fernway.example' }) }).filter({ hasText: 'Please submit' }).locator('a').first().click();
      await page.waitForLoadState('load');
      const body = (await text(page, 'main'));
      assert(/6\.00 h/.test(body) && /40/.test(body), 'under-capacity note: ' + body.slice(0, 300));
      await setClock(page, addDays(mon, 4), '16:00');
      const s2 = await runJobNow(page);
      rows = await outboxRows(page);
      assert(reminderRows(rows, mon).length === 6, 'still 6 after second run: ' + reminderRows(rows, mon).length);
      // Cron endpoint without the secret is refused
      const r = await apiAs(page, 'POST', '/cron/hourly', {});
      assert(r.status === 401, 'cron without secret: ' + r.status);
      const note = body.match(/[^.]*\d+\.\d\d h[^]*?capacity[^.]*\./i);
      return `14:00 run: no reminders. 15:00 run: 6 x "Please submit your timesheet for the week of ${short(mon)}" to ${to.join(', ')}. Lee's email: "${note ? note[0].trim() : ''}". 16:00 run: still 6. POST /cron/hourly without secret -> 401.`;
    },
  },
  {
    phase: 4,
    text: 'Moving the clock to the next Monday 10:00 and running the job reminds people whose previous week is still a draft.',
    fn: async ({ page }) => {
      await signInAs(page, 'Lee Park');
      const mon = await currentMonday(page);
      // Lee submits his week on Friday, so only he should not get a Monday reminder
      await setClock(page, addDays(mon, 4), '17:00');
      await go(page, `/week/${mon}`);
      await submitAndWait(page, page.locator('main form[action$="/submit"]').getByRole('button', { name: /Submit/ }));
      const e = await errorText(page);
      assert(!e, 'Lee submitted: ' + e);
      await signInAs(page, 'Dana Ruiz');
      const before = reminderRows(await outboxRows(page), mon).length; // Friday's reminders for this week
      const next = addDays(mon, 7);
      await setClock(page, next, '09:00');
      await runJobNow(page);
      let rows = await outboxRows(page);
      assert(reminderRows(rows, mon).length === before, 'none before 10:00');
      await setClock(page, next, '10:00');
      await runJobNow(page);
      rows = await outboxRows(page);
      const fresh = reminderRows(rows, mon).slice(0, reminderRows(rows, mon).length - before); // outbox is newest first
      const to = fresh.map((r) => r.to).sort();
      const expected = ['ben', 'dana', 'jo', 'maya', 'sam'].map((n) => `${n}@fernway.example`);
      assert(JSON.stringify(to) === JSON.stringify(expected), 'Monday reminders: ' + to.join(', '));
      // The cron endpoint with the secret runs the job too and sends nothing new
      const r = await page.context().request.post(BASE + '/cron/hourly', { headers: { 'x-cron-secret': CRON } });
      assert(r.status() === 200, 'cron with secret: ' + r.status());
      rows = await outboxRows(page);
      assert(reminderRows(rows, mon).length === before + 5, 'no duplicates');
      return `Lee submitted the week of ${short(mon)} on Friday. Clock ${next} 09:00: no new reminders (${before} from Friday). 10:00 run, new: "Please submit your timesheet for the week of ${short(mon)}" to ${to.join(', ')} (not Lee). Cron endpoint with secret -> 200, still 5.`;
    },
  },
  {
    phase: 4,
    text: "Reports grouped by client for the last 30 days shows Acme Corp's billable value from approved and submitted hours, with approved and submitted shown separately.",
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/');
      await submitAndWait(page, page.locator('header nav').getByRole('link', { name: 'Reports' }));
      await page.locator('main select[name=group]').selectOption({ label: 'Client' }).catch(async () => {
        await page.locator('main select[name=group]').selectOption('client');
      });
      await submitAndWait(page, page.locator('main').getByRole('link', { name: 'Last 30 days' }));
      const head = await text(page, 'main .report-head h2');
      assert(/By client/.test(head), 'grouped by client: ' + head);
      const row = page.locator('main table.report tbody tr').filter({ has: page.locator('td[data-label=Client]', { hasText: /^Acme Corp$/ }) });
      const val = (await row.locator('[data-testid=value]').innerText()).trim();
      const ap = (await row.locator('[data-testid=approved]').innerText()).replace(/\s+/g, ' ').trim();
      const sb = (await row.locator('[data-testid=submitted]').innerText()).replace(/\s+/g, ' ').trim();
      const money = (t) => Number((t.match(/\$([\d,]+\.\d\d)/) || [0, '0'])[1].replace(/,/g, ''));
      assert(ap === '94.00 h $14,100.00', 'approved: ' + ap);
      // Jo's submitted 2 h from the seed plus Lee's 6 h submitted in the previous check, at $150
      assert(sb === '8.00 h $1,200.00', 'submitted: ' + sb);
      assert(money(val) === money(ap) + money(sb) && val === '$15,300.00', 'value = approved + submitted: ' + val);
      const drafts = await text(page, '[data-testid=drafts]');
      return `"${head}". Acme Corp: billable value ${val}; approved ${ap}; submitted ${sb}. ${drafts}`;
    },
  },
  {
    phase: 4,
    text: "The approved-hours export for Acme Corp contains only entries from approved weeks, with rate and value columns, and no entries from Jo's submitted week.",
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/reports?group=client');
      await submitAndWait(page, page.locator('main').getByRole('link', { name: 'Last 30 days' }));
      await page.locator('#exports select[name=client_id]').selectOption({ label: 'Acme Corp' });
      const [dl] = await Promise.all([
        page.waitForEvent('download'),
        page.locator('#exports').getByRole('button', { name: 'Download approved hours (CSV)' }).click(),
      ]);
      const path = await dl.path();
      const csv = fs.readFileSync(path, 'utf8').replace(/^﻿/, '');
      const lines = csv.trim().split(/\r?\n/);
      const header = lines[0].split(',');
      assert(['Rate', 'Value'].every((h) => header.some((x) => x.replace(/"/g, '').toLowerCase() === h.toLowerCase())), 'rate and value columns: ' + lines[0]);
      const rows = lines.slice(1).map((l) => l.split(','));
      assert(rows.length > 0, 'has rows');
      const ci = header.findIndex((h) => /client/i.test(h));
      const pi = header.findIndex((h) => /person/i.test(h));
      const di = header.findIndex((h) => /date/i.test(h));
      const hi = header.findIndex((h) => /hours/i.test(h));
      const vi = header.findIndex((h) => /value/i.test(h));
      assert(rows.every((r) => r[ci].replace(/"/g, '') === 'Acme Corp'), 'all Acme');
      // Jo's submitted (not approved) week, from the "Submitted, not yet approved" list on the same page
      const href = await page.locator('main table[aria-label="Submitted, not yet approved"] tr').filter({ has: page.locator('td[data-label=Person]', { hasText: /^Jo Park$/ }) }).locator('a').first().getAttribute('href');
      const prev = href.split('/week/')[1];
      const prevEnd = addDays(prev, 6);
      await go(page, href);
      const joWeek = (await text(page, '[data-testid=week-status]'));
      assert(/Submitted/.test(joWeek), 'Jo week is submitted: ' + joWeek);
      const joWr = (await page.locator('main .week-grid tbody tr').filter({ has: page.locator('th', { hasText: 'Website redesign' }) }).locator('td').last().innerText()).trim();
      const joPrev = rows.filter((r) => r[pi].replace(/"/g, '') === 'Jo Park' && r[di] >= prev && r[di] <= prevEnd);
      assert(joPrev.length === 0, "no entries from Jo's submitted week: " + JSON.stringify(joPrev));
      const hours = rows.reduce((s, r) => s + Number(r[hi]), 0);
      const value = rows.reduce((s, r) => s + Number(r[vi].replace(/"/g, '')), 0);
      assert(Math.abs(hours - 94) < 1e-9 && Math.abs(value - 14100) < 1e-6, `approved total 94 h / $14,100: ${hours} / ${value}`);
      const people = [...new Set(rows.map((r) => r[pi].replace(/"/g, '')))].sort();
      return `Downloaded ${dl.suggestedFilename()}: header "${lines[0]}"; ${rows.length} rows, all Acme Corp, people ${people.join(', ')}; ${hours} h, $${value.toFixed(2)} (approved weeks only); 0 rows from Jo's submitted week of ${short(prev)} (which has ${joWr} on Website redesign). Example: "${lines[1]}".`;
    },
  },
];
