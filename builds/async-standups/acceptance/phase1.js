const { BASE, EMAIL, assert, norm, signInAs, text, has, post } = require('./lib');

const PEOPLE_ZONES = {
  dana: 'America/New_York', ana: 'America/New_York', sam: 'America/New_York', ben: 'America/New_York',
  lee: 'America/Los_Angeles', priya: 'Asia/Kolkata', maya: 'Europe/London', jo: 'Europe/London', tom: 'Europe/London',
};

async function previewRow(page, name) {
  const g = async (k) => norm(await page.getByTestId(`preview-${k}-${name}`).innerText());
  const note = (await page.getByTestId(`preview-note-${name}`).count()) ? await g('note') : '';
  return { date: await g('date'), prompt: await g('prompt'), due: await g('due'), utc: await g('prompt-utc'), zone: await g('zone'), note };
}

module.exports = [
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'ana');
      await page.goto(BASE + '/admin/people');
      const rows = page.locator('[data-testid^="person-row-"]');
      const n = await rows.count();
      const out = [];
      let active = 0;
      for (const [who, zone] of Object.entries(PEOPLE_ZONES)) {
        const e = EMAIL[who];
        const z = await text(page, `person-time-zone-${e}`);
        const a = await text(page, `person-active-${e}`);
        const adm = await text(page, `person-admin-${e}`);
        assert(z === zone, `${e} zone ${z} != ${zone}`);
        if (a === 'Active') active++;
        const shouldAdmin = who === 'dana' || who === 'ana';
        assert(shouldAdmin ? /Admin/.test(adm) : !/Admin/.test(adm), `${e} admin flag "${adm}"`);
        out.push(`${await text(page, `person-name-${e}`)} ${z}${adm ? ' Admin' : ''}`);
      }
      assert(n === 9 && active === 9, `9 active rows, got ${n} rows / ${active} active`);
      return `Admin → People shows ${n} rows, all Active ("${await text(page, 'people-active-count')}"): ${out.join('; ')}.`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'jo');
      await page.goto(BASE + '/standups');
      const navAdmin = await has(page, 'nav-admin');
      const resp = await page.goto(BASE + '/admin/people');
      const h = await text(page, 'admins-only');
      assert(h === 'Admins only', `heading ${h}`);
      const r = await post(page, '/admin/people', { name: 'Eve Test', email: 'eve@tidewater.example', time_zone: 'Europe/London', is_admin: false });
      assert(r.status >= 400 && r.status < 500 && r.body.includes('Admins only'), `direct add refused: ${r.status} ${r.body}`);
      const r2 = await post(page, `/admin/people/${EMAIL.tom}`, { name: 'Tom Changed' });
      assert(r2.status >= 400 && r2.body.includes('Admins only'), `direct edit refused: ${r2.status} ${r2.body}`);
      return `Jo has no Admin link in the nav (${navAdmin ? 'present' : 'absent'}); /admin/people opened by URL returns ${resp.status()} with heading "${h}". Direct POST /admin/people (add Eve Test) → ${r.status} ${r.body}; direct POST to save Tom Bennett → ${r2.status} ${r2.body}.`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/standups');
      const benRows = await page.locator('[data-testid^="standup-row-"]').allInnerTexts();
      assert(benRows.length === 1 && /Product daily/.test(benRows[0]), `Ben sees only Product daily: ${benRows}`);
      const resp = await page.goto(BASE + '/standups/leadership-weekly/settings');
      const nf = await text(page, 'not-found');
      assert(nf === 'Not found' && resp.status() === 404, `Not found: ${resp.status()} ${nf}`);
      await signInAs(page, 'ana');
      await page.goto(BASE + '/standups');
      const anaRows = await page.locator('[data-testid^="standup-row-"]').allInnerTexts();
      assert(anaRows.length === 2 && anaRows.some((r) => /Leadership weekly/.test(r)) && anaRows.some((r) => /Product daily/.test(r)), `Ana sees both: ${anaRows}`);
      return `Ben's Standups list: ${benRows.map(norm).join(' | ')}. Leadership weekly settings by URL → ${resp.status()} "${nf}". Ana's list: ${anaRows.map(norm).join(' | ')}.`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'sam');
      await page.goto(BASE + '/standups/product-daily/settings');
      const rows = await page.locator('[data-testid^="preview-row-"]').count();
      assert(rows === 7, `7 preview rows, got ${rows}`);
      assert((await page.getByTestId('preview-row-Dana Ruiz').count()) === 0, 'Dana not listed');
      const exp = {
        'Lee Park': ['Wed 14 Oct', '09:30', '16:30 UTC'], 'Priya Nair': ['Thu 15 Oct', '09:30', '04:00 UTC'],
        'Maya Chen': ['Thu 15 Oct', '09:30', '08:30 UTC'], 'Jo Park': ['Thu 15 Oct', '09:30', '08:30 UTC'],
        'Sam Okafor': ['Thu 15 Oct', '09:30', '13:30 UTC'], 'Ben Cho': ['Thu 15 Oct', '09:30', '13:30 UTC'],
        'Tom Bennett': ['Mon 19 Oct', '09:30', '08:30 UTC'],
      };
      const ev = [];
      for (const [name, [d, p, u]] of Object.entries(exp)) {
        const r = await previewRow(page, name);
        assert(r.date === d && r.prompt === p && r.utc === u, `${name}: ${JSON.stringify(r)}`);
        ev.push(`${name} ${r.date} ${r.prompt} ${r.utc}${r.note ? ' ' + r.note : ''}`);
      }
      const tom = await previewRow(page, 'Tom Bennett');
      assert(tom.note === 'Away until Fri 16 Oct', `Tom note: ${tom.note}`);
      return `Product daily preview has 7 rows, no Dana Ruiz: ${ev.join('; ')}.`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'ana');
      await page.goto(BASE + '/standups/leadership-weekly/settings');
      const ev = [];
      for (const [name, p, d, z] of [['Dana Ruiz', '08:00', '10:00', 'America/New_York'], ['Sam Okafor', '08:00', '10:00', 'America/New_York'], ['Maya Chen', '13:00', '15:00', 'Europe/London']]) {
        const r = await previewRow(page, name);
        assert(r.date === 'Mon 19 Oct' && r.prompt === p && r.due === d && r.zone === z && r.utc === '12:00 UTC', `${name}: ${JSON.stringify(r)}`);
        ev.push(`${name} (${r.zone}) ${r.date} prompt ${r.prompt} due ${r.due}, ${r.utc}`);
      }
      const n = await page.locator('[data-testid^="preview-row-"]').count();
      assert(n === 3, `3 rows, got ${n}`);
      return `Leadership weekly preview as Ana: ${ev.join('; ')}.`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'sam');
      await page.goto(BASE + '/standups/product-daily/settings');
      await page.getByTestId('settings-due-time').fill('09:00');
      await page.getByTestId('settings-save').click();
      await page.waitForLoadState('load');
      const e1 = await text(page, 'error-message');
      assert(e1.includes('The due time must be later than the prompt time.'), `due: ${e1}`);
      await page.goto(BASE + '/standups/product-daily/settings');
      await page.getByTestId('new-question-text').fill('Any other blockers?');
      await page.getByTestId('new-question-kind').selectOption('blocker');
      await page.getByTestId('new-question-add').click();
      await page.waitForLoadState('load');
      const e2 = await text(page, 'error-message');
      assert(e2.includes('A standup can have only one blocker question.'), `blocker: ${e2}`);
      await page.goto(BASE + '/standups/product-daily/settings');
      await page.getByTestId('settings-reminder-minutes').fill('180');
      await page.getByTestId('settings-save').click();
      await page.waitForLoadState('load');
      const e3 = await text(page, 'error-message');
      assert(e3.includes('The reminder must come before the due time.'), `reminder: ${e3}`);
      await signInAs(page, 'ben');
      await page.goto(BASE + '/standups/product-daily/settings');
      const ro = await has(page, 'settings-read-only');
      const saveBtn = await page.getByTestId('settings-save').count();
      const addQ = await page.getByTestId('new-question-add').count();
      assert(ro && saveBtn === 0 && addQ === 0, `read only: ${ro} save ${saveBtn} addQ ${addQ}`);
      const r = await post(page, '/standups/product-daily/settings', { due_time: '13:00' });
      assert(r.status === 403 && r.body.includes('Only managers of Product daily and admins can change this standup.'), `direct: ${r.status} ${r.body}`);
      return `As Sam: due 09:00 → "${e1}"; second blocker question → "${e2}"; reminder 180 → "${e3}". As Ben the page is read-only ("${await text(page, 'settings-read-only')}", no Save or Add question buttons) and a direct POST changing the due time → ${r.status} ${r.body}.`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'ana');
      await page.goto(BASE + '/admin/people');
      await page.getByTestId(`person-deactivate-${EMAIL.tom}`).click();
      await page.waitForLoadState('load');
      const st = await text(page, `person-active-${EMAIL.tom}`);
      assert(st === 'Inactive', `Tom inactive: ${st}`);
      await page.goto(BASE + '/standups/product-daily/settings');
      const mem = await page.getByTestId(`member-row-${EMAIL.tom}`).count();
      const prev = await page.getByTestId('preview-row-Tom Bennett').count();
      assert(mem === 0 && prev === 0, `Tom removed: members ${mem}, preview ${prev}`);
      // Sign out, then sign in as Tom through the sign-in form
      await page.getByTestId('sign-out').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/signin');
      await page.getByTestId('signin-email').fill(EMAIL.tom);
      await page.getByTestId('signin-submit').click();
      await page.waitForLoadState('load');
      const se = await text(page, 'signin-error');
      assert(se === 'Ask an admin to add you.', `Tom sign in: ${se}`);
      const r0 = await post(page, '/dev/sign-in-as', { email: EMAIL.tom });
      assert(r0.status === 403 && r0.body.includes('Ask an admin to add you.'), `dev sign-in-as Tom: ${r0.status} ${r0.body}`);
      await signInAs(page, 'ana');
      await page.goto(BASE + '/admin/people');
      await page.getByTestId(`person-edit-${EMAIL.dana}`).click();
      await page.getByTestId(`person-edit-admin-${EMAIL.dana}`).uncheck();
      await page.getByTestId(`person-save-${EMAIL.dana}`).click();
      await page.waitForLoadState('load');
      const da = await text(page, `person-admin-${EMAIL.dana}`);
      assert(!/Admin/.test(da), `Dana not admin: ${da}`);
      await page.getByTestId(`person-edit-${EMAIL.ana}`).click();
      await page.getByTestId(`person-edit-admin-${EMAIL.ana}`).uncheck();
      await page.getByTestId(`person-save-${EMAIL.ana}`).click();
      await page.waitForLoadState('load');
      const e = await text(page, 'error-message');
      assert(e.includes('At least one active admin is needed.'), `own admin: ${e}`);
      await page.goto(BASE + '/admin/people');
      const aa = await text(page, `person-admin-${EMAIL.ana}`);
      assert(/Admin/.test(aa), `Ana still admin: ${aa}`);
      return `Ana deactivated Tom Bennett (row now "${st}"); he is gone from Product daily's members and schedule preview. Signing in as tom@tidewater.example → "${se}" (dev sign-in-as → ${r0.status}). Ana removed Dana's admin flag (cell now "${da}"); unticking her own → "${e}", and Ana stays "${aa}".`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await page.goto(BASE + '/signin');
      const c0 = await text(page, 'dev-clock');
      assert(c0 === 'Now: Wed 14 Oct 2026, 14:00 UTC', `clock: ${c0}`);
      await page.getByTestId('dev-clock-plus-hour').click();
      await page.waitForLoadState('load');
      const c1 = await text(page, 'dev-clock');
      assert(c1 === 'Now: Wed 14 Oct 2026, 15:00 UTC', `+1h: ${c1}`);
      await page.getByTestId('dev-reset').click();
      await page.waitForLoadState('load');
      const c2 = await text(page, 'dev-clock');
      assert(c2 === 'Now: Wed 14 Oct 2026, 14:00 UTC', `reset clock: ${c2}`);
      await signInAs(page, 'ana');
      await page.goto(BASE + '/admin/people');
      const tom = await text(page, `person-active-${EMAIL.tom}`);
      const dana = await text(page, `person-admin-${EMAIL.dana}`);
      assert(tom === 'Active' && /Admin/.test(dana), `Tom ${tom}, Dana ${dana}`);
      await page.goto(BASE + '/standups/product-daily/settings');
      const mem = await page.getByTestId(`member-row-${EMAIL.tom}`).count();
      assert(mem === 1, 'Tom is a Product daily member again');
      return `Toolbar read "${c0}", after +1 hour "${c1}", after Reset to seed data "${c2}". After the reset Tom Bennett is "${tom}" and a Product daily member again, and Dana Ruiz is "${dana}".`;
    },
  },
];
