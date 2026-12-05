import { go, text, mainText, assert, apiAs, signInAs, submitAndWait, errorText, BASE } from './lib.mjs';

// tasks on an onboarding page: [{id,title,owner,role,due,status,statusDetail}]
export async function onbTasks(page, onbId) {
  if (onbId) await go(page, '/onboardings/' + onbId);
  const rows = page.locator('main tr[id^="task-"]');
  const out = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const r = rows.nth(i);
    const cell = async (l) => ((await r.locator(`td[data-label="${l}"]`).count()) ? (await r.locator(`td[data-label="${l}"]`).first().innerText()).trim() : '');
    const first = (s) => s.split('\n')[0].trim();
    const title = first(await cell('Task')).replace(/\s*Check-in$/, '').trim();
    const st = await cell('Status');
    out.push({ id: (await r.getAttribute('id')).replace('task-', ''), title, owner: first(await cell('Owner')), due: first(await cell('Due date')), status: first(st), statusFull: st.replace(/\s+/g, ' '), taskCell: (await cell('Task')).replace(/\s+/g, ' ') });
  }
  return out;
}
export const byTitle = (tasks, t) => { const x = tasks.filter((k) => k.title === t); if (x.length !== 1) throw new Error(`task "${t}" found ${x.length}x in ${tasks.map((k) => k.title).join(' | ')}`); return x[0]; };

export async function outboxRows(page) {
  await go(page, '/admin/outbox');
  const rows = page.locator('main tbody tr');
  const out = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const r = rows.nth(i);
    const cell = async (l) => (await r.locator(`td[data-label="${l}"]`).innerText()).trim();
    const to = await cell('To');
    const body = await r.locator('td[data-label="Subject"] pre').textContent();
    out.push({ kind: await cell('Kind'), to: to.split('\n')[0].trim(), email: to.split('\n').pop().trim(), subject: (await r.locator('td[data-label="Subject"] summary').innerText()).trim(), body, onboarding: await cell('Onboarding'), status: await cell('Status') });
  }
  return out;
}

