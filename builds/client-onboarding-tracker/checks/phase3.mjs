import { signInAs, go, text, assert, apiAs } from './lib.mjs';
import { isoToday, addDays, short, openProject, taskLi, taskAction, tick, errorText, boardCard, handOff, activityLog, setClock, clockDays } from './common.mjs';

const T = [
  'With the clock at 07:00 today (team time), Run job now creates no digests. At 08:00 it creates exactly five, for Dana, Ana, Maya, Sam and Ben. Running it again at 09:00 creates none.',
  'The digests match the table in section 13. Sam\'s lists "Import client data · Bluebird (3 days)" under Overdue and "Verify access and permissions · Bluebird (Ben, 2 days)" under On your projects. Maya\'s lists "Train client champions · Harbor Studio" under Due today. Ana\'s contains only "Import client data · Bluebird (Sam, 3 days)".',
  'Dana completes both Northwind Kickoff tasks (the activity log shows "Completed by Dana Ruiz for Maya Chen") and hands off to Sam with a note. The outbox gains exactly two emails: the handoff to Sam, with the note and "Import client data", and "Setup has started on Northwind · Customer portal" to Ben. With no email provider configured, both show "logged".',
  'Sam puts Bluebird on hold with the reason "Client paused for budget review". Its card shows On hold and no overdue label. Signed in as Ben, "Verify access and permissions" cannot be ticked and a direct request is refused. Ben, Maya and Dana each get an on-hold email; Sam does not.',
  'Move the clock 5 days forward. Sam resumes Bluebird; the dialog proposes moving open due dates 5 days later and he accepts. Each open task is due 5 days later than before, and the card shows "2 overdue" again (3 days and 2 days).',
  'Signed in as Sam, Harbor Studio has no Cancel action and a direct request is refused. Dana cancels it with the reason "Client churned": it leaves the Board (it shows with "Show cancelled"), its checkboxes are locked, and Maya gets a cancellation email.',
  'Dana tries to deactivate Ben and is told he owns 2 open tasks. She uses "Reassign all to…" Lee: both "Verify access and permissions" tasks (Northwind and Bluebird) move to Lee, Lee gets one email listing them, and Ben can now be deactivated. Admin → Templates warns that Ben Cho is inactive, and a new project from "Implementation · standard" gives that task to its project owner.',
];

