const { waitText, BASE, pickPerson, signInAs, api, txt, bodyText, eq, has, lacks, refused } = require('./lib');

const row = (page, slug) => page.getByTestId('person-row-' + slug);

module.exports = [
  async function c1(page) {
    await signInAs(page, 'Dana Ruiz');
    await page.goto(BASE + '/admin/people');
    const rows = page.locator('[data-testid^="person-row-"]');
    eq(await rows.count(), 9);
    for (let i = 0; i < 9; i++) eq(await txt(rows.nth(i).getByTestId('person-active')), 'Active');
    eq(await txt(row(page, 'dana-ruiz').getByTestId('person-role')), 'admin');
    eq(await txt(row(page, 'dana-ruiz').getByTestId('person-on-schedule')), 'No');
    eq(await txt(row(page, 'ana-lima').getByTestId('person-role')), 'planner');
    let members = 0;
    for (let i = 0; i < 9; i++) if ((await txt(rows.nth(i).getByTestId('person-role'))) === 'member') members++;
    eq(members, 7);
    const hours = { 'dana-ruiz': 40, 'ana-lima': 40, 'maya-chen': 40, 'sam-okafor': 40, 'lee-park': 40, 'tom-bennett': 40, 'jo-park': 24, 'ben-cho': 32, 'priya-nair': 30 };
    for (const [s, h] of Object.entries(hours)) eq(await txt(row(page, s).getByTestId('person-weekly-hours')), `${h} h a week`);
    return 'Admin → People: 9 rows, all Active; Dana admin / not on schedule; Ana planner; 7 members; weekly hours 40/40/40/40/40/40/24/32/30 as listed.';
  },
  async function c2(page) {
    const ev = [];
    for (const who of ['Maya Chen', 'Ana Lima']) {
      await signInAs(page, who);
      lacks(await bodyText(page), 'nav-admin');
      eq(await page.getByTestId('nav-admin').count(), 0);
      for (const p of ['/admin/people', '/admin/skills', '/admin/holidays']) {
        await page.goto(BASE + p);
        eq(await txt(page.getByTestId('page-error')), 'Admins only.');
      }
      const people = (await (await page.request.get(BASE + '/api/dev/people')).json());
      const priya = (people.people || people).find(p => p.name === 'Priya Nair');
      const r = await api(page, 'PATCH', '/api/admin/people/' + priya.id, { hours: { fri: 4 } });
      refused(r, 'Admins only.');
      const r2 = await api(page, 'POST', '/api/admin/people', { name: 'X Y', email: 'x@larkspur.example' });
      refused(r2, 'Admins only.');
      ev.push(`${who}: 3 admin pages show "Admins only."; PATCH/POST person → ${r.status} "${r.json.error}"`);
    }
    await signInAs(page, 'Dana Ruiz');
    for (const p of ['/admin/people', '/admin/skills', '/admin/holidays']) {
      const resp = await page.goto(BASE + p);
      eq(resp.status(), 200);
      eq(await page.getByTestId('page-error').count() ? await txt(page.getByTestId('page-error')) : '', '');
    }
    ev.push('Dana: all three open (200).');
    return ev.join(' ');
  },
  async function c3(page) {
    await signInAs(page, 'Dana Ruiz');
    await page.goto(BASE + '/admin/people');
    const err = page.getByTestId('person-form-error');
    const tryFri = async (v) => {
      await page.getByTestId('person-edit-priya-nair').click();
      await page.getByTestId('person-form-fri').fill(v);
      await page.getByTestId('person-form-save').click();
      await page.waitForTimeout(300);
      return txt(err);
    };
    eq(await tryFri('25'), 'Enter 0 to 24 hours a day, in steps of 0.25.');
    eq(await tryFri('6.1'), 'Enter 0 to 24 hours a day, in steps of 0.25.');
    await page.getByTestId('person-edit-priya-nair').click();
    for (const d of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) await page.getByTestId('person-form-' + d).fill('0');
    await page.getByTestId('person-form-save').click();
    await page.waitForTimeout(300);
    eq(await txt(err), 'Someone on the schedule needs at least one working day.');
    await page.getByTestId('person-edit-priya-nair').click();
    await page.getByTestId('person-form-fri').fill('4');
    await Promise.all([page.waitForEvent('load'), page.getByTestId('person-form-save').click()]);
    eq(await txt(row(page, 'priya-nair').getByTestId('person-weekly-hours')), '28 h a week');
    return 'Fri 25 and 6.1 → "Enter 0 to 24 hours a day, in steps of 0.25."; all 0 → "Someone on the schedule needs at least one working day."; Fri 4 saved → "28 h a week".';
  },
  async function c4(page) {
    await signInAs(page, 'Dana Ruiz');
    await page.goto(BASE + '/admin/skills');
    const expected = [['Backend', 2], ['Branding', 2], ['Copywriting', 1], ['Frontend', 3], ['Illustration', 1], ['Project management', 1], ['Strategy', 1], ['UI design', 2]];
    const rows = page.locator('[data-testid^="skill-row-"]');
    eq(await rows.count(), 8);
    for (let i = 0; i < 8; i++) {
      eq(await txt(rows.nth(i).getByTestId('skill-name')), expected[i][0]);
      eq(await txt(rows.nth(i).getByTestId('skill-count')), String(expected[i][1]));
    }
    await page.getByTestId('skill-name-input').fill('ui design');
    await page.getByTestId('skill-add').click();
    await page.waitForTimeout(300);
    eq(await txt(page.getByTestId('skills-error')), "There's already a skill called UI design.");
    await page.getByTestId('skill-delete-illustration').click();
    await waitText(page.getByTestId('skill-delete-question'), 'Remove Illustration from 1 person?');
    await Promise.all([page.waitForEvent('load'), page.getByTestId('skill-delete-confirm').click()]);
    await page.goto(BASE + '/admin/people');
    eq(await txt(row(page, 'jo-park').getByTestId('person-skills')), 'UI design');
    return 'Skills list Backend 2, Branding 2, Copywriting 1, Frontend 3, Illustration 1, Project management 1, Strategy 1, UI design 2; "ui design" refused with the message; delete asked "Remove Illustration from 1 person?"; Jo Park skills now "UI design".';
  },
  async function c5(page) {
    await signInAs(page, 'Dana Ruiz');
    await page.goto(BASE + '/admin/people');
    const perr = page.getByTestId('people-error');
    await page.getByTestId('person-deactivate-lee-park').click();
    await page.waitForTimeout(300);
    eq(await txt(perr), 'Lee Park has 1 booking that runs this week or later. End or delete it first.');
    await page.getByTestId('person-edit-ben-cho').click();
    await page.getByTestId('person-form-on-schedule').uncheck();
    await page.getByTestId('person-form-save').click();
    await page.waitForTimeout(300);
    eq(await txt(page.getByTestId('person-form-error')), 'Ben Cho has 2 bookings that run this week or later. End or delete them first.');
    await page.goto(BASE + '/admin/people');
    await page.getByTestId('person-edit-dana-ruiz').click();
    await page.getByTestId('person-form-role').selectOption('planner');
    await page.getByTestId('person-form-save').click();
    await page.waitForTimeout(300);
    eq(await txt(page.getByTestId('person-form-error')), 'There must be at least one active admin.');
    await page.goto(BASE + '/admin/people');
    await Promise.all([page.waitForEvent('load'), page.getByTestId('person-deactivate-tom-bennett').click()]);
    eq(await txt(row(page, 'tom-bennett').getByTestId('person-active')), 'Inactive');
    await pickPerson(page, 'Tom Bennett');
    await page.getByTestId('dev-sign-in-button').click();
    await page.waitForTimeout(800);
    has(await bodyText(page), 'Ask an admin to add you.');
    return 'Lee, Ben and Dana refusals show the exact messages; Tom deactivated → "Inactive"; sign in as Tom shows "Ask an admin to add you."';
  },
  async function c6(page) {
    await signInAs(page, 'Dana Ruiz');
    await page.goto(BASE + '/admin/holidays?year=2026');
    const rows = page.locator('[data-testid^="holiday-row-"]');
    const got = [];
    for (let i = 0; i < await rows.count(); i++) got.push(`${await txt(rows.nth(i).getByTestId('holiday-date'))} ${await txt(rows.nth(i).getByTestId('holiday-name'))}`);
    eq(JSON.stringify(got), JSON.stringify(['Thu 26 Nov Thanksgiving', 'Fri 27 Nov Day after Thanksgiving', 'Fri 25 Dec Christmas Day']));
    await page.goto(BASE + '/admin/holidays?year=2027');
    const got2 = [];
    for (let i = 0; i < await rows.count(); i++) got2.push(`${await txt(rows.nth(i).getByTestId('holiday-date'))} ${await txt(rows.nth(i).getByTestId('holiday-name'))}`);
    eq(JSON.stringify(got2), JSON.stringify(["Fri 1 Jan 2027 New Year's Day"]));
    await page.getByTestId('holiday-date-input').fill('2026-12-25');
    await page.getByTestId('holiday-name-input').fill('Extra');
    await page.getByTestId('holiday-add').click();
    await page.waitForTimeout(300);
    eq(await txt(page.getByTestId('holidays-error')), "There's already a holiday on Fri 25 Dec.");
    const r = await api(page, 'POST', '/api/admin/holidays', { date: '2026-02-30', name: 'Nope' });
    refused(r, 'Enter a real date.');
    return `2026: ${got.join('; ')}. 2027: ${got2[0]}. 2026-12-25 refused "There's already a holiday on Fri 25 Dec."; POST 2026-02-30 → ${r.status} "Enter a real date."`;
  },
  async function c7(page) {
    await signInAs(page, 'Dana Ruiz');
    await page.goto(BASE + '/admin/people');
    eq(await txt(page.getByTestId('dev-clock')), 'Today: Wed 18 Nov 2026');
    await Promise.all([page.waitForEvent('load'), page.getByTestId('dev-clock-plus-day').click()]);
    eq(await txt(page.getByTestId('dev-clock')), 'Today: Thu 19 Nov 2026');
    // make changes that the reset must undo
    if (await page.getByTestId('person-deactivate-tom-bennett').count()) await Promise.all([page.waitForEvent('load'), page.getByTestId('person-deactivate-tom-bennett').click()]);
    await page.getByTestId('person-edit-priya-nair').click();
    await page.getByTestId('person-form-fri').fill('4');
    await Promise.all([page.waitForEvent('load'), page.getByTestId('person-form-save').click()]);
    await page.goto(BASE + '/admin/skills');
    if (await page.getByTestId('skill-delete-illustration').count()) {
      await page.getByTestId('skill-delete-illustration').click();
      await Promise.all([page.waitForEvent('load'), page.getByTestId('skill-delete-confirm').click()]);
    }
    await Promise.all([page.waitForEvent('load'), page.getByTestId('dev-reset').click()]);
    await page.waitForLoadState('load');
    if (!(await page.getByTestId('dev-clock').count())) await page.goto(BASE + '/sign-in');
    eq(await txt(page.getByTestId('dev-clock')), 'Today: Wed 18 Nov 2026');
    await signInAs(page, 'Dana Ruiz');
    await page.goto(BASE + '/admin/people');
    eq(await txt(row(page, 'tom-bennett').getByTestId('person-active')), 'Active');
    eq(await txt(row(page, 'priya-nair').getByTestId('person-weekly-hours')), '30 h a week');
    has(await txt(row(page, 'jo-park').getByTestId('person-skills')), 'Illustration');
    return 'Toolbar "Today: Wed 18 Nov 2026" → +1 day "Today: Thu 19 Nov 2026"; after deactivating Tom, Priya Fri 4 h, deleting Illustration, Reset → Wed 18 Nov 2026, Tom Active, Priya "30 h a week", Jo has Illustration.';
  },
];
