const { waitText, BASE, signInAs, api, txt, bodyText, eq, has, lacks, refused } = require('./lib');
const SLUG = n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-');

async function projectRow(page, name) {
  const s = SLUG(name); const c = k => txt(page.getByTestId(`project-${k}-${s}`));
  return [await c('name'), await c('client'), await c('status'), await c('budget'), await c('booked'), await c('flag')];
}
async function projects(page) { const r = await (await page.request.get(BASE + '/api/projects')).json(); return r.projects || (r.active ? [...r.active, ...r.closed_and_lost] : r); }
async function openProject(page, name) {
  await page.goto(BASE + '/projects');
  await Promise.all([page.waitForEvent('load'), page.getByTestId('project-link-' + SLUG(name)).click()]);
}
async function phaseCells(page, key) {
  const out = {};
  for (const k of ['name', 'budget', 'confirmed', 'tentative', 'left', 'used', 'flag']) out[k] = await txt(page.getByTestId(`phase-${k}-${key}`));
  return out;
}
async function phaseKey(page, name) {
  const rows = page.locator('[data-testid^="phase-row-"]');
  for (let i = 0; i < await rows.count(); i++) {
    const r = rows.nth(i);
    const k = (await r.getAttribute('data-testid')).replace('phase-row-', '');
    if ((await txt(page.getByTestId('phase-name-' + k))) === name) return k;
  }
  throw new Error('no phase ' + name);
}
async function cell(page, slug, week) {
  const h = await txt(page.getByTestId(`cell-hours-${slug}-${week}`));
  const st = await txt(page.getByTestId(`cell-status-${slug}-${week}`));
  return st ? `${h} ${st}` : h;
}
async function action(page, which) {
  await page.getByTestId('project-' + which).click();
  await page.getByTestId('project-action-confirm').click();
  await page.waitForTimeout(700);
}