export async function outbox(page) {
  await go(page, '/admin/outbox?all=1');
  const rows = page.locator('main tbody tr');
  const n = await rows.count();
  const out = [];
  for (let i = 0; i < n; i++) {
    const cells = (await rows.nth(i).locator('td').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
    if (cells.length < 6) continue;
    const href = await rows.nth(i).locator('a').first().getAttribute('href').catch(() => null);
    out.push({ created: cells[0], recipient: cells[1], kind: cells[2], subject: cells[3], status: cells[4], attempts: cells[5], href });
  }
  return out;
}
async function body(page, row) {
  await go(page, row.href);
  return (await page.locator('main').innerText()).replace(/[ \t]+/g, ' ');
}
async function runJob(page) {
  await go(page, '/admin/outbox');
  await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Run job now' }).click()]);
  await page.waitForLoadState('load');
}
const digests = (rows) => rows.filter((r) => r.kind === 'digest');

function section(b, name, next) {
  const i = b.indexOf(name);
  if (i < 0) return '';
  let j = b.length;
  for (const n of next) { const k = b.indexOf(n, i + name.length); if (k > 0 && k < j) j = k; }
  return b.slice(i + name.length, j);
}
const SECTIONS = ['Overdue', 'Due today', 'On your projects', 'Late across the team'];
function sections(b) {
  const o = {};
  for (const s of SECTIONS) o[s] = section(b, s, SECTIONS.filter((x) => x !== s).concat(['Open the', 'http', '\n\n\n']));
  return o;
}

export const checks = [
  { phase: 3, text: T[0], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    await setClock(page, isoToday(), '07:00');
    await runJob(page);
    let rows = await outbox(page);
    assert(digests(rows).length === 0, '07:00 created digests: ' + digests(rows).length);
    await setClock(page, isoToday(), '08:00');
    await runJob(page);
    rows = await outbox(page);
    const d = digests(rows);
    const who = d.map((r) => r.recipient.split(' ')[0]).sort();
    assert(d.length === 5 && JSON.stringify(who) === JSON.stringify(['Ana', 'Ben', 'Dana', 'Maya', 'Sam']), '08:00 digests: ' + d.map((r) => r.recipient).join(', '));
    await setClock(page, isoToday(), '09:00');
    await runJob(page);
    rows = await outbox(page);
    assert(digests(rows).length === 5, '09:00 added digests: ' + digests(rows).length);
    return `07:00: 0 digests. 08:00: 5 digests (${d.map((r) => r.recipient).join('; ')}). 09:00: still 5.`;
  } },
  { phase: 3, text: T[1], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    const rows = digests(await outbox(page));
    const by = {};
    for (const r of rows) by[r.recipient.split(' ')[0]] = sections(await body(page, r));
    const has = (who, sec, s) => assert(by[who][sec].includes(s), `${who} ${sec} lacks "${s}": ${JSON.stringify(by[who])}`);
    const lacks = (who, sec) => assert(!by[who][sec].trim() || !/·/.test(by[who][sec]), `${who} has ${sec}: ${by[who][sec]}`);
    // Dana
    has('Dana', 'Overdue', 'Confirm success criteria · Northwind (2 days)');
    has('Dana', 'On your projects', 'Run kickoff workshop · Northwind (Maya, 1 day)');
    has('Dana', 'Late across the team', 'Import client data · Bluebird (Sam, 3 days)');
    lacks('Dana', 'Due today');
    // Ana
    has('Ana', 'Late across the team', 'Import client data · Bluebird (Sam, 3 days)');
    for (const s of ['Overdue', 'Due today', 'On your projects']) lacks('Ana', s);
    const anaItems = (by.Ana['Late across the team'].match(/·/g) || []).length;
    assert(anaItems === 1, 'Ana has more items: ' + by.Ana['Late across the team']);
    // Maya
    has('Maya', 'Overdue', 'Run kickoff workshop · Northwind (1 day)');
    has('Maya', 'Due today', 'Train client champions · Harbor Studio');
    lacks('Maya', 'On your projects'); lacks('Maya', 'Late across the team');
    // Sam
    has('Sam', 'Overdue', 'Import client data · Bluebird (3 days)');
    has('Sam', 'On your projects', 'Verify access and permissions · Bluebird (Ben, 2 days)');
    lacks('Sam', 'Due today'); lacks('Sam', 'Late across the team');
    // Ben
    has('Ben', 'Overdue', 'Verify access and permissions · Bluebird (2 days)');
    for (const s of ['Due today', 'On your projects', 'Late across the team']) lacks('Ben', s);
    const fmt = (w) => SECTIONS.filter((s) => by[w][s].includes('·')).map((s) => `${s}: ${by[w][s].trim().replace(/\s+/g, ' ')}`).join(' / ');
    return ['Dana', 'Ana', 'Maya', 'Sam', 'Ben'].map((w) => `${w} — ${fmt(w)}`).join(' || ');
  } },
  { phase: 3, text: T[2], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    const before = (await outbox(page)).length;
    await openProject(page, 'Northwind');
    await tick(page, 'Confirm success criteria');
    await tick(page, 'Run kickoff workshop');
    const log = (await activityLog(page)).join(' | ');
    assert(log.includes('Completed by Dana Ruiz for Maya Chen'), 'log: ' + log);
    await handOff(page, 'Sam Okafor', 'Data export arrives Friday');
    await page.waitForTimeout(500);
    const rows = await outbox(page);
    const fresh = rows.slice(0, rows.length - before);
    assert(fresh.length === 2, 'new rows: ' + JSON.stringify(fresh));
    const toSam = fresh.find((r) => r.recipient.startsWith('Sam'));
    const toBen = fresh.find((r) => r.recipient.startsWith('Ben'));
    assert(toSam && toBen, 'recipients ' + fresh.map((r) => r.recipient));
    const bs = await body(page, toSam), bb = await body(page, toBen);
    assert(bs.includes('Data export arrives Friday') && bs.includes('Import client data'), 'Sam body: ' + bs);
    assert(bb.includes('Setup has started on Northwind · Customer portal'), 'Ben body: ' + bb);
    assert(toSam.status === 'logged' && toBen.status === 'logged', 'statuses ' + toSam.status + ' ' + toBen.status);
    const line = (b, s) => b.split('\n').find((l) => l.includes(s)) || '';
    return `Log: "Completed by Dana Ruiz for Maya Chen". Outbox +2: to ${toSam.recipient} (${toSam.kind}, ${toSam.status}): "${line(bs, 'handed Northwind')}"; to ${toBen.recipient} (${toBen.kind}, ${toBen.status}): "${line(bb, 'Setup has started')}".`;
  } },
  { phase: 3, text: T[3], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    const before = (await outbox(page)).length;
    await signInAs(page, 'Sam Okafor');
    await openProject(page, 'Bluebird');
    await page.locator('#hold summary').click();
    await page.locator('#hold input[name=reason]').fill('Client paused for budget review');
    await Promise.all([page.waitForNavigation(), page.locator('#hold').getByRole('button', { name: 'Put on hold' }).click()]);
    await go(page, '/');
    const { t } = await boardCard(page, 'Bluebird');
    assert(t.includes('On hold') && !/overdue/.test(t), 'card: ' + t);
    await signInAs(page, 'Ben Cho');
    await openProject(page, 'Bluebird');
    assert(await taskLi(page, 'Verify access and permissions').locator('input[type=checkbox]').isDisabled(), 'Ben can tick');
    const r = await apiAs(page, 'POST', await taskAction(page, 'Verify access and permissions'), { form: {} });
    await page.reload();
    assert(r.status >= 400 && (await taskLi(page, 'Verify access and permissions').getAttribute('data-status')) === 'open', 'Ben direct ' + r.status);
    await signInAs(page, 'Dana Ruiz');
    await page.waitForTimeout(300);
    const rows = await outbox(page);
    const fresh = rows.slice(0, rows.length - before);
    const who = fresh.filter((x) => x.kind === 'on_hold').map((x) => x.recipient.split(' ')[0]).sort();
    assert(JSON.stringify(who) === JSON.stringify(['Ben', 'Dana', 'Maya']) && fresh.length === 3, 'on-hold emails: ' + JSON.stringify(fresh.map((x) => x.recipient + ':' + x.kind)));
    return `Card: "${t}". Ben: checkbox disabled; direct complete -> ${r.status}. On-hold emails to ${fresh.map((x) => x.recipient).join(', ')}; none to Sam.`;
  } },
  { phase: 3, text: T[4], fn: async ({ page }) => {
    await signInAs(page, 'Sam Okafor');
    await openProject(page, 'Bluebird');
    const titles = await page.locator('main li.task[data-status=open]').evaluateAll((ls) => ls.map((l) => l.dataset.task));
    const dueOf = async () => { const o = {}; for (const t of titles) o[t] = ((await taskLi(page, t).innerText()).match(/due ([A-Z][a-z]{2} \d{1,2})/) || [])[1]; return o; };
    const before = await dueOf();
    await signInAs(page, 'Dana Ruiz');
    await clockDays(page, 5);
    await signInAs(page, 'Sam Okafor');
    await openProject(page, 'Bluebird');
    const daysIn = page.locator('form[action$="/resume"] input[name=days]');
    const proposed = await daysIn.inputValue();
    assert(proposed === '5', 'proposed ' + proposed);
    const resumeText = (await page.locator('form[action$="/resume"]').innerText()).replace(/\s+/g, ' ');
    await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Resume' }).click()]);
    await openProject(page, 'Bluebird');
    const after = await dueOf();
    const yr = new Date().getFullYear();
    for (const t of titles) {
      const b = new Date(`${before[t]}, ${yr} 12:00`); b.setDate(b.getDate() + 5);
      const want = b.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      assert(after[t] === want, `${t}: ${before[t]} -> ${after[t]} (want ${want})`);
    }
    await go(page, '/');
    const { t } = await boardCard(page, 'Bluebird');
    assert(t.includes('2 overdue') && !t.includes('On hold'), 'card ' + t);
    await openProject(page, 'Bluebird');
    const imp = (await taskLi(page, 'Import client data').innerText()).replace(/\s+/g, ' ');
    const ver = (await taskLi(page, 'Verify access and permissions').innerText()).replace(/\s+/g, ' ');
    assert(imp.includes('3 days overdue') && ver.includes('2 days overdue'), imp + ' / ' + ver);
    return `Resume form proposed ${proposed} days ("${resumeText.slice(0, 160)}"). Due dates ${titles.map((x) => `${x} ${before[x]} -> ${after[x]}`).join('; ')}. Card "${t}"; Import client data 3 days overdue, Verify access and permissions 2 days overdue.`;
  } },
  { phase: 3, text: T[5], fn: async ({ page }) => {
    await signInAs(page, 'Sam Okafor');
    const path = await openProject(page, 'Harbor Studio');
    const c = await page.locator('#cancel').count() + await page.getByRole('button', { name: 'Cancel project' }).count();
    assert(c === 0, 'Sam sees Cancel');
    const r = await apiAs(page, 'POST', path + '/cancel', { form: { reason: 'Sam tries' } });
    assert(r.status === 403, 'Sam direct cancel ' + r.status);
    await signInAs(page, 'Dana Ruiz');
    const before = (await outbox(page)).length;
    await openProject(page, 'Harbor Studio');
    await page.locator('#cancel summary').click();
    await page.locator('#cancel input[name=reason], #cancel textarea[name=reason]').first().fill('Client churned');
    await Promise.all([page.waitForNavigation(), page.locator('#cancel').getByRole('button', { name: 'Cancel project' }).click()]);
    const cbs = page.locator('main li.task input[type=checkbox]');
    const n = await cbs.count();
    for (let i = 0; i < n; i++) assert(await cbs.nth(i).isDisabled(), 'checkbox enabled after cancel');
    await go(page, '/');
    assert((await page.locator('li.pcard', { hasText: 'Harbor Studio' }).count()) === 0, 'Harbor still on Board');
    await go(page, '/?cancelled=1');
    const shown = (await page.locator('li.pcard', { hasText: 'Harbor Studio' }).first().innerText()).replace(/\s+/g, ' ');
    await page.waitForTimeout(300);
    const rows = await outbox(page);
    const fresh = rows.slice(0, rows.length - before);
    const maya = fresh.filter((x) => x.recipient.startsWith('Maya') && x.kind === 'cancelled');
    assert(maya.length === 1, 'Maya cancellation emails: ' + JSON.stringify(fresh));
    return `Sam: no Cancel action; direct POST -> 403. Dana cancelled: ${n} checkboxes disabled; not on Board; with Show cancelled: "${shown}". New outbox rows: ${fresh.map((x) => x.recipient + ' (' + x.kind + ')').join(', ')}.`;
  } },
  { phase: 3, text: T[6], fn: async ({ page }) => {
    await signInAs(page, 'Dana Ruiz');
    await go(page, '/admin/people');
    await page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: 'Ben Cho' }) }).getByRole('button', { name: 'Deactivate' }).click();
    await page.waitForLoadState('load');
    const err = await errorText(page);
    assert(/2 open tasks/.test(err), 'deactivate msg: ' + err);
    const before = (await outbox(page)).length;
    await go(page, '/admin/people');
    const row = page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: 'Ben Cho' }) });
    await row.locator('details.reassign summary').click();
    await row.locator('select[name=to_person_id]').selectOption({ label: 'Lee Park' });
    await Promise.all([page.waitForNavigation(), row.getByRole('button', { name: 'Reassign all' }).click()]);
    for (const c of ['Northwind', 'Bluebird']) {
      await openProject(page, c);
      const v = (await taskLi(page, 'Verify access and permissions').innerText()).replace(/\s+/g, ' ');
      assert(v.includes('Lee Park'), c + ' Verify: ' + v);
    }
    await page.waitForTimeout(300);
    const rows = await outbox(page);
    const fresh = rows.slice(0, rows.length - before);
    const lee = fresh.filter((x) => x.recipient.startsWith('Lee'));
    assert(lee.length === 1 && fresh.length === 1, 'emails: ' + JSON.stringify(fresh));
    const lb = await body(page, lee[0]);
    assert(lb.includes('Northwind') && lb.includes('Bluebird') && (lb.match(/Verify access and permissions/g) || []).length >= 2, 'Lee body: ' + lb);
    await go(page, '/admin/people');
    await page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: 'Ben Cho' }) }).getByRole('button', { name: 'Deactivate' }).click();
    await page.waitForLoadState('load');
    await go(page, '/admin/people');
    const benRow = (await page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: 'Ben Cho' }) }).innerText()).replace(/\s+/g, ' ');
    assert(/Inactive/.test(benRow), 'Ben not inactive: ' + benRow);
    await go(page, '/admin/templates');
    const tl = await text(page, 'main');
    assert(tl.includes('Ben Cho is inactive'), 'no template warning: ' + tl.slice(0, 400));
    await go(page, '/projects/new');
    await page.getByLabel('Client name').fill('Ridgeway');
    await page.getByLabel('Project name').fill('Partner portal');
    await page.getByLabel('Template').selectOption({ label: 'Implementation · standard' });
    await page.getByLabel('Project owner').selectOption({ label: 'Dana Ruiz' });
    await page.waitForFunction(() => document.body.innerText.includes('Approve go-live checklist'));
    await page.waitForTimeout(300);
    const prev = (await page.locator('#new-project').innerText()).replace(/\s+/g, ' ');
    assert(prev.includes('Ben Cho is inactive; assigned to Dana Ruiz.'), 'preview warning: ' + prev.slice(0, 800));
    await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Create project' }).click()]);
    const v = (await taskLi(page, 'Verify access and permissions').innerText()).replace(/\s+/g, ' ');
    assert(v.includes('Dana Ruiz'), 'new project Verify owner: ' + v);
    const warn = (tl.match(/Warning: Ben Cho is inactive[^.]*\./) || [""])[0].trim();
    return `Refused: "${err}". Reassign all to Lee: Verify on Northwind and Bluebird now Lee Park; one email to Lee listing both ("${lb.split('\n').filter((l) => /Verify/.test(l)).join(' / ').slice(0, 300)}"). Ben then deactivated (${benRow}). Templates: "${warn}". New Ridgeway project preview "Ben Cho is inactive; assigned to Dana Ruiz."; saved task: "${v}".`;
  } },
];
