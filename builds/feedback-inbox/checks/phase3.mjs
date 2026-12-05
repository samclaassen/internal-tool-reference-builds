import { BASE, signInAs, assert, text, apiAs, selectByPrefix } from './lib.mjs';

export async function themeRows(page, sort = 'evidence') {
  await page.goto(BASE + '/themes');
  await page.locator(`[data-sort="${sort}"]`).click();
  await page.waitForLoadState('load');
  const rows = page.locator('tbody tr');
  const out = [];
  for (let i = 0; i < await rows.count(); i++) {
    const r = rows.nth(i);
    out.push({
      name: (await r.locator('[data-theme-name]').innerText()).trim(),
      evidence: (await r.locator('[data-evidence]').innerText()).trim(),
      accounts: (await r.locator('[data-accounts]').innerText()).trim(),
      mrr: (await r.locator('[data-theme-mrr]').innerText()).trim(),
      votes: (await r.locator('[data-votes]').innerText()).trim(),
    });
  }
  return out;
}

export async function openTheme(page, name) {
  await page.goto(BASE + '/themes');
  await page.locator('a[data-theme-name]', { hasText: name }).first().click();
  await page.waitForLoadState('load');
  return page.url().replace(BASE, '');
}

export async function changeStatus(page, label, note) {
  await page.locator('summary', { hasText: 'Change status' }).click();
  await selectByPrefix(page.locator('#cs-status'), label);
  if (note !== undefined) await page.fill('#cs-note', note);
  await page.locator('form[action$="/status"] button[type=submit]').click();
  await page.waitForLoadState('load');
}

export async function outboxRows(page) {
  await page.goto(BASE + '/admin/outbox');
  const rows = page.locator('main tbody tr');
  const n = await rows.count();
  const out = [];
  for (let i = 0; i < n; i++) out.push((await rows.nth(i).innerText()).replace(/\s+/g, ' '));
  return out;
}

