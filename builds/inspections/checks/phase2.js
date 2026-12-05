const path = require('path');
const L = require('./lib');
const { BASE, tid, assert } = L;
const P1 = require('./phase1');

// Find today's scheduled Daily opening checklist at a site in the signed-in user's list and start it.
async function startTodaysDaily(page, siteName) {
  await page.goto(BASE + '/inspections?status=due');
  const rows = page.locator('[data-testid^="inspection-row-"]', { hasText: 'Daily opening checklist' }).filter({ hasText: siteName });
  const n = await rows.count();
  assert(n >= 1, `no due Daily opening checklist at ${siteName}`);
  const num = (await rows.first().getAttribute('data-testid')).replace('inspection-row-', '');
  await Promise.all([page.waitForURL(new RegExp(`/inspections/${num}`)), tid(page, `start-scheduled-${num}`).click()]);
  return num;
}

async function closeOnActionPage(page, number, note, photo) {
  await page.goto(`${BASE}/actions/${number}`);
  if (note !== null) await tid(page, `close-note-${number}`).fill(note);
  if (photo) await tid(page, `close-photo-${number}`).setInputFiles(photo);
  await Promise.all([page.waitForLoadState('load'), tid(page, `close-submit-${number}`).click()]);
  await page.waitForLoadState('load');
}

async function refusalText(page, number) {
  const loc = page.locator(`[data-testid="close-error-${number}"], [data-testid="error-box"]`);
  if (!(await loc.count())) return '';
  return (await loc.allInnerTexts()).join(' ').replace(/\s+/g, ' ').trim();
}

async function outboxRows(page) {
  await page.goto(BASE + '/outbox');
  return page.locator('[data-testid^="outbox-row-"]').evaluateAll((els) => els.map((e) => ({ id: e.getAttribute('data-testid'), to: e.getAttribute('data-to'), kind: e.getAttribute('data-kind'), status: e.getAttribute('data-status'), text: e.innerText })));
}

const state = {};

