import { go, text, mainText, assert, apiAs, signInAs, submitAndWait, errorText, clockText, reset, idFromHref } from './lib.mjs';

export async function peopleRows(page) {
  await go(page, '/admin/people');
  const rows = page.locator('#people tbody tr');
  const out = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const r = rows.nth(i);
    const cell = async (l) => (await r.locator(`td[data-label="${l}"]`).innerText()).trim();
    out.push({ name: await cell('Name'), email: await cell('Email'), team: await cell('Team'), admin: await cell('Admin'), active: await cell('Active'), slack: await cell('Slack'), href: await r.locator('td[data-label=Name] a').getAttribute('href') });
  }
  return out;
}

async function collectionRows(page) {
  await go(page, '/admin/collections');
  const rows = page.locator('#collections tbody tr');
  const out = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const r = rows.nth(i);
    const cell = async (l) => (await r.locator(`td[data-label="${l}"]`).innerText()).trim();
    out.push({ name: await cell('Name'), vis: await cell('Visible to'), editors: await cell('Editors'), href: await r.locator('td[data-label=Name] a').getAttribute('href') });
  }
  return out;
}

async function openCollection(page, name) {
  const rows = await collectionRows(page);
  const c = rows.find((r) => r.name === name);
  assert(c, 'collection ' + name);
  await go(page, c.href);
  return c;
}

async function editPerson(page, name, change) {
  const rows = await peopleRows(page);
  const p = rows.find((r) => r.name === name);
  assert(p, 'person ' + name);
  await go(page, p.href);
  await change(page.locator('main form.panel'));
  await submitAndWait(page, page.locator('main form.panel').getByRole('button', { name: 'Save' }));
  return errorText(page);
}

const TEAMS = { 'Dana Ruiz': 'Operations', 'Ana Lima': 'Operations', 'Ben Cho': 'Operations', 'Sam Okafor': 'Engineering', 'Jo Park': 'Engineering', 'Rosa Quinn': 'Sales', 'Lee Park': 'Sales', 'Priya Nair': 'Support', 'Tom Bennett': 'Support', 'Maya Chen': 'Design', 'Kai Brooks': 'Operations' };

