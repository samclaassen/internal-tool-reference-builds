const L = require('./lib');
const { BASE, tid, assert } = L;

async function runJob(page) {
  await page.goto(BASE + '/schedules');
  await Promise.all([page.waitForLoadState('load'), tid(page, 'run-job-button').click()]);
  await tid(page, 'job-run-result').waitFor();
  const r = tid(page, 'job-run-result');
  return {
    created: Number(await r.getAttribute('data-created')),
    missed: Number(await r.getAttribute('data-missed')),
    emails: Number(await r.getAttribute('data-emails')),
    text: (await r.innerText()).replace(/\s+/g, ' ').trim(),
    createdIds: await page.locator('[data-testid^="job-created-I-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid').replace('job-created-', ''))),
    missedIds: await page.locator('[data-testid^="job-missed-I-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid').replace('job-missed-', ''))),
  };
}

async function outbox(page) {
  await page.goto(BASE + '/outbox');
  return page.locator('[data-testid^="outbox-row-"]').evaluateAll((els) => els.map((e) => ({ id: e.getAttribute('data-testid').replace('outbox-row-', ''), to: e.getAttribute('data-to'), kind: e.getAttribute('data-kind'), text: e.innerText })));
}

const state = {};

module.exports = {
  runJob, outbox,
  checks: [
    {
      text: "Signed in as Sam, Today lists the Daily opening checklists due today at Riverside and Harbor, and not Hilltop's.",
      async run(page) {
        await L.signInAs(page, 'sam');
        await page.goto(BASE + '/today');
        const items = await page.locator('[data-testid^="today-inspection-I-"]').evaluateAll((els) => els.map((e) => ({ id: e.getAttribute('data-testid').replace('today-inspection-', ''), site: e.getAttribute('data-site'), group: e.getAttribute('data-group'), text: e.innerText })));
        const due = items.filter((i) => i.group === 'due_today' && /Daily opening checklist/.test(i.text));
        const sites = due.map((i) => i.site).sort();
        assert(sites.includes('s_riverside') && sites.includes('s_harbor'), 'due today sites: ' + sites);
        assert(!items.some((i) => i.site === 's_hilltop'), 'Hilltop appears on Today');
        const body = await tid(page, 'today-inspections').innerText();
        assert(!body.includes('Hilltop'), 'Hilltop text on Today');
        state.harbor = due.find((i) => i.site === 's_harbor').id;
        return `Sam's Today (Oct 15, 2026), "Due today": ${due.map((i) => `${i.id} Daily opening checklist at ${i.site === 's_harbor' ? 'Harbor' : 'Riverside'}`).join(', ')}; no Hilltop inspection anywhere on the page.`;
      },
    },
    {
      text: "Moving the clock to 21:01 with Harbor's checklist not done and running the job marks it missed and emails Amy; running it again sends nothing more.",
      async run(page) {
        await L.signInAs(page, 'dana');
        const h = state.harbor;
        assert(h, 'Harbor checklist unknown');
        const before = await outbox(page);
        await L.setClock(page, '2026-10-15T21:01');
        const clock = await tid(page, 'dev-clock').innerText();
        assert(clock.includes('Oct 15, 2026, 21:01'), 'clock ' + clock);
        const r1 = await runJob(page);
        assert(r1.missedIds.includes(h), 'job did not mark ' + h + ' missed: ' + r1.text);
        await page.goto(BASE + '/inspections?status=missed');
        const st = (await tid(page, `inspection-status-${h}`).innerText()).trim();
        assert(st === 'Missed', h + ' status ' + st);
        const after1 = await outbox(page);
        const newMails = after1.filter((m) => !before.some((b) => b.id === m.id));
        const amy = newMails.find((m) => m.to === 'amy@northline.example' && /Missed: Daily opening checklist at Harbor, Oct 15/.test(m.text));
        assert(amy, 'no missed email to Amy: ' + JSON.stringify(newMails.map((m) => m.to + ' ' + m.text.slice(0, 70))));
        const r2 = await runJob(page);
        const after2 = await outbox(page);
        assert(after2.length === after1.length, `second run added ${after2.length - after1.length} emails`);
        assert(r2.missed === 0 && r2.emails === 0, 'second run did something: ' + r2.text);
        return `Clock set to Thu, Oct 15, 2026, 21:01; Run job now marked ${h} (Harbor's checklist) Missed and wrote "Missed: Daily opening checklist at Harbor, Oct 15" to amy@northline.example (${newMails.length} new emails in that run). Second run: ${r2.missed} missed, ${r2.emails} emails; outbox stayed at ${after2.length}.`;
      },
    },
    {
      text: 'Moving the clock to Nov 3 and running the job creates the November Monthly store audits for all three stores, due Nov 6.',
      async run(page) {
        await L.signInAs(page, 'dana');
        await L.setClock(page, '2026-11-03T10:00');
        const r = await runJob(page);
        await page.goto(BASE + '/inspections?status=due');
        const rows = await page.locator('[data-testid^="inspection-row-"]', { hasText: 'Monthly store audit' }).evaluateAll((els) => els.map((e) => ({ id: e.getAttribute('data-testid').replace('inspection-row-', ''), text: e.innerText.replace(/\s+/g, ' ') })));
        const nov = rows.filter((x) => /Nov 6/.test(x.text));
        const stores = ['Riverside', 'Harbor', 'Hilltop'].filter((s) => nov.some((x) => x.text.includes(s)));
        assert(stores.length === 3, 'November audits found for: ' + stores + ' / ' + JSON.stringify(rows));
        assert(nov.every((x) => r.createdIds.includes(x.id)), 'audits not created by this job run');
        return `Clock set to Tue, Nov 3, 2026, 10:00; Run job now created ${r.created} inspections, including ${nov.map((x) => x.id).join(', ')}: Monthly store audit at ${stores.join(', ')}, each due Nov 6 (Inspections list, status Due).`;
      },
    },
  ],
};