module.exports = {
  startTodaysDaily, closeOnActionPage, outboxRows,
  checks: [
    {
      text: 'Sam completes today\'s Daily opening checklist at Harbor with Fridge temperature 9: a high-priority action "Fridge temperature" is created for Amy, due tomorrow, and she is emailed.',
      async run(page) {
        await L.signInAs(page, 'sam');
        const n = await startTodaysDaily(page, 'Harbor');
        const answers = await P1.answersFor(page, n, { 'fridge-temp': { value: 9 } });
        // find the fridge question id by its text
        const r = await page.request.get(`${BASE}/inspections/${n}`, { headers: { Accept: 'application/json' } });
        const j = await r.json();
        const fridge = j.template.sections.flatMap((s) => s.questions).find((q) => /Fridge temperature/.test(q.text));
        delete answers['fridge-temp'];
        answers[fridge.id] = { value: 9 };
        await L.answerInspection(page, n, answers);
        await L.sign(page, n, 'Sam Patel');
        await Promise.all([page.waitForURL(/\/report/), tid(page, 'complete-button').click()]);
        // the action appears on the report
        const actionLinks = await page.locator('[data-testid^="action-A-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid').replace('action-', '')));
        assert(actionLinks.length === 1, 'actions on report: ' + actionLinks);
        const num = actionLinks[0];
        state.fridgeAction = num;
        // Amy sees it on her Actions screen
        await L.signInAs(page, 'amy');
        await page.goto(BASE + '/actions');
        const row = tid(page, `action-row-${num}`);
        assert(await row.count() === 1, 'Amy does not see ' + num);
        const title = (await tid(page, `action-title-${num}`).innerText()).trim();
        const pri = (await tid(page, `action-priority-${num}`).innerText()).trim();
        const who = (await tid(page, `action-assignee-${num}`).innerText()).trim();
        const due = (await tid(page, `action-due-${num}`).innerText()).trim();
        assert(title === 'Fridge temperature', 'title ' + title);
        assert(/high/i.test(pri), 'priority ' + pri);
        assert(who === 'Amy Chen', 'assignee ' + who);
        assert(due.startsWith('Oct 16'), 'due ' + due);
        // the email to Amy is in the outbox
        await L.signInAs(page, 'dana');
        const rows = await outboxRows(page);
        const mail = rows.find((m) => m.to === 'amy@northline.example' && /Fridge temperature/.test(m.text));
        assert(mail, 'no email to Amy: ' + JSON.stringify(rows.map((m) => m.to + ' ' + m.text.slice(0, 80))));
        const subj = (await tid(page, mail.id.replace('outbox-row-', 'outbox-subject-')).innerText()).trim();
        assert(subj === 'New action at Harbor: Fridge temperature (due Oct 16)', 'subject ' + subj);
        return `Sam started ${n} (today's Daily opening checklist at Harbor), entered Fridge temperature 9 and completed it. ${num} "${title}" was created: priority ${pri}, assigned to ${who}, due ${due} (tomorrow). Outbox: to amy@northline.example, "${subj}", status ${mail.status}.`;
      },
    },
    {
      text: 'A-0032 shows as overdue, and closing it without a note is refused; closing the new Fridge temperature action (high priority) without a photo is refused.',
      async run(page) {
        await L.signInAs(page, 'dana');
        await page.goto(BASE + '/actions');
        const od = await tid(page, 'action-overdue-A-0032').count();
        const odText = od ? (await tid(page, 'action-overdue-A-0032').innerText()).trim() : '';
        assert(od === 1 && odText === 'Overdue', 'A-0032 overdue badge missing');
        await closeOnActionPage(page, 'A-0032', '', null);
        const err1 = await refusalText(page, 'A-0032');
        assert(/note/i.test(err1), 'no refusal for missing note: ' + err1);
        await page.goto(BASE + '/actions');
        assert((await tid(page, 'action-status-A-0032').innerText()).trim() === 'Open', 'A-0032 not open after refusal');
        const d1 = await page.request.post(`${BASE}/actions/A-0032/close`, { headers: { Accept: 'application/json', Origin: BASE }, multipart: { note: '' } });
        assert(d1.status() === 400, 'direct close without note ' + d1.status());
        const fa = state.fridgeAction;
        assert(fa, 'fridge action unknown');
        await closeOnActionPage(page, fa, 'Fridge door seal replaced, reading 4 °C an hour later.', null);
        const err2 = await refusalText(page, fa);
        assert(/photo/i.test(err2), 'no refusal for missing photo: ' + err2);
        await page.goto(BASE + '/actions');
        assert((await tid(page, `action-status-${fa}`).innerText()).trim() === 'Open', fa + ' not open after refusal');
        const d2 = await page.request.post(`${BASE}/actions/${fa}/close`, { headers: { Accept: 'application/json', Origin: BASE }, multipart: { note: 'fixed' } });
        assert(d2.status() === 400, 'direct close without photo ' + d2.status());
        return `Actions shows A-0032 (Stockroom tidy, due Oct 13) with an "Overdue" badge. Closing it with an empty note was refused ("${err1.trim()}"; direct POST 400) and it stayed Open. Closing ${fa} (Fridge temperature, high) with a note but no photo was refused ("${err2.trim()}"; direct POST 400) and it stayed Open.`;
      },
    },
    {
      text: 'Completing another Monthly store audit at Riverside with Fire exit clear answered No marks it as a repeat failure and emails Dana.',
      async run(page) {
        await L.signInAs(page, 'sam');
        const n = await P1.startByHand(page, 'Monthly store audit (v3)', 'Riverside');
        const answers = await P1.answersFor(page, n, { 'sf-fire-exit': 'no' });
        await L.answerInspection(page, n, answers);
        await L.uploadPhoto(page, n, 2, 'sf-fire-exit', path.join(L.FIX, 'fire-exit.jpg'));
        await L.sign(page, n, 'Sam Patel');
        await Promise.all([page.waitForURL(/\/report/), tid(page, 'complete-button').click()]);
        const badge = tid(page, 'repeat-badge-sf-fire-exit');
        assert(await badge.count() === 1, 'no repeat badge on report');
        const btext = (await badge.innerText()).trim();
        const others = await page.locator('[data-testid^="repeat-badge-"]').count();
        assert(others === 1, 'repeat badges ' + others);
        const act = (await page.locator('[data-testid^="action-A-"]').first().getAttribute('data-testid')).replace('action-', '');
        await L.signInAs(page, 'dana');
        await page.goto(BASE + '/actions');
        assert(await tid(page, `action-repeat-${act}`).count() === 1, 'action not flagged as repeat');
        const rows = await outboxRows(page);
        const mail = rows.find((m) => m.to === 'dana@northline.example' && m.kind && /repeat/i.test(m.kind));
        assert(mail, 'no repeat-failure email to Dana');
        const subj = (await tid(page, mail.id.replace('outbox-row-', 'outbox-subject-')).innerText()).trim();
        assert(subj === 'Repeat failure at Riverside: Fire exit clear', 'subject ' + subj);
        return `Sam completed ${n} (Monthly store audit, Riverside) with Fire exit clear No (photo attached). The report badges Fire exit clear "${btext}"; ${act} carries the repeat flag on Actions. Outbox: to dana@northline.example, "${subj}" (${mail.status}).`;
      },
    },
    {
      text: "Signed in as Luis, he can close Riverside's actions but not Harbor's, including by a direct request.",
      async run(page) {
        await L.signInAs(page, 'luis');
        await page.goto(BASE + '/actions');
        const harbor = await page.locator('[data-testid^="action-row-"][data-site="s_harbor"]').count();
        assert(harbor === 0, 'Luis sees Harbor actions');
        await closeOnActionPage(page, 'A-0032', 'Stockroom cleared and boxes racked.', null);
        await page.goto(BASE + '/actions');
        const st = (await tid(page, 'action-status-A-0032').innerText()).trim();
        assert(st === 'Done', 'A-0032 status ' + st);
        const fa = state.fridgeAction;
        const view = await page.request.get(`${BASE}/actions/${fa}`, { maxRedirects: 0 });
        const d = await page.request.post(`${BASE}/actions/${fa}/close`, { headers: { Accept: 'application/json', Origin: BASE }, multipart: { note: 'done', photo: { name: 'fixed.jpg', mimeType: 'image/jpeg', buffer: require('fs').readFileSync(path.join(L.FIX, 'fixed.jpg')) } } });
        assert(d.status() === 403, 'direct close of Harbor action ' + d.status());
        await L.signInAs(page, 'amy');
        await page.goto(BASE + '/actions');
        const fst = (await tid(page, `action-status-${fa}`).innerText()).trim();
        assert(fst === 'Open', 'Harbor action changed: ' + fst);
        return `Luis's Actions list has no Harbor rows; he closed A-0032 (Riverside) with a note and it shows Done. A direct GET of ${fa} (Harbor) -> ${view.status()} and a direct close POST with note and photo -> ${d.status()}; Amy still sees ${fa} Open.`;
      },
    },
  ],
};
