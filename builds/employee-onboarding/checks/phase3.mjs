import { go, text, mainText, assert, apiAs, signInAs, submitAndWait, errorText, BASE } from './lib.mjs';
import { onbTasks, byTitle } from './phase2.mjs';

async function firstWeeks(page) {
  await go(page, '/');
  const own = [];
  for (const g of ['overdue', 'to-do', 'done']) {
    const rows = page.locator(`#my-own-tasks #group-${g} tbody tr`);
    for (let i = 0; i < (await rows.count()); i++) own.push({ group: g, title: (await rows.nth(i).locator('td[data-label="Task"]').innerText()).trim() });
  }
  const others = [];
  const rows = page.locator('#others tbody tr');
  for (let i = 0; i < (await rows.count()); i++) {
    const r = rows.nth(i);
    const c = async (l) => (await r.locator(`td[data-label="${l}"]`).innerText()).trim();
    others.push({ title: await c('Task'), who: await c('Who'), done: await c('Done') });
  }
  return { h1: (await page.locator('main h1').innerText()).trim(), welcome: (await text(page, '#welcome')).trim(), own, others };
}

const NOTE = 'Leo is settling in well; wants more time with the design system.';
const REASON = 'Goals already set in the design team plan';

export const checks = [
  {
    phase: 3,
    text: 'Signed in as Leo Grant, My first weeks shows his manager Maya Chen and buddy Jo Park, his own tasks, and "What others are doing for you" with titles, first names and done or not.',
    fn: async ({ page }) => {
      await signInAs(page, 'Leo Grant');
      const v = await firstWeeks(page);
      assert(v.h1 === 'My first weeks', 'home is My first weeks: ' + v.h1);
      assert(v.welcome.includes('Maya Chen') && v.welcome.includes('Jo Park'), 'welcome: ' + v.welcome);
      const ownTitles = v.own.map((o) => o.title).sort();
      assert(JSON.stringify(ownTitles) === JSON.stringify(['Complete security training', 'Sign in and read the handbook']), 'own tasks ' + ownTitles);
      assert(v.others.length === 13, '13 others, got ' + v.others.length);
      const FIRST = ['Maya', 'Ben', 'Dana', 'Jo'];
      for (const o of v.others) {
        assert(FIRST.includes(o.who), 'first name only: ' + o.who);
        assert(o.done === 'Done' || o.done === 'Not yet', 'done or not: ' + o.done);
      }
      assert((await page.locator('#others thead th').allInnerTexts()).length === 3, 'three columns only');
      const html = await page.locator('main').innerHTML();
      assert(!/Maya Chen<\/td>|Ben Cho|Dana Ruiz/.test(html.replace(/<strong class="manager">Maya Chen<\/strong>/, '')), 'no full names of others in list');
      const goals = v.others.find((o) => o.title === 'Set 30-60-90 day goals');
      const laptop = v.others.find((o) => o.title === 'Order laptop');
      return `Heading "My first weeks"; welcome: "${v.welcome}". His own tasks: ${v.own.map((o) => `${o.title} (${o.group})`).join(', ')}. "What others are doing for you": ${v.others.length} rows with only Task, Who, Done, e.g. "${laptop.title} | ${laptop.who} | ${laptop.done}", "${goals.title} | ${goals.who} | ${goals.done}"; names used: ${[...new Set(v.others.map((o) => o.who))].join(', ')}.`;
    },
  },
  {
    phase: 3,
    text: 'Leo completes "Complete security training" and it disappears from his overdue list.',
    fn: async ({ page }) => {
      await signInAs(page, 'Leo Grant');
      await go(page, '/');
      const row = page.locator('#my-own-tasks #group-overdue tbody tr', { has: page.locator('td[data-label="Task"]', { hasText: 'Complete security training' }) });
      assert((await row.count()) === 1, 'in overdue before');
      await submitAndWait(page, row.getByRole('button', { name: 'Done', exact: true }));
      const v = await firstWeeks(page);
      const od = v.own.filter((o) => o.group === 'overdue');
      assert(od.length === 0, 'overdue now ' + od.map((o) => o.title));
      const done = v.own.find((o) => o.title === 'Complete security training');
      assert(done && done.group === 'done', 'listed as done');
      const tag = (await text(page, '#group-overdue h3')).trim();
      return `Before: Overdue listed "Complete security training". After Done: Overdue section "${tag}" is empty and the task is under Done.`;
    },
  },
  {
    phase: 3,
    text: 'Signed in as Maya, completing Leo\'s 30-day check-in with a note works. Signed in as Leo again, he cannot see that note or any skip reason, and a direct request for his onboarding\'s check-in note is refused.',
    fn: async ({ page }) => {
      await signInAs(page, 'Maya Chen');
      const tasks = await onbTasks(page, 'onb_leo');
      const ci = byTitle(tasks, '30-day check-in');
      const row = page.locator('#task-' + ci.id);
      await row.locator('summary', { hasText: 'Done' }).click();
      await row.locator('textarea[name=note]').fill(NOTE);
      await submitAndWait(page, row.getByRole('button', { name: 'Complete check-in' }));
      await go(page, '/onboardings/onb_leo');
      assert((await mainText(page)).includes(NOTE), 'Maya sees the note after completing');
      const ciStatus = (await onbTasks(page)).find((x) => x.id === ci.id).statusFull;
      // a skip reason exists on Leo's onboarding too
      const g = byTitle(await onbTasks(page), 'Set 30-60-90 day goals');
      const grow = page.locator('#task-' + g.id);
      await grow.locator('summary', { hasText: 'Skip' }).click();
      await grow.locator('form[action$="/skip"] input[name=reason]').fill(REASON);
      await submitAndWait(page, grow.getByRole('button', { name: 'Skip task' }));
      assert((await onbTasks(page, 'onb_leo')).find((x) => x.id === g.id).status === 'Skipped', 'skipped');

      await signInAs(page, 'Leo Grant');
      await go(page, '/');
      const home = await page.content();
      assert(!home.includes('settling in') && !home.includes(REASON), 'home has no note or reason');
      const api = await apiAs(page, 'GET', '/api/my-first-weeks');
      assert(api.status === 200 && !api.raw.includes('settling in') && !api.raw.includes(REASON), 'screen API has no note or reason');
      const noteReq = await apiAs(page, 'GET', `/api/tasks/${ci.id}/check-in-note`);
      assert(noteReq.status === 403 && !noteReq.raw.includes('settling in'), 'note request refused: ' + noteReq.status);
      const onb = await apiAs(page, 'GET', '/onboardings/onb_leo');
      assert(onb.status >= 400 && !onb.raw.includes('settling in') && !onb.raw.includes(REASON), 'onboarding screen refused ' + onb.status);
      const fw = await apiAs(page, 'GET', '/my-first-weeks');
      assert(!fw.raw.includes('settling in') && !fw.raw.includes(REASON), 'first weeks page');
      return `Maya completed the 30-day check-in with "${NOTE}" ("${ciStatus}") and skipped "Set 30-60-90 day goals" with "${REASON}". As Leo: My first weeks HTML and GET /api/my-first-weeks (HTTP ${api.status}) contain neither text; GET /api/tasks/${ci.id}/check-in-note -> HTTP ${noteReq.status} "${noteReq.msg}"; GET /onboardings/onb_leo -> HTTP ${onb.status} "${onb.msg.slice(0, 100)}".`;
    },
  },
  {
    phase: 3,
    text: 'Leo opening Priya Nair\'s onboarding URL returns Not found.',
    fn: async ({ page }) => {
      await signInAs(page, 'Leo Grant');
      const r = await page.goto(BASE + '/onboardings/onb_priya');
      const t = await mainText(page);
      assert(r.status() === 404 && t.includes('Not found') && !t.includes('Priya'), `${r.status()} ${t.slice(0, 100)}`);
      return `As Leo Grant: /onboardings/onb_priya -> HTTP ${r.status()} "${t.slice(0, 60)}"; no Priya Nair details on the page.`;
    },
  },
];