const D = new Map([[2026, 0]]);
function addDays(label, n) {
  // label like "Mon Nov 16" (current year 2026) or "Fri Jan 22, 2027"
  const m = label.match(/^\w{3} (\w{3}) (\d+)(?:, (\d{4}))?$/);
  if (!m) throw new Error('bad date ' + label);
  const d = new Date(Date.UTC(+(m[3] || 2026), 'JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[1]) / 3, +m[2] + n));
  const s = d.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '');
  return d.getUTCFullYear() === 2026 ? s : `${s}, ${d.getUTCFullYear()}`;
}

const SECTION6 = [
  ['Send welcome email and first-week schedule', 'Fri Oct 16'], ['Order laptop', 'Mon Oct 19'],
  ['Create Google Workspace and Slack accounts', 'Wed Oct 21'], ['Prepare desk or ship equipment', 'Fri Oct 23'],
  ['Welcome meeting and tour', 'Mon Oct 26'], ['Set 30-60-90 day goals', 'Fri Oct 30'], ['30-day check-in', 'Wed Nov 25'],
  ['60-day check-in', 'Fri Dec 25'], ['90-day review', 'Fri Jan 22, 2027'],
];

async function newOnboardingForm(page, { name, email, title, manager, start, addOns = [], buddy = '' }) {
  await go(page, '/onboardings/new');
  const f = page.locator('#new-onboarding');
  await f.locator('input[name=new_hire_mode][value=new]').check();
  await f.locator('input[name=name]').fill(name);
  await f.locator('input[name=email]').fill(email);
  await f.locator('input[name=title]').fill(title);
  await f.locator('select[name=manager_id]').selectOption({ label: manager });
  await f.locator('input[name=start_date]').fill(start);
  await f.locator('select[name=base_template_id]').selectOption({ label: 'Standard (14 tasks)' });
  for (const a of addOns) await f.locator('label.check', { hasText: a + ' (' }).locator('input[type=checkbox]').check();
  if (buddy) await f.locator('select[name=buddy_id]').selectOption({ label: buddy });
  else await f.locator('select[name=buddy_id]').selectOption({ label: 'No buddy' });
  return f;
}

export const checks = [
  {
    phase: 2,
    text: 'Creating an onboarding for a new person starting Monday Oct 26, 2026 with the Standard template and Ana Lima as buddy shows the due dates in section 6, including "Prepare desk or ship equipment" on Fri Oct 23 and "90-day review" on Fri Jan 22, 2027.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const f = await newOnboardingForm(page, { name: 'Rosa Diaz', email: 'rosa.diaz@fernway.com', title: 'Office Manager', manager: 'Sam Okafor', start: '2026-10-26', buddy: 'Ana Lima' });
      await submitAndWait(page, f.getByRole('button', { name: 'Preview tasks' }));
      const prev = (await mainText(page));
      for (const [t, d] of SECTION6) assert(new RegExp(t.replace(/[-()]/g, '.') + '.{0,80}' + d.replace(',', ',?')).test(prev), `preview shows ${t} on ${d}`);
      const f2 = page.locator('#new-onboarding');
      await submitAndWait(page, f2.getByRole('button', { name: 'Create onboarding' }));
      const e = await errorText(page);
      assert(page.url().match(/\/onboardings\/[^/]+$/) && !page.url().endsWith('/new'), 'created, at ' + page.url() + ' ' + e);
      const tasks = await onbTasks(page);
      assert(tasks.length === 14, '14 tasks, got ' + tasks.length);
      const got = SECTION6.map(([t, d]) => { const k = byTitle(tasks, t); assert(k.due === d, `${t} due ${k.due}, expected ${d}`); return `${t}: ${k.due}`; });
      return `Rosa Diaz (new person, start 2026-10-26, Standard, buddy Ana Lima): the preview listed every section 6 date, and the created onboarding (${tasks.length} tasks) shows ${got.join('; ')}.`;
    },
  },
  {
    phase: 2,
    text: 'Creating an onboarding with the Sales add-on and no buddy is refused with a message saying how many tasks are for the buddy.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/onboardings');
      const before = await page.locator('main tbody tr').count();
      const f = await newOnboardingForm(page, { name: 'Tom Reyes', email: 'tom.reyes@fernway.com', title: 'Account Executive', manager: 'Sam Okafor', start: '2026-11-30', addOns: ['Sales'] });
      await submitAndWait(page, f.getByRole('button', { name: 'Create onboarding' }));
      const e = await errorText(page);
      assert(e.includes('Choose a buddy: 2 tasks are for the buddy.'), 'message: ' + e);
      await go(page, '/onboardings');
      const after = await page.locator('main tbody tr').count();
      assert(after === before && !(await mainText(page)).includes('Tom Reyes'), 'nothing created');
      return `Standard + Sales, no buddy, for Tom Reyes: refused with "${e}". Onboardings still lists ${after} (no Tom Reyes).`;
    },
  },
  {
    phase: 2,
    text: 'Moving Priya Nair\'s start date one week later moves every open task by 7 days, keeps "Send welcome email" (done) on its date, and logs the old and new start dates.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const before = await onbTasks(page, 'onb_priya');
      const start = (await page.locator('#start-date').innerText()).trim();
      const iso = await page.locator('form[action$="/start-date"] input[name=start_date]').inputValue();
      const next = new Date(Date.parse(iso + 'T12:00:00Z') + 7 * 864e5).toISOString().slice(0, 10);
      await page.locator('form[action$="/start-date"] input[name=start_date]').fill(next);
      await submitAndWait(page, page.locator('form[action$="/start-date"]').getByRole('button', { name: 'Move start date' }));
      const e = await errorText(page);
      const newStart = (await page.locator('#start-date').innerText()).trim();
      assert(newStart === addDays(start, 7), `start ${newStart}, expected ${addDays(start, 7)} ${e}`);
      const after = await onbTasks(page);
      let moved = 0;
      for (const b of before) {
        const a = after.find((x) => x.id === b.id);
        if (b.status === 'Open') { assert(a.due === addDays(b.due, 7) || /Sat|Sun/.test(addDays(b.due, 7)), `${b.title}: ${b.due} -> ${a.due}`); moved++; }
        else assert(a.due === b.due, `${b.title} (${b.status}) kept ${b.due}, now ${a.due}`);
      }
      const w = byTitle(after, 'Send welcome email and first-week schedule');
      const wb = byTitle(before, 'Send welcome email and first-week schedule');
      assert(w.status === 'Done' && w.due === wb.due, 'welcome email kept date');
      const log = await text(page, '#activity');
      assert(log.includes(start) && log.includes(newStart) && /start date/i.test(log), 'activity: ' + log.slice(-300));
      const line = (await page.locator('#activity li').allInnerTexts()).find((l) => l.includes(newStart) && /start date/i.test(l));
      return `Start date ${start} -> ${newStart}. ${moved} open tasks moved by 7 days (e.g. Order laptop ${byTitle(before, 'Order laptop').due} -> ${byTitle(after, 'Order laptop').due}; 90-day review ${byTitle(before, '90-day review').due} -> ${byTitle(after, '90-day review').due}); "Send welcome email and first-week schedule" (Done) stayed ${w.due}. Activity: "${line && line.replace(/\s+/g, ' ')}".`;
    },
  },
  {
    phase: 2,
    text: 'Signed in as Ben, My tasks shows "Order laptop" for Priya Nair; completing it marks it done with his name and time.',
    fn: async ({ page }) => {
      await signInAs(page, 'Ben Cho');
      await go(page, '/');
      const rows = page.locator('main tr[id^="task-"]');
      let row = null;
      for (let i = 0; i < (await rows.count()); i++) {
        const r = rows.nth(i);
        const t = (await r.locator('td[data-label="Task"]').innerText()).trim();
        const nh = (await r.locator('td[data-label="New hire"]').innerText()).trim();
        if (t === 'Order laptop' && nh.startsWith('Priya Nair')) row = r;
      }
      assert(row, 'Order laptop for Priya Nair on My tasks');
      const id = (await row.getAttribute('id')).replace('task-', '');
      const nh = (await row.locator('td[data-label="New hire"]').innerText()).replace(/\s+/g, ' ');
      await submitAndWait(page, row.getByRole('button', { name: 'Done', exact: true }));
      const clock = (await text(page, '#dev-clock')).trim();
      await go(page, '/');
      assert((await page.locator('#task-' + id).count()) === 0, 'gone from My tasks');
      const t = (await onbTasks(page, 'onb_priya')).find((x) => x.id === id);
      assert(t.status === 'Done' && t.statusFull.includes('Ben Cho') && /\d\d:\d\d/.test(t.statusFull), 'status ' + t.statusFull);
      return `Ben's My tasks listed "Order laptop" for ${nh}. After Done (clock ${clock}) it left My tasks, and Priya Nair's onboarding shows "${t.statusFull}".`;
    },
  },
  {
    phase: 2,
    text: 'Signed in as Ana Lima, opening Leo Grant\'s onboarding returns Not found, while Priya Nair\'s onboarding (where she is the buddy) opens.',
    fn: async ({ page }) => {
      await signInAs(page, 'Ana Lima');
      const r = await page.goto(BASE + '/onboardings/onb_leo');
      const t = await mainText(page);
      assert(r.status() === 404 && t.includes('Not found') && !t.includes('Leo Grant'), `Leo: ${r.status()} ${t.slice(0, 120)}`);
      const api = await apiAs(page, 'POST', '/tasks/' + 'x', {});
      const r2 = await page.goto(BASE + '/onboardings/onb_priya');
      const t2 = await mainText(page);
      assert(r2.status() === 200 && t2.includes('Priya Nair') && t2.includes('Shadow three sales calls'), 'Priya opens');
      await go(page, '/onboardings');
      const list = await mainText(page);
      assert(list.includes('Priya Nair') && !list.includes('Leo Grant'), 'list');
      return `As Ana Lima: /onboardings/onb_leo -> HTTP ${r.status()} "${t.slice(0, 60)}"; /onboardings/onb_priya -> HTTP ${r2.status()} with her buddy task "Shadow three sales calls"; Onboardings lists Priya Nair and not Leo Grant.`;
    },
  },
  {
    phase: 2,
    text: 'Skipping a task without a reason is refused; skipping "Prepare desk or ship equipment" with "Fully remote" counts it in progress as done or skipped.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const before = await onbTasks(page, 'onb_priya');
      const prog0 = (await page.locator('#progress').innerText()).trim();
      const t = byTitle(before, 'Prepare desk or ship equipment');
      const row = page.locator('#task-' + t.id);
      await row.locator('summary', { hasText: 'Skip' }).click();
      await row.locator('form[action$="/skip"] input[name=reason]').fill('');
      await submitAndWait(page, row.getByRole('button', { name: 'Skip task' }));
      const e = await errorText(page);
      assert(e && /reason/i.test(e), 'refused: ' + e);
      const direct = await apiAs(page, 'POST', `/tasks/${t.id}/skip`, { form: { reason: '' } });
      assert(direct.status >= 400, 'direct skip without reason refused: ' + direct.status);
      const mid = (await onbTasks(page, 'onb_priya')).find((x) => x.id === t.id);
      assert(mid.status === 'Open', 'still open');
      const row2 = page.locator('#task-' + t.id);
      await row2.locator('summary', { hasText: 'Skip' }).click();
      await row2.locator('form[action$="/skip"] input[name=reason]').fill('Fully remote');
      await submitAndWait(page, row2.getByRole('button', { name: 'Skip task' }));
      await go(page, '/onboardings/onb_priya');
      const prog1 = (await page.locator('#progress').innerText()).trim();
      const after = (await onbTasks(page)).find((x) => x.id === t.id);
      const [d0, n0] = prog0.match(/\d+/g).map(Number);
      const [d1, n1] = prog1.match(/\d+/g).map(Number);
      assert(after.status === 'Skipped' && d1 === d0 + 1 && n1 === n0, `status ${after.status}, progress ${prog0} -> ${prog1}`);
      return `Skip with an empty reason: "${e}" (direct POST: HTTP ${direct.status}); task stayed Open. Skip with "Fully remote": "${after.statusFull}"; progress ${prog0} -> ${prog1}.`;
    },
  },
  {
    phase: 2,
    text: 'Completing the 30-day check-in without a note is refused; with a note, the note is visible to Maya and Dana but not to Jo Park (Leo\'s buddy).',
    fn: async ({ page }) => {
      const NOTE = 'Leo is settling in well; wants more time with the design system.';
      await signInAs(page, 'Maya Chen');
      const t = byTitle(await onbTasks(page, 'onb_leo'), '30-day check-in');
      const row = page.locator('#task-' + t.id);
      if (await row.locator('summary', { hasText: /Done|Complete/ }).count()) await row.locator('summary', { hasText: /Done|Complete/ }).first().click();
      await row.locator('textarea[name=note]').fill('');
      await submitAndWait(page, row.getByRole('button', { name: 'Complete check-in' }));
      const e = await errorText(page);
      assert(e && /note/i.test(e), 'refused: ' + e);
      const direct = await apiAs(page, 'POST', `/tasks/${t.id}/done`, { form: {} });
      assert(direct.status >= 400, 'direct complete without note refused ' + direct.status);
      assert((await onbTasks(page, 'onb_leo')).find((x) => x.id === t.id).status === 'Open', 'still open');
      const row2 = page.locator('#task-' + t.id);
      if (await row2.locator('summary', { hasText: /Done|Complete/ }).count()) await row2.locator('summary', { hasText: /Done|Complete/ }).first().click();
      await row2.locator('textarea[name=note]').fill(NOTE);
      await submitAndWait(page, row2.getByRole('button', { name: 'Complete check-in' }));
      await go(page, '/onboardings/onb_leo');
      const m = await mainText(page);
      assert(m.includes(NOTE), 'Maya sees note');
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/onboardings/onb_leo');
      assert((await mainText(page)).includes(NOTE), 'Dana sees note');
      await signInAs(page, 'Jo Park');
      const r = await page.goto(BASE + '/onboardings/onb_leo');
      const j = await page.content();
      assert(r.status() === 200 && (await mainText(page)).includes('Design system walkthrough'), 'Jo opens Leo onboarding');
      assert(!j.includes('settling in well'), 'Jo does not see note (page HTML)');
      const jt = (await onbTasks(page)).find((x) => x.id === t.id);
      return `Complete check-in with no note (Maya): "${e}"; direct POST: HTTP ${direct.status}. With a note: Maya and Dana see "${NOTE}" on Leo Grant's onboarding; Jo Park opens it (HTTP 200), sees the 30-day check-in as "${jt ? jt.statusFull : 'not listed'}", and the note text is not in the page HTML.`;
    },
  },
  {
    phase: 2,
    text: 'Cancelling Kai Brooks\'s onboarding requires a reason, makes it read-only, and emails everyone with open tasks without including the reason.',
    fn: async ({ page }) => {
      const REASON = 'Kai accepted another offer';
      await signInAs(page, 'Dana Ruiz');
      const tasks = await onbTasks(page, 'onb_kai');
      const owners = [...new Set(tasks.filter((t) => t.status === 'Open').map((t) => t.owner))].sort();
      await page.locator('#cancel input[name=reason]').fill('');
      await submitAndWait(page, page.locator('#cancel').getByRole('button', { name: 'Cancel onboarding' }));
      const e = await errorText(page);
      assert(e && /reason/i.test(e), 'reason required: ' + e);
      await go(page, '/onboardings/onb_kai');
      assert(!(await mainText(page)).includes('Cancelled'), 'not cancelled yet');
      await page.locator('#cancel input[name=reason]').fill(REASON);
      await submitAndWait(page, page.locator('#cancel').getByRole('button', { name: 'Cancel onboarding' }));
      await go(page, '/onboardings/onb_kai');
      const h1 = (await page.locator('main h1').innerText()).trim();
      assert(/Cancelled/.test(h1), 'status ' + h1);
      const btns = await page.locator('main tr[id^="task-"] button').count();
      assert(btns === 0 && (await page.locator('form[action$="/start-date"]').count()) === 0, 'no actions on read-only onboarding: ' + btns);
      const tid = tasks.find((t) => t.status === 'Open').id;
      const d = await apiAs(page, 'POST', `/tasks/${tid}/done`, { form: {} });
      assert(d.status >= 400, 'direct done on cancelled refused ' + d.status);
      const mails = (await outboxRows(page)).filter((m) => m.kind.startsWith('Cancel'));
      assert(mails.every((m) => m.subject === 'Onboarding cancelled: Kai Brooks'), 'subjects');
      assert(mails.every((m) => !m.body.includes('another offer') && !m.subject.includes('another offer')), 'no reason in emails');
      const to = mails.map((m) => m.to).sort();
      const expected = owners.filter((o) => o !== 'Kai Brooks');
      assert(JSON.stringify(to) === JSON.stringify(expected), `recipients ${to} vs open-task owners ${owners}`);
      return `Cancel with no reason: "${e}". With "${REASON}": header "${h1}", no task buttons or Move start date, direct Done on a Kai task: HTTP ${d.status} "${d.msg}". Outbox: ${mails.length} "Onboarding cancelled: Kai Brooks" emails to ${to.join(', ')} (every owner of an open task except Kai Brooks, the new hire), none containing the reason.`;
    },
  },
];
