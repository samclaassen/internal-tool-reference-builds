import { go, text, mainText, assert, apiAs, signInAs, submitAndWait, errorText } from './lib.mjs';

export async function templateCards(page) {
  await go(page, '/templates');
  const cards = page.locator('main section.card[id^="template-"]');
  const out = [];
  for (let i = 0; i < (await cards.count()); i++) {
    const c = cards.nth(i);
    const head = (await c.locator('h3').innerText()).replace(/\s+/g, ' ').trim();
    const rows = c.locator('tbody tr');
    const tasks = [];
    for (let j = 0; j < (await rows.count()); j++) {
      const r = rows.nth(j);
      const cell = async (l) => (await r.locator(`td[data-label="${l}"]`).innerText()).trim();
      tasks.push({ title: await cell('Task'), role: await cell('Role'), offset: await cell('Offset') });
    }
    out.push({ id: await c.getAttribute('id'), head, tasks });
  }
  return out;
}

const STANDARD = [
  ['Send welcome email and first-week schedule', 'Manager', -10], ['Order laptop', 'IT', -7],
  ['Create Google Workspace and Slack accounts', 'IT', -5], ['Add to payroll and benefits', 'People team', -5],
  ['Pick a buddy and introduce them', 'Manager', -3], ['Prepare desk or ship equipment', 'IT', -1],
  ['Welcome meeting and tour', 'Manager', 0], ['Sign in and read the handbook', 'New hire', 0],
  ['Coffee with your buddy', 'Buddy', 0], ['Set 30-60-90 day goals', 'Manager', 4],
  ['Complete security training', 'New hire', 4], ['30-day check-in', 'Manager', 30],
  ['60-day check-in', 'Manager', 60], ['90-day review', 'Manager', 90],
];
const offNum = (s) => (s.startsWith('0') ? 0 : parseInt(s.replace('+', ''), 10));

export const checks = [
  {
    phase: 1,
    text: 'Signed in as Dana, Templates shows Standard with 14 tasks and the Sales and Design add-ons, with each task\'s role and offset.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const cards = await templateCards(page);
      const std = cards.find((c) => c.head.startsWith('Standard'));
      assert(std && std.head.includes('Base'), 'Standard base card: ' + cards.map((c) => c.head));
      assert(std.tasks.length === 14 && std.head.includes('14 tasks'), 'Standard 14 tasks, got ' + std.tasks.length);
      std.tasks.forEach((t, i) => {
        const [title, role, off] = STANDARD[i];
        assert(t.title === title && t.role === role && offNum(t.offset) === off, `task ${i + 1}: ${JSON.stringify(t)} expected ${title}/${role}/${off}`);
      });
      const sales = cards.find((c) => c.head.startsWith('Sales'));
      const design = cards.find((c) => c.head.startsWith('Design'));
      assert(sales && sales.head.includes('Add-on') && design && design.head.includes('Add-on'), 'add-ons');
      assert(JSON.stringify(sales.tasks.map((t) => [t.title, t.role, offNum(t.offset)])) === JSON.stringify([['Shadow three sales calls', 'Buddy', 2], ['CRM training', 'New hire', 10]]), 'Sales tasks ' + JSON.stringify(sales.tasks));
      assert(JSON.stringify(design.tasks.map((t) => [t.title, t.role, offNum(t.offset)])) === JSON.stringify([['Design system walkthrough', 'Buddy', 2]]), 'Design tasks ' + JSON.stringify(design.tasks));
      return `Standard (Base template, "14 tasks"): ${std.tasks.map((t) => `${t.title} (${t.role}, ${t.offset})`).join('; ')}. Add-ons: Sales: ${sales.tasks.map((t) => `${t.title} (${t.role}, ${t.offset})`).join('; ')}; Design: ${design.tasks.map((t) => `${t.title} (${t.role}, ${t.offset})`).join('; ')}.`;
    },
  },
  {
    phase: 1,
    text: 'Signed in as Ben, Templates says "Only the people team can open this page." and a direct request to edit a template is refused.',
    fn: async ({ page }) => {
      await signInAs(page, 'Ben Cho');
      await go(page, '/templates');
      const t = await mainText(page);
      assert(t.includes('Only the people team can open this page.'), 'message: ' + t.slice(0, 200));
      assert(!t.includes('Order laptop'), 'no template tasks shown');
      const r = await apiAs(page, 'POST', '/templates/tpl_standard', { form: { name: 'Hacked by Ben', kind: 'base' } });
      assert(r.status === 403, 'direct edit refused, got ' + r.status);
      const r2 = await apiAs(page, 'POST', '/templates/tpl_standard/tasks/tt_standard_02', { form: { title: 'Hacked', owner_role: 'it', offset_days: '-7' } });
      assert(r2.status === 403, 'direct task edit refused, got ' + r2.status);
      await signInAs(page, 'Dana Ruiz');
      const std = (await templateCards(page)).find((c) => c.id === 'template-tpl_standard');
      assert(std.head.startsWith('Standard') && std.tasks[1].title === 'Order laptop', 'unchanged: ' + std.head);
      return `/templates as Ben: "${t.slice(0, 120)}". Direct POST /templates/tpl_standard (rename to "Hacked by Ben") as Ben: HTTP ${r.status} "${r.msg}"; direct POST to edit task "Order laptop": HTTP ${r2.status}. Signed in as Dana afterwards: template still "Standard", task 2 still "Order laptop".`;
    },
  },
  {
    phase: 1,
    text: 'Signing in as Priya Nair is refused with "Your account opens on" followed by her start date.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/admin/people');
      const row = page.locator('#person-per_priya');
      const start = (await row.locator('td[data-label="Start date"]').innerText()).trim();
      await signInAs(page, 'Priya Nair', { expectOk: false });
      const t = await mainText(page);
      const hdr = await text(page, 'header');
      assert(t.includes('Your account opens on ' + start), `refusal "${t.slice(0, 200)}" should name ${start}`);
      assert(!hdr.includes('Priya Nair'), 'not signed in');
      await go(page, '/');
      const t2 = await mainText(page);
      assert(!t2.includes('Order laptop') && (await text(page, 'header')).indexOf('Priya Nair') < 0, 'home not opened as Priya');
      return `Admin: People shows Priya Nair's start date ${start}. Sign in as Priya Nair: "${t.slice(0, 160)}"; header does not show her as signed in.`;
    },
  },
  {
    phase: 1,
    text: 'Deactivating Ben Cho is refused with a message naming his open tasks.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/admin/people/per_ben');
      await submitAndWait(page, page.locator('form[action="/admin/people/per_ben/deactivate"] button'));
      const e = await errorText(page);
      assert(/Reassign Ben Cho's \d+ open tasks first/.test(e), 'message: ' + e);
      for (const t of ['Order laptop', 'Create Google Workspace and Slack accounts', 'Prepare desk or ship equipment']) assert(e.includes(t), 'names ' + t + ': ' + e);
      await go(page, '/admin/people');
      const st = (await page.locator('#person-per_ben td[data-label="Status"]').innerText()).trim();
      assert(/active/i.test(st) && !/inactive/i.test(st), 'Ben still active: ' + st);
      return `Deactivate on Ben Cho as Dana: "${e}". Admin: People still shows Ben Cho ${st}.`;
    },
  },
];
