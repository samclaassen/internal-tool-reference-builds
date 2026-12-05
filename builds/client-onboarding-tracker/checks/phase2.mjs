import { signInAs, go, text, assert, apiAs } from './lib.mjs';
import { isoToday, addDays, short, openProject, taskLi, taskAction, tick, errorText, boardCard, handOff, skipTask, editTask, activityLog } from './common.mjs';

const T = [
  'The Board shows Northwind · Customer portal in Kickoff (Dana, 0%, "2 overdue"), Bluebird · Analytics rollout in Setup (Sam, 33%, "2 overdue"), Harbor Studio · Team workspace in Training (Maya, 67%, "1 due today") and Kestrel · Support launch in Live (Dana, 100%). The header reads "3 in progress · 4 overdue tasks".',
  'Jo creates client "Ridgeway", project "Partner portal", from "Implementation · standard", starting today, owner Dana. The preview and the saved project both show six tasks due 1, 2, 5, 6, 9 and 10 days from today, owned by Dana, Maya, Sam, Ben, Maya and Dana. Ridgeway appears in Kickoff below Northwind.',
  'Creating "ridgeway" / "Partner Portal" again is refused as a duplicate; "Ridgeway" / "Billing migration" is accepted. "Enterprise · draft" is listed but disabled, and a direct request that uses it is refused.',
  'Signed in as Jo, Northwind\'s checkboxes are disabled and a direct request to complete "Confirm success criteria" is refused. Signed in as Maya, "Train client champions" on Northwind shows "Starts after Setup" and a direct request to complete it is refused.',
  'Dana presses Hand off on Northwind and sees "Kickoff isn\'t finished: 2 open tasks (Confirm success criteria, Run kickoff workshop)." Dana and Maya each complete their own task. Northwind shows 33% and no overdue label.',
  'Dana hands Northwind off to Sam with the note "Data export arrives Friday". The card moves to Setup with owner Sam; "Import client data" still belongs to Sam and "Verify access and permissions" to Ben; the Kickoff checkboxes are locked. A second handoff is refused until Setup is finished.',
  'On Bluebird, Sam skips "Import client data" with the reason "Client has no legacy data" (progress 50%), then reassigns "Verify access and permissions" to Lee. Signed in as Lee, it is listed under Overdue in My tasks; he completes it (67%). Sam hands off to Maya and Bluebird moves to Training.',
  'On Harbor Studio, Maya completes "Train client champions" and then cannot change its owner until she reopens it. Setting the due date of "Approve go-live checklist" to the day before the project\'s start date is refused.',
  'Kestrel has no Hand off button and its checkboxes are locked; a direct request to reopen "Approve go-live checklist" is refused. Northwind\'s activity log lists its creation, both completions and the handoff with its note, each with actor and time.',
];

const TITLES = ['Confirm success criteria', 'Run kickoff workshop', 'Import client data', 'Verify access and permissions', 'Train client champions', 'Approve go-live checklist'];
const OWNERS = ['Dana Ruiz', 'Maya Chen', 'Sam Okafor', 'Ben Cho', 'Maya Chen', 'Dana Ruiz'];
const OFFS = [1, 2, 5, 6, 9, 10];

async function projectTasks(page) {
  const out = [];
  for (const t of TITLES) {
    const m = (await taskLi(page, t).locator('.task-meta').first().innerText()).replace(/\s+/g, ' ');
    out.push(`${t}: ${m}`);
  }
  return out;
}

