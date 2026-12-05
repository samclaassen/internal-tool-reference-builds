import { go, text, mainText, assert, apiAs, signInAs, submitAndWait, errorText, setClock, clockText, BASE, CRON } from './lib.mjs';
import { onbTasks, byTitle, outboxRows } from './phase2.mjs';

async function runJob(page) {
  await go(page, '/');
  await submitAndWait(page, page.locator('#dev-run-job'));
  return (await text(page, '#dev-last-job-run')).trim();
}
function isoOf(label, year = 2026) {
  const m = label.match(/^\w{3} (\w{3}) (\d+)(?:, (\d{4}))?$/);
  const d = new Date(Date.UTC(+(m[3] || year), 'JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[1]) / 3, +m[2]));
  return d.toISOString().slice(0, 10);
}
const plus = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
function parseCsv(s) {
  s = s.replace(/^﻿/, '');
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

export const checks = [
  {
    phase: 4,
    text: 'Running the job at 08:00 sends Jo Park no digest and sends Leo Grant one listing "Complete security training" as overdue; running it again the same day sends nothing new.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const clock = await clockText(page);
      assert(/08:00/.test(clock), 'clock at 08:00: ' + clock);
      const before = (await outboxRows(page)).length;
      const r1 = await runJob(page);
      const mails = await outboxRows(page);
      const digests = mails.filter((m) => m.kind === 'Daily digest');
      assert(!digests.some((m) => m.to === 'Jo Park'), 'no digest for Jo');
      const leo = digests.filter((m) => m.to === 'Leo Grant');
      assert(leo.length === 1, 'one digest for Leo: ' + leo.length);
      const b = leo[0].body;
      const odIdx = b.search(/Overdue/i);
      assert(odIdx >= 0 && b.indexOf('Complete security training') > odIdx, 'security training listed as overdue: ' + b);
      const r2 = await runJob(page);
      const after2 = await outboxRows(page);
      assert(after2.length === mails.length, `second run added ${after2.length - mails.length} emails`);
      const leoBody = b.replace(/\s+/g, ' ').trim();
      return `Clock ${clock}. Run 1: "${r1.slice(0, 200)}"; outbox ${before} -> ${mails.length}; digests to ${digests.map((d) => d.to).join(', ')} (none to Jo Park). Leo Grant's digest "${leo[0].subject}": "${leoBody.slice(0, 300)}". Run 2 the same day: "${r2.slice(0, 160)}"; outbox still ${after2.length}.`;
    },
  },
  {
    phase: 4,
    text: 'Moving the clock to 3 days before Priya Nair\'s start date and running the job emails Sam and Dana "Priya Nair starts in 3 days" with the open pre-start tasks, once.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/onboardings/onb_priya');
      const startLabel = (await page.locator('#start-date').innerText()).trim();
      const start = isoOf(startLabel);
      const tasks = await onbTasks(page);
      const pre = tasks.filter((t) => isoOf(t.due) < start && t.status === 'Open').map((t) => t.title);
      const c = await setClock(page, plus(start, -3), '08:00');
      const r1 = await runJob(page);
      const pm = (await outboxRows(page)).filter((m) => m.kind.startsWith('Pre-start'));
      const to = pm.map((m) => m.to).sort();
      assert(JSON.stringify(to) === JSON.stringify(['Dana Ruiz', 'Sam Okafor']), 'recipients ' + to);
      for (const m of pm) {
        assert(m.subject.startsWith('Priya Nair starts in 3 days'), 'subject ' + m.subject);
        for (const t of pre) assert(m.body.includes(t), 'lists ' + t);
        assert(!m.body.includes('Send welcome email'), 'done task not listed');
      }
      const r2 = await runJob(page);
      const pm2 = (await outboxRows(page)).filter((m) => m.kind.startsWith('Pre-start'));
      assert(pm2.length === 2, 'still 2 after second run: ' + pm2.length);
      return `Priya Nair starts ${startLabel}; clock set to ${c}. Run: "${r1.slice(0, 160)}". Outbox: "${pm[0].subject}" to ${to.join(' and ')}, each listing the ${pre.length} open pre-start tasks (${pre.join('; ')}) and not the done "Send welcome email and first-week schedule". Running again: still ${pm2.length} pre-start emails.`;
    },
  },
  {
    phase: 4,
    text: 'Moving the clock to Priya Nair\'s start date and running the job changes her onboarding to In progress, and she can now sign in.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/onboardings/onb_priya');
      const startLabel = (await page.locator('#start-date').innerText()).trim();
      const h0 = (await page.locator('main h1').innerText()).trim();
      const c = await setClock(page, isoOf(startLabel), '08:00');
      const r = await runJob(page);
      await go(page, '/onboardings');
      const st = (await page.locator('#onboarding-onb_priya td[data-label="Status"]').innerText()).trim();
      assert(st === 'In progress', 'status ' + st);
      await signInAs(page, 'Priya Nair');
      const hdr = await text(page, 'header');
      await go(page, '/');
      const h = (await page.locator('main h1').innerText()).trim();
      assert(hdr.includes('Priya Nair') && h === 'My first weeks', `signed in: ${hdr} / ${h}`);
      const w = (await text(page, '#welcome')).trim();
      return `Before: "${h0}". Clock ${c}; run: "${r.slice(0, 140)}". Onboardings shows Priya Nair "${st}". Sign in as Priya Nair works: header "${hdr.slice(0, 80)}", home "${h}" ("${w.slice(0, 110)}").`;
    },
  },
  {
    phase: 4,
    text: 'After Maya completes Leo\'s 30-day check-in with a note, the tasks CSV lists every task with its owner and due date and does not contain that note.',
    fn: async ({ page }) => {
      const NOTE = 'Leo is settling in well; wants more time with the design system.';
      await signInAs(page, 'Maya Chen');
      const ci = byTitle(await onbTasks(page, 'onb_leo'), '30-day check-in');
      const row = page.locator('#task-' + ci.id);
      await row.locator('summary', { hasText: 'Done' }).click();
      await row.locator('textarea[name=note]').fill(NOTE);
      await submitAndWait(page, row.getByRole('button', { name: 'Complete check-in' }));
      assert((await onbTasks(page, 'onb_leo')).find((t) => t.id === ci.id).status === 'Done', 'check-in done');
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/onboardings');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#exports a', { hasText: 'Tasks CSV' }).click()]);
      const fs = await import('node:fs');
      const csv = fs.readFileSync(await dl.path(), 'utf8');
      assert(!csv.includes('settling in'), 'note not in CSV');
      const rows = parseCsv(csv).filter((r) => r.length > 1);
      const head = rows[0];
      const data = rows.slice(1);
      const iO = head.indexOf('Owner'), iD = head.indexOf('Due date'), iT = head.indexOf('Title'), iN = head.indexOf('Onboarding');
      assert(iO >= 0 && iD >= 0 && iT >= 0, 'columns ' + head);
      // every task of every onboarding the people team sees
      let total = 0;
      for (const id of ['onb_priya', 'onb_leo', 'onb_kai']) {
        const ts = await onbTasks(page, id);
        total += ts.length;
        const name = (await page.locator('main h1').innerText()).split(/\s+(Upcoming|In progress|Completed|Cancelled)/)[0].trim();
        for (const t of ts) {
          const hit = data.find((r) => r[iN] === name && r[iT] === t.title && r[iO] === t.owner && r[iD] === isoOf(t.due));
          assert(hit, `CSV row for ${name} / ${t.title} / ${t.owner} / ${t.due}`);
        }
      }
      assert(data.length === total, `CSV rows ${data.length} vs tasks ${total}`);
      const ex = data.find((r) => r[iN] === 'Leo Grant' && r[iT] === '30-day check-in');
      return `Maya completed Leo's 30-day check-in with "${NOTE}". Dana's Tasks CSV (${dl.suggestedFilename()}): columns ${head.join(', ')}; ${data.length} rows = every task on the 3 onboardings, each matching the owner and due date on its onboarding page (e.g. "${ex.join(',')}"). The note text does not appear in the file.`;
    },
  },
];
