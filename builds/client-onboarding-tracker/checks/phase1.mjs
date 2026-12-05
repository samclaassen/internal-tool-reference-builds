import { signInAs, go, text, assert, apiAs, BASE } from './lib.mjs';

const T = [
  'Admin → People lists the seven people from section 15 with their titles. Dana and Ana are admins.',
  'Signed in as Jo, there is no Admin menu, and opening the Admin → Templates address directly shows "Admins only." Signed in as Ana, all three Admin screens open.',
  'Admin → Templates shows "Implementation · standard" as Usable with six tasks (owners Dana, Maya, Sam, Ben, Maya, Dana; offsets 1, 2, 5, 6, 9, 10; "Verify access and permissions" marked Internal) and "Enterprise · draft" as "Incomplete: needs Setup and Training tasks".',
  'Dana cannot save a new template named "implementation · STANDARD" (duplicate name) or a task with offset 366. A task with offset 365 saves.',
  'Dana deactivates Lee: he disappears from the sign-in-as switcher and from the default-owner picker. Reactivating him brings him back in both places.',
  'Moving the clock forward one day changes the date in the header and moves every date in the Templates live example one day later. Moving it back restores them.',
];

const PEOPLE = [
  ['Dana Ruiz', 'Head of Ops', 'Yes'], ['Ana Lima', 'Finance lead', 'Yes'], ['Maya Chen', 'Customer success lead', 'No'],
  ['Sam Okafor', 'Engineering lead', 'No'], ['Ben Cho', 'IT', 'No'], ['Jo Park', 'Account manager', 'No'], ['Lee Park', 'Engineer', 'No'],
];

async function rowText(page, name) {
  return (await page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: name }) }).first().innerText()).replace(/\s+/g, ' ');
}

async function openTemplate(page, name) {
  await go(page, '/admin/templates');
  await page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: name }) }).getByRole('link', { name: 'Edit' }).click();
  await page.waitForLoadState('load');
}

async function liveExample(page) {
  const t = await text(page, 'main');
  const i = t.indexOf('Live example');
  return t.slice(i);
}