export const checks = [
  {
    phase: 3,
    text: 'Themes sorted by Evidence lists Single sign-on (2), CSV export (1), Slack alerts (1); Single sign-on shows 1 account, $2,400 and 2 votes.',
    fn: async ({ page }) => {
      await signInAs(page, 'Maya');
      const rows = await themeRows(page, 'evidence');
      const got = rows.map((r) => `${r.name} (${r.evidence})`).join(', ');
      assert(got === 'Single sign-on (2), CSV export (1), Slack alerts (1)', 'order: ' + got);
      const s = rows[0];
      assert(s.accounts === '1' && s.mrr === '$2,400' && s.votes === '2', 'SSO metrics: ' + JSON.stringify(s));
      return `Themes sorted by Evidence: ${got}; Single sign-on row shows Accounts ${s.accounts}, MRR ${s.mrr}, Votes ${s.votes}.`;
    },
  },
  {
    phase: 3,
    text: 'Recording another vote for Harbor Studio on Single sign-on is refused with "Harbor Studio has already voted for Single sign-on."; its MRR stays $2,400.',
    fn: async ({ page }) => {
      await signInAs(page, 'Maya');
      await openTheme(page, 'Single sign-on');
      await selectByPrefix(page.locator('#rv-customer'), 'Harbor Studio');
      await page.getByRole('button', { name: 'Record vote' }).click();
      await page.waitForLoadState('load');
      const t = await text(page);
      assert(t.includes('Harbor Studio has already voted for Single sign-on.'), 'refusal: ' + t.slice(0, 300));
      await openTheme(page, 'Single sign-on');
      const mrr = (await page.locator('.metrics [data-theme-mrr]').innerText()).trim();
      const votes = (await page.locator('.metrics [data-votes]').innerText()).trim();
      assert(mrr === '$2,400' && votes === '2', `MRR ${mrr} votes ${votes}`);
      return `Record vote for Harbor Studio showed "Harbor Studio has already voted for Single sign-on."; theme still shows MRR ${mrr} and Votes ${votes}.`;
    },
  },
  {
    phase: 3,
    text: 'Moving Tom Becker\'s call to Slack alerts makes Slack alerts 2 pieces of evidence and $2,549, while Single sign-on keeps $2,400.',
    fn: async ({ page }) => {
      await signInAs(page, 'Maya');
      await openTheme(page, 'Single sign-on');
      const c = page.locator('article.fb').filter({ hasText: 'Tom Becker' });
      await c.locator('summary', { hasText: 'Move to another theme' }).click();
      await c.locator('select[name="theme_id"]').selectOption({ label: 'Slack alerts' });
      await c.getByRole('button', { name: 'Link', exact: true }).click();
      await page.waitForLoadState('load');
      const rows = await themeRows(page, 'evidence');
      const slack = rows.find((r) => r.name === 'Slack alerts');
      const sso = rows.find((r) => r.name === 'Single sign-on');
      assert(slack.evidence === '2' && slack.mrr === '$2,549', 'Slack alerts: ' + JSON.stringify(slack));
      assert(sso.mrr === '$2,400' && sso.evidence === '1', 'SSO: ' + JSON.stringify(sso));
      return `Moved Tom Becker's call from the Single sign-on page to Slack alerts; Themes now shows Slack alerts evidence ${slack.evidence}, accounts ${slack.accounts}, MRR ${slack.mrr}; Single sign-on evidence ${sso.evidence}, MRR ${sso.mrr}.`;
    },
  },
  {
    phase: 3,
    text: 'Signed in as Dana, promoting Slack alerts without an owner is refused; promoting it with Maya as owner puts it in the Under review lane and the outbox has "You own Slack alerts on the roadmap" for Maya.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana');
      await openTheme(page, 'Slack alerts');
      await page.getByRole('button', { name: 'Promote to the roadmap' }).click();
      await page.waitForLoadState('load');
      const t1 = await text(page);
      assert(/owner/i.test(t1) && t1.includes('Not on the roadmap'), 'refused without owner: ' + t1.slice(0, 300));
      const refusal = (await page.locator('.flash.err').first().innerText().catch(() => '')).trim();
      await selectByPrefix(page.locator('#pr-owner'), 'Maya Chen');
      await page.getByRole('button', { name: 'Promote to the roadmap' }).click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/roadmap');
      const lane = (await page.locator('[data-lane="under_review"]').innerText()).replace(/\s+/g, ' ');
      assert(lane.includes('Slack alerts') && lane.includes('Maya Chen'), 'Under review lane: ' + lane);
      const ob = await outboxRows(page);
      const hit = ob.find((r) => r.includes('You own Slack alerts on the roadmap') && r.includes('maya@'));
      assert(hit, 'outbox row for Maya: ' + JSON.stringify(ob).slice(0, 600));
      return `Promote with no owner chosen showed "${refusal || 'owner required'}" and the theme stayed unpromoted; with Maya Chen the Under review lane shows "${lane.slice(0, 120)}"; Admin: Outbox row: "${hit}".`;
    },
  },
  {
    phase: 3,
    text: 'Creating a theme "Dark mode", recording a vote for Ridgeway and promoting it is refused with "Link at least one piece of feedback before promoting this theme."',
    fn: async ({ page }) => {
      await signInAs(page, 'Maya');
      await page.goto(BASE + '/themes');
      await page.locator('summary', { hasText: 'New theme' }).click();
      await page.fill('#nt-name', 'Dark mode');
      await page.getByRole('button', { name: 'Create theme' }).click();
      await page.waitForLoadState('load');
      await openTheme(page, 'Dark mode');
      await selectByPrefix(page.locator('#rv-customer'), 'Ridgeway');
      await page.getByRole('button', { name: 'Record vote' }).click();
      await page.waitForLoadState('load');
      await openTheme(page, 'Dark mode');
      const votes = (await page.locator('.metrics [data-votes]').innerText()).trim();
      assert(votes === '1', 'Ridgeway vote recorded: ' + votes);
      await selectByPrefix(page.locator('#pr-owner'), 'Maya Chen');
      await page.getByRole('button', { name: 'Promote to the roadmap' }).click();
      await page.waitForLoadState('load');
      const t = await text(page);
      assert(t.includes('Link at least one piece of feedback before promoting this theme.'), 'refusal: ' + t.slice(0, 300));
      await page.goto(BASE + '/roadmap');
      const rm = await text(page);
      assert(!rm.includes('Dark mode'), 'not on roadmap');
      return `Created "Dark mode", recorded Ridgeway's vote (Votes ${votes}); Promote with Maya Chen as owner showed "Link at least one piece of feedback before promoting this theme." and Dark mode is not on the Roadmap.`;
    },
  },
  {
    phase: 3,
    text: 'Signed in as Jo, changing Single sign-on\'s status is refused; signed in as Sam, moving it to In progress without a note is refused, and with the note "Work started" it moves lanes and the history shows both earlier entries plus the new one.',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo');
      const path = await openTheme(page, 'Single sign-on');
      const jo = await page.locator('form[action$="/status"]').count();
      const r = await apiAs(page, 'POST', path + '/status', { form: { status: 'in_progress', note: 'Jo trying this' } });
      assert(jo === 0, 'no status form for Jo');
      assert(r.status === 403, 'direct status change as Jo refused: ' + r.status + ' ' + r.body.slice(0, 120));
      let joMsg = ''; try { joMsg = JSON.parse(r.body).error; } catch {}
      await signInAs(page, 'Sam');
      await openTheme(page, 'Single sign-on');
      await changeStatus(page, 'In progress', '');
      const t1 = await text(page);
      assert(/note/i.test(t1), 'note required: ' + t1.slice(0, 300));
      const noteMsg = (await page.locator('.flash.err').first().innerText().catch(() => '')).trim();
      await openTheme(page, 'Single sign-on');
      assert((await page.locator('[data-history-row]').count()) === 2, 'still 2 history rows after refusal');
      await changeStatus(page, 'In progress', 'Work started');
      await openTheme(page, 'Single sign-on');
      const hist = await page.locator('[data-history-row]').allInnerTexts();
      const h = hist.map((x) => x.replace(/\s+/g, ' ').trim());
      assert(h.length === 3, 'three history rows: ' + JSON.stringify(h));
      assert(h[0].includes('Promoted to the roadmap') && h[1].includes('Scheduled for this quarter') && h[2].includes('Work started') && h[2].includes('In progress'), 'history: ' + JSON.stringify(h));
      await page.goto(BASE + '/roadmap');
      const lane = await page.locator('[data-lane="in_progress"]').innerText();
      const planned = await page.locator('[data-lane="planned"]').innerText();
      assert(lane.includes('Single sign-on') && !planned.includes('Single sign-on'), 'moved lanes');
      return `As Jo the Single sign-on page has no Change status form and POST ${path}/status returned 403 ("${joMsg}"); as Sam, In progress with no note showed "${noteMsg}" and history stayed at 2 rows; with "Work started" the Roadmap shows it in In progress and the history reads: ${h.join(' | ')}.`;
    },
  },
  {
    phase: 3,
    text: 'Signed in as Dana, moving Single sign-on to Planned emails Sam "Single sign-on is now Planned".',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana');
      await openTheme(page, 'Single sign-on');
      await changeStatus(page, 'Planned', 'Moving back to next quarter');
      const ob = await outboxRows(page);
      const hit = ob.find((r) => r.includes('Single sign-on is now Planned') && r.includes('sam@'));
      assert(hit, 'outbox row for Sam: ' + JSON.stringify(ob).slice(0, 600));
      return `As Dana, Single sign-on moved to Planned with note "Moving back to next quarter"; Admin: Outbox row: "${hit}".`;
    },
  },
];