module.exports = [
  async function c1(page) {
    await signInAs(page, 'Maya Chen');
    await page.goto(BASE + '/projects');
    const open = page.getByTestId('projects-table').locator('[data-testid^="project-row-"]');
    const names = [];
    for (let i = 0; i < await open.count(); i++) names.push(await txt(open.nth(i).locator('[data-testid^="project-name-"]')));
    eq(JSON.stringify(names), JSON.stringify(['Brightline website', 'Lumen rebrand', 'Orchard app redesign', 'Studio website']));
    const bl = await projectRow(page, 'Brightline website');
    eq(JSON.stringify(bl), JSON.stringify(['Brightline website', 'Brightline Bikes', 'Confirmed', '530 h', '564 h', 'Over budget']));
    const lu = await projectRow(page, 'Lumen rebrand');
    eq(JSON.stringify(lu.slice(1, 5)), JSON.stringify(['Lumen Coffee', 'Tentative', '90 h', '90 h']));
    const or = await projectRow(page, 'Orchard app redesign');
    eq(JSON.stringify(or.slice(1, 5)), JSON.stringify(['Orchard Health', 'Confirmed', '200 h', '184 h']));
    const st = await projectRow(page, 'Studio website');
    eq(JSON.stringify([st[2], st[3], st[4]]), JSON.stringify(['Confirmed', 'No budget', '46 h']));
    const closed = page.getByTestId('projects-closed-lost');
    has(await txt(closed), 'Closed and lost');
    eq(await closed.locator('[data-testid="project-row-pinecrest-campaign"]').count(), 1);
    const pc = await projectRow(page, 'Pinecrest campaign');
    eq(JSON.stringify(pc.slice(1, 5)), JSON.stringify(['Pinecrest Bank', 'Lost', '40 h', '20 h']));
    eq(await page.getByTestId('project-new').count(), 0);
    const r = await api(page, 'POST', '/api/projects', { name: 'Test', status: 'tentative', phase_name: 'One' });
    refused(r, 'Planners only.');
    return `Open: ${bl.join(' | ')}; Lumen ${lu.slice(1, 5).join(' | ')}; Orchard ${or.slice(1, 5).join(' | ')}; Studio ${st.slice(2, 5).join(' | ')}. Closed and lost: ${pc.slice(1, 5).join(' | ')}. No New project button; POST → ${r.status} "${r.json.error}".`;
  },
  async function c2(page) {
    await openProject(page, 'Brightline website');
    const d = await phaseCells(page, await phaseKey(page, 'Design'));
    eq(JSON.stringify([d.budget, d.confirmed, d.tentative, d.left, d.used, d.flag]), JSON.stringify(['100 h', '124 h', '0 h', 'Over by 24 h', '124%', 'Over budget']));
    const b = await phaseCells(page, await phaseKey(page, 'Build'));
    eq(JSON.stringify([b.budget, b.confirmed, b.tentative, b.left, b.used, b.flag]), JSON.stringify(['430 h', '428 h', '12 h', 'Over by 10 h', '102%', 'Tentative over budget']));
    const rows = page.getByTestId('project-bookings-table').locator('tbody tr');
    eq(await rows.count(), 7);
    let tom = null;
    for (let i = 0; i < 7; i++) { const t = await txt(rows.nth(i)); if (t.startsWith('Tom Bennett')) tom = t; }
    has(tom, 'weeks of 26 Oct to 9 Nov'); has(tom, '60 h');
    await openProject(page, 'Orchard app redesign');
    const di = await phaseCells(page, await phaseKey(page, 'Discovery'));
    eq(JSON.stringify([di.budget, di.confirmed, di.left, di.used, di.flag]), JSON.stringify(['40 h', '40 h', '0 h left', '100%', '']));
    const de = await phaseCells(page, await phaseKey(page, 'Design'));
    eq(JSON.stringify([de.confirmed, de.left, de.used]), JSON.stringify(['144 h', '16 h left', '90%']));
    return `Brightline Design: ${Object.values(d).join(' | ')}; Build: ${Object.values(b).join(' | ')}; 7 bookings, Tom: "${tom}". Orchard Discovery: ${Object.values(di).join(' | ')} (no flag); Design: ${Object.values(de).join(' | ')}.`;
  },
  async function c3(page) {
    await page.goto(BASE + '/who-has-time');
    const sel = page.getByTestId('wht-skill');
    const v = await sel.evaluate(el => [...el.options].find(o => o.textContent.trim() === 'UI design').value);
    await sel.selectOption(v);
    await page.getByTestId('wht-first-week').fill('2026-11-30');
    await page.getByTestId('wht-last-week').fill('2026-12-14');
    await page.getByTestId('wht-count-tentative').check();
    await Promise.all([page.waitForEvent('load'), page.getByTestId('wht-search').click()]);
    const order = async () => { const r = page.locator('[data-testid^="wht-row-"]'); const o = []; for (let i = 0; i < await r.count(); i++) o.push(await txt(r.nth(i).locator('[data-testid^="wht-name-"]'))); return o; };
    eq(JSON.stringify(await order()), JSON.stringify(['Jo Park', 'Maya Chen']));
    const g = (k, s) => txt(page.getByTestId(`wht-${k}-${s}`));
    const weeks = async s => [await g('week', s + '-2026-11-30'), await g('week', s + '-2026-12-07'), await g('week', s + '-2026-12-14')].join(', ');
    eq(await g('capacity', 'jo-park'), '72 h'); eq(await g('confirmed', 'jo-park'), '48 h'); eq(await g('free', 'jo-park'), '24 h free');
    eq(await weeks('jo-park'), '0, 0, 24');
    eq(await g('capacity', 'maya-chen'), '120 h'); eq(await g('confirmed', 'maya-chen'), '72 h'); eq(await g('tentative', 'maya-chen'), '60 h'); eq(await g('free', 'maya-chen'), 'Over by 12 h');
    eq(await weeks('maya-chen'), '-4, -4, -4');
    await page.getByTestId('wht-count-tentative').uncheck();
    await Promise.all([page.waitForEvent('load'), page.getByTestId('wht-search').click()]);
    eq(JSON.stringify(await order()), JSON.stringify(['Maya Chen', 'Jo Park']));
    eq(await g('free', 'maya-chen'), '48 h free'); eq(await g('free', 'jo-park'), '24 h free');
    return 'Ticked: Jo Park (72 h, 48 h, 24 h free, 0, 0, 24) then Maya Chen (120 h, 72 h, 60 h, Over by 12 h, -4, -4, -4). Unticked: Maya Chen 48 h free, then Jo Park 24 h free.';
  },
  async function c4(page) {
    await page.goto(BASE + '/who-has-time');
    const sel = page.getByTestId('wht-skill');
    await sel.selectOption(await sel.evaluate(el => [...el.options].find(o => o.textContent.trim() === 'Frontend').value));
    await page.getByTestId('wht-first-week').fill('2026-11-23');
    await page.getByTestId('wht-last-week').fill('2026-11-23');
    await page.getByTestId('wht-count-tentative').check();
    await Promise.all([page.waitForEvent('load'), page.getByTestId('wht-search').click()]);
    const r = page.locator('[data-testid^="wht-row-"]'); const o = [];
    for (let i = 0; i < await r.count(); i++) o.push(`${await txt(r.nth(i).locator('[data-testid^="wht-name-"]'))} ${await txt(r.nth(i).locator('[data-testid^="wht-free-"]'))}`);
    eq(JSON.stringify(o), JSON.stringify(['Tom Bennett 24 h free', 'Sam Okafor 8 h free', 'Lee Park 0 h free']));
    const url = page.url();
    await signInAs(page, 'Ana Lima');
    await page.goto(url);
    await Promise.all([page.waitForEvent('load'), page.getByTestId('wht-book-tom-bennett').click()]);
    const person = await page.getByTestId('booking-person').evaluate(el => el.options[el.selectedIndex].textContent.trim());
    eq(person, 'Tom Bennett');
    eq(await page.getByTestId('booking-first-week').inputValue(), '2026-11-23');
    eq(await page.getByTestId('booking-last-week').inputValue(), '2026-11-23');
    return `Frontend, week of 23 Nov: ${o.join(', ')}. Ana: Book on Tom → booking form with Tom Bennett, first and last week 2026-11-23.`;
  },
  async function c5(page) {
    await openProject(page, 'Pinecrest campaign');
    eq(await txt(page.getByTestId('project-status')), 'Lost');
    has(await txt(page.getByTestId('project-lost-notice')), "Lost: these hours don't count on the schedule.");
    const c = await phaseCells(page, await phaseKey(page, 'Concepts'));
    eq(c.tentative, '20 h');
    for (const t of ['project-confirm', 'project-mark-lost', 'project-close', 'project-edit', 'phase-add', 'project-add-booking']) eq(await page.getByTestId(t).count(), 0, t);
    eq(await page.locator('[data-testid^="phase-edit-"], [data-testid^="phase-delete-"], [data-testid^="project-booking-edit-"]').count(), 0);
    const pr = (await projects(page)).find(p => p.name === 'Pinecrest campaign');
    const detail = await (await page.request.get(BASE + '/api/projects/' + pr.id)).json();
    const ph = (detail.phases || detail.project.phases)[0];
    const ppl = await (await page.request.get(BASE + '/api/dev/people')).json();
    const priya = (ppl.people || ppl).find(p => p.name === 'Priya Nair');
    const r = await api(page, 'POST', '/api/bookings', { person_id: priya.id, phase_id: ph.id, first_week: '2026-12-14', last_week: '2026-12-14', unit: 'per_week', hours: 5, tentative: true });
    refused(r, 'Pinecrest campaign is lost, so it can\'t change.');
    await page.goto(BASE + '/');
    eq(await cell(page, 'priya-nair', '2026-11-30'), '10/30');
    return `Pinecrest (as Ana): status Lost, notice shown, Concepts 20 h tentative, no edit controls; POST booking → ${r.status} "${r.json.error}"; Priya 30 Nov "10/30".`;
  },
  async function c6(page) {
    await openProject(page, 'Lumen rebrand');
    await action(page, 'confirm');
    await page.reload();
    const c = await phaseCells(page, await phaseKey(page, 'Identity'));
    eq(c.confirmed, '90 h'); eq(c.tentative, '0 h');
    await page.goto(BASE + '/');
    for (const w of ['2026-11-30', '2026-12-07', '2026-12-14']) eq(await cell(page, 'maya-chen', w), '44/40 Over');
    const pr = (await projects(page)).find(p => p.name === 'Lumen rebrand');
    const r = await api(page, 'POST', `/api/projects/${pr.id}/confirm`, {});
    refused(r, 'Only tentative projects can be confirmed.');
    return `Confirmed Lumen: Identity 90 h confirmed, 0 h tentative; Maya 30 Nov, 7 Dec, 14 Dec "44/40 Over"; confirm again → ${r.status} "${r.json.error}".`;
  },
  async function c7(page) {
    await openProject(page, 'Brightline website');
    await action(page, 'close');
    await waitText(page.getByTestId('project-action-error'), 'Brightline website has 6 bookings that run after this week. End or delete them first.');
    await page.goto(BASE + '/projects');
    await page.getByTestId('project-new').click();
    await page.getByTestId('project-form-name').fill('Harbor app');
    await page.getByTestId('project-form-client').fill('Harbor Ferries');
    const st = page.getByTestId('project-form-status');
    await st.selectOption(await st.evaluate(el => [...el.options].find(o => /tentative/i.test(o.textContent)).value));
    await page.getByTestId('project-form-phase-name').fill('Discovery');
    await page.getByTestId('project-form-phase-budget').fill('60');
    await Promise.all([page.waitForEvent('load'), page.getByTestId('project-form-save').click()]);
    await page.goto(BASE + '/projects');
    const h = await projectRow(page, 'Harbor app');
    eq(JSON.stringify(h.slice(0, 5)), JSON.stringify(['Harbor app', 'Harbor Ferries', 'Tentative', '60 h', '0 h']));
    await page.getByTestId('project-new').click();
    await page.getByTestId('project-form-name').fill('brightline website');
    await page.getByTestId('project-form-phase-name').fill('One');
    await page.getByTestId('project-form-save').click();
    await waitText(page.getByTestId('project-form-error'), "There's already a project called Brightline website.");
    return `Close refused: "Brightline website has 6 bookings that run after this week. End or delete them first."; Harbor app created: ${h.slice(0, 5).join(' | ')}; "brightline website" → "There's already a project called Brightline website."`;
  },
  async function c8(page) {
    const del = async (proj, phase) => {
      await openProject(page, proj);
      const k = await phaseKey(page, phase);
      await page.getByTestId('phase-delete-' + k).click();
      await page.getByTestId('phase-delete-confirm').click();
      await page.waitForTimeout(600);
      return txt(page.getByTestId('phase-error'));
    };
    eq(await del('Harbor app', 'Discovery'), 'A project needs at least one phase.');
    eq(await del('Orchard app redesign', 'Discovery'), 'Discovery has 1 booking. Move or delete it first.');
    await openProject(page, 'Harbor app');
    await action(page, 'mark-lost');
    await page.goto(BASE + '/projects');
    eq(await page.getByTestId('projects-closed-lost').locator('[data-testid="project-row-harbor-app"]').count(), 1);
    eq(await page.getByTestId('projects-table').locator('[data-testid="project-row-harbor-app"]').count(), 0);
    return 'Harbor Discovery delete → "A project needs at least one phase."; Orchard Discovery delete → "Discovery has 1 booking. Move or delete it first."; Harbor app marked lost and listed under Closed and lost.';
  },
];