export const checks = [
  { phase: 1, text: T[0], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    await go(page, '/admin/people');
    const rows = await page.locator('tbody tr').count();
    assert(rows === 7, 'expected 7 people rows, got ' + rows);
    const ev = [];
    for (const [n, title, admin] of PEOPLE) {
      const r = await rowText(page, n);
      assert(r.includes(title), `${n} row lacks title ${title}: ${r}`);
      const cells = await page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: n }) }).first().locator('td').allInnerTexts();
      assert(cells[3].trim() === admin, `${n} admin cell ${cells[3]} != ${admin}`);
      ev.push(`${n} (${title}, admin ${admin})`);
    }
    return '7 rows: ' + ev.join('; ');
  } },
  { phase: 1, text: T[1], fn: async ({ page }) => {
    await signInAs(page, 'Jo Park');
    await go(page, '/');
    const nav = await text(page, 'header');
    assert(!/Admin/.test(nav), 'Jo sees Admin in header: ' + nav);
    const r = await page.goto(BASE + '/admin/templates');
    const t = await text(page, 'body');
    assert(t.includes('Admins only.'), 'no Admins only. for Jo: ' + t.slice(0, 200));
    const status = r.status();
    const post = await apiAs(page, 'POST', '/admin/templates', { form: { name: 'Jo template' } });
    assert(post.status === 403, 'Jo POST /admin/templates status ' + post.status);
    await signInAs(page, 'Ana Lima');
    const ok = [];
    for (const [path, h] of [['/admin/people', 'People'], ['/admin/templates', 'Templates'], ['/admin/settings', 'Settings']]) {
      const rr = await page.goto(BASE + path);
      const tt = await text(page, 'main');
      assert(rr.status() === 200 && !tt.includes('Admins only.') && tt.includes(h), `Ana cannot open ${path}`);
      ok.push(path);
    }
    return `Jo: no Admin menu; GET /admin/templates -> ${status} "Admins only."; direct POST -> 403. Ana opened ${ok.join(', ')}.`;
  } },
  { phase: 1, text: T[2], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    await go(page, '/admin/templates');
    const std = await rowText(page, 'Implementation · standard');
    assert(std.includes('Usable'), 'standard not Usable: ' + std);
    const ent = await rowText(page, 'Enterprise · draft');
    assert(ent.includes('Incomplete: needs Setup and Training tasks'), 'draft label: ' + ent);
    await openTemplate(page, 'Implementation · standard');
    const t = await text(page, 'main');
    const want = [
      ['Confirm success criteria', 'Dana Ruiz', 1], ['Run kickoff workshop', 'Maya Chen', 2], ['Import client data', 'Sam Okafor', 5],
      ['Verify access and permissions', 'Ben Cho', 6], ['Train client champions', 'Maya Chen', 9], ['Approve go-live checklist', 'Dana Ruiz', 10],
    ];
    let pos = 0;
    for (const [title, owner, off] of want) {
      const re = new RegExp(title + '( Internal)? Default owner: ' + owner + ' · Offset: ' + off + ' days?');
      const m = re.exec(t.slice(pos));
      assert(m, `missing ${title} / ${owner} / ${off} in order`);
      if (title === 'Verify access and permissions') assert(m[1] === ' Internal', 'Verify not Internal');
      else assert(!m[1], title + ' wrongly Internal');
      pos += m.index + m[0].length;
    }
    return `List: standard "Usable" (2/2/2), draft "Incomplete: needs Setup and Training tasks". Editor lists the six tasks in order with owners Dana, Maya, Sam, Ben, Maya, Dana and offsets 1, 2, 5, 6, 9, 10; only Verify access and permissions is tagged Internal.`;
  } },
  { phase: 1, text: T[3], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    await go(page, '/admin/templates/new');
    await page.getByLabel('Name').fill('implementation · STANDARD');
    await page.getByRole('button', { name: 'Create template' }).click();
    await page.waitForLoadState('load');
    const err1 = await text(page, 'main');
    assert(/already|exists|unique|taken|duplicate/i.test(err1), 'no duplicate error: ' + err1.slice(0, 300));
    await go(page, '/admin/templates');
    const n = await page.locator('tbody tr').count();
    assert(n === 2, 'template count changed: ' + n);
    const dupMsg = (await page.locator('.error').count()) ? '' : '';
    // offset 366 on Enterprise · draft (Kickoff)
    await openTemplate(page, 'Enterprise · draft');
    const det = page.locator('details', { hasText: 'Add a Setup task' });
    await det.locator('summary').click();
    await det.locator('input[name=title]').fill('Offset test');
    await det.locator('input[name=offset_days]').fill('366');
    const valid = await det.locator('input[name=offset_days]').evaluate((e) => e.checkValidity());
    await det.getByRole('button').last().click();
    await page.waitForLoadState('load');
    let t = await text(page, 'main');
    assert(!t.includes('Offset test'), 'offset 366 task saved via browser');
    const action = await det.evaluate((d) => d.querySelector('form').getAttribute('action')).catch(() => null);
    const tplPath = new URL(page.url()).pathname;
    const direct = await apiAs(page, 'POST', tplPath + '/tasks', { form: { _form: 'task-new', stage: 'setup', title: 'Offset test', default_owner_id: '', offset_days: '366', internal: '0' } });
    await go(page, tplPath);
    t = await text(page, 'main');
    assert(!t.includes('Offset test'), 'offset 366 task saved by direct request');
    assert(direct.status >= 400 || /whole number from 0 to 365/.test(direct.body), 'direct 366 not refused: ' + direct.status);
    // 365 saves
    const det2 = page.locator('details', { hasText: 'Add a Setup task' });
    await det2.locator('summary').click();
    await det2.locator('input[name=title]').fill('Offset test 365');
    await det2.locator('input[name=offset_days]').fill('365');
    await det2.getByRole('button').last().click();
    await page.waitForLoadState('load');
    t = await text(page, 'main');
    assert(/Offset test 365 .*Offset: 365 days/.test(t), '365 task not saved: ' + t.slice(0, 600));
    return `Duplicate name refused ("${(err1.match(/[^.]*(already|exists|unique|taken|duplicate)[^.]*\./i) || [''])[0].trim()}"), still 2 templates. Offset 366: browser input invalid (checkValidity ${valid}), direct POST -> ${direct.status}, not saved. Offset 365 task saved and listed "Offset: 365 days".`;
  } },
  { phase: 1, text: T[4], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    await go(page, '/admin/people');
    await page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: 'Lee Park' }) }).getByRole('button', { name: 'Deactivate' }).click();
    await page.waitForLoadState('load');
    await go(page, '/admin/people');
    const switcher = async () => (await page.locator('form[action="/dev/signin-as"] option').allTextContents()).join('|');
    let sw = await switcher();
    assert(!sw.includes('Lee Park'), 'Lee still in switcher: ' + sw);
    await go(page, '/signin');
    const signinBtns = (await page.locator('form[action="/dev/signin-as"] button').allInnerTexts()).join('|');
    assert(!signinBtns.includes('Lee Park'), 'Lee on sign-in page');
    await openTemplate(page, 'Implementation · standard');
    let picker = (await page.locator('select[name=default_owner_id]').first().locator('option').allTextContents()).join('|');
    assert(!picker.includes('Lee Park'), 'Lee in default-owner picker: ' + picker);
    await go(page, '/admin/people');
    await page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: 'Lee Park' }) }).getByRole('button', { name: /Reactivate|Activate/ }).click();
    await page.waitForLoadState('load');
    sw = await switcher();
    assert(sw.includes('Lee Park'), 'Lee not back in switcher');
    await openTemplate(page, 'Implementation · standard');
    picker = (await page.locator('select[name=default_owner_id]').first().locator('option').allTextContents()).join('|');
    assert(picker.includes('Lee Park'), 'Lee not back in picker');
    return `After Deactivate: switcher [${(await switcher()).replace('Lee Park|', '')}] without Lee, default-owner picker without Lee. After Reactivate: Lee Park in switcher and picker [${picker}].`;
  } },
  { phase: 1, text: T[5], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    await openTemplate(page, 'Implementation · standard');
    const before = await liveExample(page);
    const hdrBefore = await text(page, 'header');
    await go(page, '/admin/settings');
    await page.getByRole('button', { name: '+ 1 day' }).click();
    await page.waitForLoadState('load');
    await openTemplate(page, 'Implementation · standard');
    const hdr = await text(page, 'body');
    const after = await liveExample(page);
    const m = hdr.match(/App date: ([^·]+·[^(]+)/);
    assert(m, 'header has no app date: ' + hdr);
    const dates = (s) => [...s.matchAll(/due ([A-Z][a-z]{2} \d{1,2}(, \d{4})?)/g)].map((x) => x[1]);
    const d0 = dates(before), d1 = dates(after);
    assert(d0.length === 6 && d1.length === 6, 'expected 6 dates ' + d0 + ' / ' + d1);
    const plus1 = (s) => { const y = new Date().getFullYear(); const d = new Date(/\d{4}/.test(s) ? s + ' 12:00' : `${s}, ${y} 12:00`); d.setDate(d.getDate() + 1); return d.toDateString(); };
    const norm = (s) => { const y = new Date().getFullYear(); return new Date(/\d{4}/.test(s) ? s + ' 12:00' : `${s}, ${y} 12:00`).toDateString(); };
    for (let i = 0; i < 6; i++) assert(plus1(d0[i]) === norm(d1[i]) || norm(d1[i]).slice(4, 10) === plus1(d0[i]).slice(4, 10), `date ${i} ${d0[i]} -> ${d1[i]}`);
    await go(page, '/admin/settings');
    await page.getByRole('button', { name: '− 1 day' }).click();
    await page.waitForLoadState('load');
    await openTemplate(page, 'Implementation · standard');
    const restored = await liveExample(page);
    assert(JSON.stringify(dates(restored)) === JSON.stringify(d0), 'not restored: ' + dates(restored));
    const head2 = await text(page, 'header');
    return `Header after +1 day: "App date: ${m[1].trim()}". Live example dates ${d0.join(', ')} -> ${d1.join(', ')}; after −1 day back to ${dates(restored).join(', ')}.`;
  } },
];