export const checks = [
  { phase: 2, text: T[0], fn: async ({ page }) => {
    await signInAs(page, 'Jo Park');
    await go(page, '/');
    const hdr = await text(page, 'main');
    assert(hdr.includes('3 in progress · 4 overdue tasks'), 'header: ' + hdr.slice(0, 200));
    const want = [
      ['Northwind', 'kickoff', 'Customer portal', 'Dana Ruiz', '0%', '2 overdue'],
      ['Bluebird', 'setup', 'Analytics rollout', 'Sam Okafor', '33%', '2 overdue'],
      ['Harbor Studio', 'training', 'Team workspace', 'Maya Chen', '67%', '1 due today'],
      ['Kestrel', 'live', 'Support launch', 'Dana Ruiz', '100%', null],
    ];
    const ev = [];
    for (const [c, col, p, o, pct, flag] of want) {
      const { col: got, t } = await boardCard(page, c);
      assert(got === col, `${c} in ${got} not ${col}`);
      for (const s of [p, o, pct]) assert(t.includes(s), `${c} card lacks ${s}: ${t}`);
      if (flag) assert(t.includes(flag), `${c} card lacks ${flag}: ${t}`);
      else assert(!/overdue|due today/.test(t), `${c} has overdue label: ${t}`);
      ev.push(`${col}: ${t}`);
    }
    return 'Header "3 in progress · 4 overdue tasks". Cards: ' + ev.join(' | ');
  } },
  { phase: 2, text: T[1], fn: async ({ page }) => {
    await signInAs(page, 'Jo Park');
    await go(page, '/projects/new');
    await page.getByLabel('Client name').fill('Ridgeway');
    await page.getByLabel('Project name').fill('Partner portal');
    await page.getByLabel('Template').selectOption({ label: 'Implementation · standard' });
    const sd = await page.getByLabel('Start date').inputValue();
    assert(sd === isoToday(), `start date default ${sd} != today ${isoToday()}`);
    await page.getByLabel('Project owner').selectOption({ label: 'Dana Ruiz' });
    await page.waitForFunction(() => document.body.innerText.includes('Approve go-live checklist'));
    await page.waitForTimeout(400);
    const prev = (await page.locator('#new-project').innerText()).replace(/\s+/g, ' ');
    for (let i = 0; i < 6; i++) {
      const re = new RegExp(TITLES[i] + '.{0,40}?' + OWNERS[i] + ' · due ' + short(addDays(isoToday(), OFFS[i])));
      assert(re.test(prev), `preview missing ${TITLES[i]} ${OWNERS[i]} ${short(addDays(isoToday(), OFFS[i]))}: ${prev.slice(0, 900)}`);
    }
    await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Create project' }).click()]);
    await page.waitForLoadState('load');
    const head = await text(page, 'main');
    assert(head.includes('Ridgeway · Partner portal'), 'not on new project page: ' + head.slice(0, 200));
    const saved = await projectTasks(page);
    for (let i = 0; i < 6; i++) assert(saved[i].includes(OWNERS[i]) && saved[i].includes('due ' + short(addDays(isoToday(), OFFS[i]))), 'saved task wrong: ' + saved[i]);
    await go(page, '/');
    const cards = await page.locator('#col-kickoff li.pcard').allInnerTexts();
    const iN = cards.findIndex((c) => c.includes('Northwind')), iR = cards.findIndex((c) => c.includes('Ridgeway'));
    assert(iN >= 0 && iR === iN + 1, `Kickoff order: ${cards.map((c) => c.split('\n')[0]).join(', ')}`);
    return `Preview and saved project: ${saved.join('; ')}. Kickoff column order: ${cards.map((c) => c.split('\n')[0]).join(', ')}.`;
  } },
  { phase: 2, text: T[2], fn: async ({ page }) => {
    await signInAs(page, 'Jo Park');
    const create = async (c, p) => {
      await go(page, '/projects/new');
      await page.getByLabel('Client name').fill(c);
      await page.getByLabel('Project name').fill(p);
      await page.getByLabel('Template').selectOption({ label: 'Implementation · standard' });
      await page.getByLabel('Project owner').selectOption({ label: 'Dana Ruiz' });
      await page.waitForFunction(() => document.body.innerText.includes('Approve go-live checklist'));
      await page.waitForTimeout(300);
      await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Create project' }).click()]);
      await page.waitForLoadState('load');
    };
    await create('ridgeway', 'Partner Portal');
    const err = await errorText(page);
    assert(/already|exists|duplicate/i.test(err), 'no duplicate refusal: ' + err);
    await go(page, '/projects?q=ridgeway');
    let rows = await page.locator('main tbody tr').count();
    assert(rows === 1, 'ridgeway rows after dup: ' + rows);
    await create('Ridgeway', 'Billing migration');
    const h = await text(page, 'main');
    assert(h.includes('Ridgeway · Billing migration'), 'Billing migration not created');
    await go(page, '/projects/new');
    const opt = page.locator('select[name=template_id] option', { hasText: 'Enterprise · draft' });
    const dis = await opt.evaluate((o) => o.disabled);
    assert(dis, 'Enterprise · draft option not disabled');
    const draftId = await opt.getAttribute('value');
    const people = await page.locator('select[name=owner_id] option', { hasText: 'Dana Ruiz' }).getAttribute('value');
    const r = await apiAs(page, 'POST', '/projects', { form: { client_name: 'Acme', project_name: 'Draft test', template_id: draftId, start_date: isoToday(), owner_id: people, intent: 'create' } });
    await go(page, '/projects?q=Acme');
    rows = await page.locator('main tbody tr', { hasText: 'Acme' }).count();
    assert(r.status >= 400 && rows === 0, `draft direct request status ${r.status}, rows ${rows}`);
    return `Duplicate refused: "${err}". Ridgeway · Billing migration created. "Enterprise · draft" option disabled; direct POST with it -> ${r.status}, no project created.`;
  } },
  { phase: 2, text: T[3], fn: async ({ page }) => {
    await signInAs(page, 'Jo Park');
    const path = await openProject(page, 'Northwind');
    const cbs = page.locator('main li.task input[type=checkbox]');
    const n = await cbs.count();
    for (let i = 0; i < n; i++) assert(await cbs.nth(i).isDisabled(), 'Jo checkbox enabled #' + i);
    const act = await taskAction(page, 'Confirm success criteria');
    const r = await apiAs(page, 'POST', act, { form: {} });
    await page.reload();
    assert((await taskLi(page, 'Confirm success criteria').getAttribute('data-status')) === 'open', 'Jo completed it');
    assert(r.status >= 400, 'Jo direct status ' + r.status);
    await signInAs(page, 'Maya Chen');
    await openProject(page, 'Northwind');
    const meta = (await taskLi(page, 'Train client champions').innerText()).replace(/\s+/g, ' ');
    assert(meta.includes('Starts after Setup'), 'no Starts after Setup: ' + meta);
    assert(await taskLi(page, 'Train client champions').locator('input[type=checkbox]').isDisabled(), 'Maya Train checkbox enabled');
    const act2 = await taskAction(page, 'Train client champions');
    const r2 = await apiAs(page, 'POST', act2, { form: {} });
    await page.reload();
    assert((await taskLi(page, 'Train client champions').getAttribute('data-status')) === 'open' && r2.status >= 400, 'Maya completed later-stage task ' + r2.status);
    return `Jo: ${n} disabled checkboxes; direct POST ${act.replace(/\/projects\/[^/]+/, '/projects/:id').replace(/tasks\/[^/]+/, 'tasks/:id')} -> ${r.status}. Maya: "${meta}"; direct complete -> ${r2.status} ("${(r2.body.match(/class="error"[^>]*>([^<]+)/) || [])[1] || ''}"). Tasks still open.`;
  } },
  { phase: 2, text: T[4], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    await openProject(page, 'Northwind');
    await handOff(page, null, null);
    const err = await errorText(page);
    assert(err.includes("Kickoff isn't finished: 2 open tasks (Confirm success criteria, Run kickoff workshop)."), 'gate msg: ' + err);
    await openProject(page, 'Northwind');
    await tick(page, 'Confirm success criteria');
    await signInAs(page, 'Maya Chen');
    await openProject(page, 'Northwind');
    await tick(page, 'Run kickoff workshop');
    const m = await text(page, 'main');
    assert(/33% \(2 of 6 closed\)/.test(m), 'progress: ' + m.slice(0, 400));
    assert(m.includes('None overdue'), 'overdue label present on project page');
    await go(page, '/');
    const { t } = await boardCard(page, 'Northwind');
    assert(t.includes('33%') && !/overdue/.test(t), 'card: ' + t);
    return `Gate message: "${err}". After Dana and Maya tick their tasks: project "33% (2 of 6 closed)", "None overdue"; card "${t}".`;
  } },
  { phase: 2, text: T[5], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    await openProject(page, 'Northwind');
    await handOff(page, 'Sam Okafor', 'Data export arrives Friday');
    await go(page, '/');
    const { col, t } = await boardCard(page, 'Northwind');
    assert(col === 'setup' && t.includes('Owner: Sam Okafor'), `card ${col}: ${t}`);
    await openProject(page, 'Northwind');
    const imp = (await taskLi(page, 'Import client data').innerText()).replace(/\s+/g, ' ');
    const ver = (await taskLi(page, 'Verify access and permissions').innerText()).replace(/\s+/g, ' ');
    assert(imp.includes('Sam Okafor') && ver.includes('Ben Cho'), 'owners: ' + imp + ' / ' + ver);
    for (const k of ['Confirm success criteria', 'Run kickoff workshop']) assert(await taskLi(page, k).locator('input[type=checkbox]').isDisabled(), k + ' not locked');
    const kickHdr = (await page.locator('#stage-kickoff').innerText()).replace(/\s+/g, ' ').slice(0, 80);
    await handOff(page, null, null);
    const err = await errorText(page);
    assert(/Setup isn't finished: 2 open tasks/.test(err), 'second handoff msg: ' + err);
    await go(page, '/');
    const again = await boardCard(page, 'Northwind');
    assert(again.col === 'setup', 'moved again');
    return `Card in Setup: "${t}". Import client data: Sam Okafor; Verify access and permissions: Ben Cho. Kickoff section "${kickHdr}", checkboxes disabled. Second handoff refused: "${err}".`;
  } },
  { phase: 2, text: T[6], fn: async ({ page }) => {
    await signInAs(page, 'Sam Okafor');
    await openProject(page, 'Bluebird');
    await skipTask(page, 'Import client data', 'Client has no legacy data');
    let m = await text(page, 'main');
    assert(/50% \(3 of 6 closed\)/.test(m), 'progress after skip: ' + m.slice(0, 300));
    await editTask(page, 'Verify access and permissions', { owner: 'Lee Park' });
    await openProject(page, 'Bluebird');
    const ver = (await taskLi(page, 'Verify access and permissions').innerText()).replace(/\s+/g, ' ');
    assert(ver.includes('Lee Park'), 'not reassigned: ' + ver);
    await signInAs(page, 'Lee Park');
    await go(page, '/my-tasks');
    const od = (await page.locator('#group-overdue').innerText()).replace(/\s+/g, ' ');
    assert(od.includes('Verify access and permissions') && od.includes('Bluebird'), 'Lee overdue group: ' + od);
    const cb = page.locator('#group-overdue li', { hasText: 'Verify access and permissions' }).locator('input[type=checkbox]');
    await Promise.all([page.waitForNavigation(), cb.click()]);
    await openProject(page, 'Bluebird');
    m = await text(page, 'main');
    assert(/67% \(4 of 6 closed\)/.test(m), 'progress after Lee: ' + m.slice(0, 300));
    await signInAs(page, 'Sam Okafor');
    await openProject(page, 'Bluebird');
    await handOff(page, 'Maya Chen', null);
    await go(page, '/');
    const { col, t } = await boardCard(page, 'Bluebird');
    assert(col === 'training' && t.includes('Maya Chen'), `Bluebird ${col}: ${t}`);
    return `Skip -> 50% (3 of 6). Verify reassigned: "${ver}". Lee's My tasks Overdue: "${od}". Lee ticked it -> 67% (4 of 6). Handoff to Maya: card in Training "${t}".`;
  } },
  { phase: 2, text: T[7], fn: async ({ page }) => {
    await signInAs(page, 'Maya Chen');
    const path = await openProject(page, 'Harbor Studio');
    await tick(page, 'Train client champions');
    const li = taskLi(page, 'Train client champions');
    assert((await li.getAttribute('data-status')) === 'done', 'not done');
    const hasEdit = await li.getByRole('link', { name: 'Edit' }).count();
    const liT = (await li.innerText()).replace(/\s+/g, ' ');
    assert(hasEdit === 0, 'Edit link still on done task');
    const id = (await taskAction(page, 'Train client champions')).split('/tasks/')[1].split('/')[0];
    const lee = await page.locator('#owner-details select[name=owner_id] option', { hasText: 'Lee Park' }).getAttribute('value');
    const r = await apiAs(page, 'POST', `${path}/tasks/${id}`, { form: { owner_id: lee } });
    await page.reload();
    assert(!(await taskLi(page, 'Train client champions').innerText()).includes('Lee Park') && r.status >= 400, 'done task owner changed ' + r.status);
    const msg = (r.body.match(/Reopen the task first\./) || [''])[0];
    // reopen, then owner change works
    await Promise.all([page.waitForNavigation(), taskLi(page, 'Train client champions').locator('input[type=checkbox]').click()]);
    assert((await taskLi(page, 'Train client champions').getAttribute('data-status')) === 'open', 'not reopened');
    await editTask(page, 'Train client champions', { owner: 'Lee Park' });
    await openProject(page, 'Harbor Studio');
    const after = (await taskLi(page, 'Train client champions').innerText()).replace(/\s+/g, ' ');
    assert(after.includes('Lee Park'), 'owner not changed after reopen: ' + after);
    // due date before start date
    const head = await text(page, 'main');
    const start = isoToday(-9);
    const aid = (await taskAction(page, 'Approve go-live checklist')).split('/tasks/')[1].split('/')[0];
    await taskLi(page, 'Approve go-live checklist').getByRole('link', { name: 'Edit' }).click();
    await page.waitForLoadState('load');
    const dueIn = page.locator('input[name=due_date]');
    await dueIn.fill(addDays(start, -1));
    const valid = await dueIn.evaluate((e) => e.checkValidity());
    const r2 = await apiAs(page, 'POST', `${path}/tasks/${aid}`, { form: { due_date: addDays(start, -1) } });
    await openProject(page, 'Harbor Studio');
    const ap = (await taskLi(page, 'Approve go-live checklist').innerText()).replace(/\s+/g, ' ');
    assert(r2.status >= 400 && ap.includes('due ' + short(addDays(start, 10))), `due before start not refused ${r2.status}: ${ap}`);
    const msg2 = (r2.body.match(/class="error"[^>]*>([^<]+)/) || [])[1] || '';
    return `Done task has no Edit link ("${liT.slice(0, 120)}"); direct owner change -> ${r.status} "${msg}". After reopening, owner changed to Lee Park. Due date ${addDays(start, -1)} (day before start ${start}): browser input invalid (${!valid}), direct POST -> ${r2.status} "${msg2}"; still "due ${short(addDays(start, 10))}".`;
  } },
  { phase: 2, text: T[8], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    const path = await openProject(page, 'Kestrel');
    const hb = await page.getByRole('button', { name: 'Hand off' }).count();
    assert(hb === 0, 'Kestrel has Hand off button');
    const cbs = page.locator('main li.task input[type=checkbox]');
    const n = await cbs.count();
    for (let i = 0; i < n; i++) assert(await cbs.nth(i).isDisabled(), 'Kestrel checkbox enabled');
    const act = await taskAction(page, 'Approve go-live checklist');
    assert(act.endsWith('/reopen'), 'action ' + act);
    const r = await apiAs(page, 'POST', act, { form: {} });
    await page.reload();
    assert((await taskLi(page, 'Approve go-live checklist').getAttribute('data-status')) === 'done' && r.status >= 400, 'reopened ' + r.status);
    await openProject(page, 'Northwind');
    const log = await activityLog(page);
    const joined = log.join(' | ');
    for (const s of ['Confirm success criteria', 'Run kickoff workshop', 'Data export arrives Friday']) assert(joined.includes(s), 'log lacks ' + s + ': ' + joined);
    assert(/creat/i.test(joined), 'no creation in log');
    const items = await page.locator('#activity ol > li').allInnerTexts();
    for (const it of items) assert(/· .*\d{1,2}:\d{2}/.test(it.replace(/\s+/g, ' ')), 'entry without actor/time: ' + it);
    return `Kestrel: no Hand off button, ${n} checkboxes disabled, direct reopen -> ${r.status}. Northwind activity log (${items.length}): ${items.map((i) => i.replace(/\s+/g, ' ')).join(' | ')}`;
  } },
];