export const checks = [
  {
    phase: 1,
    text: 'Signed in as Dana, Admin → People lists 11 people: 10 active and Kai Brooks inactive, with the teams from section 15, Dana Ruiz and Ben Cho as admins, and Maya Chen\'s Slack shown as "not linked".',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const rows = await peopleRows(page);
      assert(rows.length === 11, '11 people, got ' + rows.length);
      const inactive = rows.filter((r) => r.active === 'inactive').map((r) => r.name);
      assert(inactive.length === 1 && inactive[0] === 'Kai Brooks', 'only Kai inactive: ' + inactive);
      for (const r of rows) assert(TEAMS[r.name] === r.team, `${r.name} team ${r.team}`);
      const admins = rows.filter((r) => r.admin === 'admin').map((r) => r.name).sort();
      assert(admins.join(',') === 'Ben Cho,Dana Ruiz', 'admins ' + admins);
      const maya = rows.find((r) => r.name === 'Maya Chen');
      assert(maya.slack === 'not linked', 'Maya slack ' + maya.slack);
      return `11 rows (10 active, Kai Brooks inactive); teams match section 15; admins: ${admins.join(', ')}; Maya Chen Slack: "${maya.slack}"`;
    },
  },
  {
    phase: 1,
    text: 'Signed in as Jo, Admin → People shows "Admins only" (also when opened by URL) and a direct request to save a person is refused.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const tom = (await peopleRows(page)).find((r) => r.name === 'Tom Bennett');
      await signInAs(page, 'Jo Park');
      const nav = await text(page, 'header nav');
      await go(page, '/admin/people');
      const t = await mainText(page);
      assert(t.includes('Admins only'), 'Admins only shown: ' + t.slice(0, 200));
      assert(!t.includes('tom@pinecrest.example'), 'no people listed');
      const r = await apiAs(page, 'POST', tom.href, { form: { name: 'Tom Hacked', email: 'tom@pinecrest.example', team_id: '', is_admin: '1' } });
      assert(r.status === 403, 'direct save refused, got ' + r.status);
      await signInAs(page, 'Dana Ruiz');
      const tom2 = (await peopleRows(page)).find((x) => x.email === 'tom@pinecrest.example');
      assert(tom2.name === 'Tom Bennett' && tom2.admin !== 'admin', 'Tom unchanged');
      return `Nav for Jo: "${nav}". /admin/people by URL shows "Admins only". Direct POST ${tom.href} as Jo: HTTP ${r.status} "${r.msg}"; Tom Bennett unchanged (name, not admin).`;
    },
  },
  {
    phase: 1,
    text: 'Admin → Collections lists IT & Accounts (everyone; Ben Cho, Sam Okafor, Kai Brooks (inactive)), People & Policies (everyone; Ana Lima, Dana Ruiz), Sales playbook (Sales; Rosa Quinn, Lee Park) and Finance (Operations; Ana Lima).',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const rows = await collectionRows(page);
      const want = { 'IT & Accounts': ['everyone', 'Ben Cho, Sam Okafor, Kai Brooks (inactive)'], 'People & Policies': ['everyone', 'Ana Lima, Dana Ruiz'], 'Sales playbook': ['Sales', 'Rosa Quinn, Lee Park'], Finance: ['Operations', 'Ana Lima'] };
      assert(rows.length === 4, '4 collections');
      for (const r of rows) {
        const w = want[r.name];
        assert(w && w[0] === r.vis && w[1] === r.editors, `${r.name}: ${r.vis}; ${r.editors}`);
      }
      return rows.map((r) => `${r.name} (${r.vis}; ${r.editors})`).join(' | ');
    },
  },
  {
    phase: 1,
    text: 'Adding Jo Park as an editor of Sales playbook is refused with "Jo Park can\'t see Sales playbook, so they can\'t edit it." Changing Finance to be visible to Sales only is refused with "Ana Lima edits Finance and couldn\'t see it any more. Remove them as an editor first."',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await openCollection(page, 'Sales playbook');
      const f = page.locator('main form[action$="/editors"]');
      await f.locator('select[name=person_id]').selectOption({ label: 'Jo Park' });
      await submitAndWait(page, f.getByRole('button', { name: 'Add editor' }));
      const e1 = await errorText(page);
      assert(e1 === "Jo Park can't see Sales playbook, so they can't edit it.", 'msg1: ' + e1);
      const eds = await text(page, '#editors');
      assert(!eds.includes('Jo Park'), 'Jo not added');
      await openCollection(page, 'Finance');
      const p = page.locator('main form.panel');
      await p.locator('input[name=visibility][value=teams]').check();
      for (const t of ['Design', 'Engineering', 'Operations', 'Support']) await p.getByLabel(t, { exact: true }).uncheck();
      await p.getByLabel('Sales', { exact: true }).check();
      await submitAndWait(page, p.getByRole('button', { name: 'Save' }));
      const e2 = await errorText(page);
      assert(e2 === "Ana Lima edits Finance and couldn't see it any more. Remove them as an editor first.", 'msg2: ' + e2);
      const fin = (await collectionRows(page)).find((r) => r.name === 'Finance');
      assert(fin.vis === 'Operations', 'Finance unchanged: ' + fin.vis);
      return `Add Jo Park to Sales playbook: "${e1}" (editors still: ${eds}). Finance → Sales only: "${e2}"; Finance still visible to ${fin.vis}.`;
    },
  },
  {
    phase: 1,
    text: 'Deleting the Sales team is refused with "Sales has 2 people and is used by 1 collection, so it can\'t be deleted.", and deleting IT & Accounts with "IT & Accounts has 6 cards, so it can\'t be deleted."',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/admin/people');
      await submitAndWait(page, page.locator('tr[data-team="Sales"]').getByRole('button', { name: 'Delete' }));
      const e1 = await errorText(page);
      assert(e1 === "Sales has 2 people and is used by 1 collection, so it can't be deleted.", 'team msg: ' + e1);
      await go(page, '/admin/people');
      assert(await page.locator('tr[data-team="Sales"]').count() === 1, 'Sales still there');
      await openCollection(page, 'IT & Accounts');
      await submitAndWait(page, page.locator('main form[action$="/delete"]').getByRole('button'));
      const e2 = await errorText(page);
      assert(e2 === "IT & Accounts has 6 cards, so it can't be deleted.", 'collection msg: ' + e2);
      const still = (await collectionRows(page)).some((r) => r.name === 'IT & Accounts');
      assert(still, 'IT & Accounts still there');
      return `Delete Sales team: "${e1}". Delete IT & Accounts: "${e2}". Both still listed.`;
    },
  },
  {
    phase: 1,
    text: 'Dana removes Ben\'s admin flag, and removing her own is refused with "At least one active admin is needed." Deactivating Tom Bennett works, and signing in as Tom then shows "Ask an admin to add you."',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const e0 = await editPerson(page, 'Ben Cho', (f) => f.locator('input[name=is_admin]').uncheck());
      assert(!e0, 'Ben edit ok: ' + e0);
      let rows = await peopleRows(page);
      assert(rows.find((r) => r.name === 'Ben Cho').admin !== 'admin', 'Ben no longer admin');
      const e1 = await editPerson(page, 'Dana Ruiz', (f) => f.locator('input[name=is_admin]').uncheck());
      assert(e1 === 'At least one active admin is needed.', 'own admin msg: ' + e1);
      rows = await peopleRows(page);
      assert(rows.find((r) => r.name === 'Dana Ruiz').admin === 'admin', 'Dana still admin');
      await go(page, '/admin/people');
      await submitAndWait(page, page.locator('tr[data-person="tom@pinecrest.example"]').getByRole('button', { name: 'Deactivate' }));
      rows = await peopleRows(page);
      assert(rows.find((r) => r.name === 'Tom Bennett').active === 'inactive', 'Tom inactive');
      await signInAs(page, 'Tom Bennett', { expectOk: false });
      const t = await mainText(page);
      assert(t.includes('Ask an admin to add you.'), 'Tom sees: ' + t.slice(0, 200));
      const hdr = await text(page, 'header');
      assert(!hdr.includes('Tom Bennett'), 'Tom not signed in');
      return `Ben Cho admin flag removed. Dana removing her own: "${e1}" (still admin). Tom Bennett deactivated (Active: inactive). Signing in as Tom shows "Ask an admin to add you." and no signed-in name.`;
    },
  },
  {
    phase: 1,
    text: 'The toolbar shows "Today: Wed 14 Oct 2026, 09:00 (America/New_York)" and "+1 day" changes it to Thu 15 Oct. "Reset to seed data" sets it back, makes Ben an admin again and Tom active again.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const c0 = await clockText(page);
      assert(c0 === 'Today: Wed 14 Oct 2026, 09:00 (America/New_York)', 'clock ' + c0);
      await submitAndWait(page, page.locator('#dev-tools').getByRole('button', { name: '+1 day' }));
      const c1 = await clockText(page);
      assert(c1 === 'Today: Thu 15 Oct 2026, 09:00 (America/New_York)', 'after +1 ' + c1);
      await reset(page);
      const c2 = await clockText(page);
      assert(c2 === c0, 'after reset ' + c2);
      await signInAs(page, 'Dana Ruiz');
      const rows = await peopleRows(page);
      assert(rows.find((r) => r.name === 'Ben Cho').admin === 'admin', 'Ben admin again');
      assert(rows.find((r) => r.name === 'Tom Bennett').active === 'active', 'Tom active again');
      return `"${c0}" → +1 day → "${c1}" → reset → "${c2}"; Ben Cho admin again, Tom Bennett active again.`;
    },
  },
];
