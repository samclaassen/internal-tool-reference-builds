import {
  go, text, assert, apiAs, signInAs, submitAndWait, errorText, setClock, addDays, short,
  today, currentMonday, openWeek, weekStatus, weekTotal, addTime, gridRow, outboxRows, clickSubmit,
} from './common.mjs';

async function approvalRow(page, person) {
  return page.locator('main table.approvals tbody tr').filter({ has: page.locator('td[data-label=Person]', { hasText: person }) });
}

async function projectRow(page, name) {
  return page.locator('main table.projects tbody tr').filter({ has: page.locator('td[data-label=Project]', { hasText: new RegExp('^' + name + '$') }) });
}

async function weekRows(page) {
  const rows = page.locator('main table[aria-label="Hours by week"] tbody tr');
  const out = [];
  for (let i = 0; i < (await rows.count()); i++) out.push((await rows.nth(i).locator('td').allInnerTexts()).map((s) => s.trim()));
  return out; // [week, person, status, hours, rate, value]
}

export const checks = [
  {
    phase: 3,
    text: "Signed in as Maya, Approvals lists Jo Park's week of Oct 5 with 38.00 h; approving it locks it and emails Jo.",
    fn: async ({ page }) => {
      await signInAs(page, 'Maya Chen');
      const prev = addDays(await currentMonday(page), -7);
      await go(page, '/');
      await submitAndWait(page, page.locator('header nav').getByRole('link', { name: /Approvals/ }));
      const row = await approvalRow(page, 'Jo Park');
      assert((await row.count()) === 1, 'Jo Park row in Approvals');
      const rt = (await row.innerText()).replace(/\s+/g, ' ');
      assert(rt.includes(`Week of ${short(prev)}`) && rt.includes('38.00 h'), 'row: ' + rt);
      await submitAndWait(page, row.getByRole('button', { name: 'Approve' }));
      const after = await approvalRow(page, 'Jo Park');
      assert((await after.count()) === 0, 'Jo gone from Approvals');
      await signInAs(page, 'Jo Park');
      await openWeek(page, prev, prev);
      const st = await weekStatus(page);
      assert(st.includes('Approved by Maya Chen'), 'Jo sees approved: ' + st);
      const forms = await page.locator('main form.add-time, main li.entry form').count();
      assert(forms === 0, 'no add/edit forms on approved week');
      const r = await apiAs(page, 'POST', '/entries', { form: { date: prev, project_id: 'project_admin', hours: '1:00' } });
      assert(r.status >= 400, 'direct add refused: ' + r.status);
      await signInAs(page, 'Dana Ruiz');
      const rows = await outboxRows(page);
      const hit = rows.find((x) => x.to === 'jo@fernway.example' && x.subject === `Approved: your timesheet for the week of ${short(prev)}`);
      assert(hit, 'approval email to Jo: ' + JSON.stringify(rows.slice(0, 3)));
      return `Approvals row: "${rt.slice(0, 120)}". After Approve, Jo's week banner "${st.slice(0, 60)}"; no add/edit forms; direct add -> ${r.status} "${r.msg}". Outbox to ${hit.to}: "${hit.subject}".`;
    },
  },
  {
    phase: 3,
    text: 'Signed in as Dana, Projects shows Website redesign at 80% (96 of 120 h) "plus 6.00 h in drafts", and Brand refresh at 37%.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/');
      await submitAndWait(page, page.locator('header nav').getByRole('link', { name: 'Projects', exact: true }));
      const w = await projectRow(page, 'Website redesign');
      const wt = (await w.innerText()).replace(/\s+/g, ' ');
      const wb = (await w.locator('[data-testid=burn]').innerText()).replace(/\s+/g, ' ');
      const wd = (await w.locator('[data-testid=drafts]').innerText()).trim();
      assert(wb === '80% (96 of 120 h)', 'Website burn: ' + wb);
      assert(wd === 'plus 6.00 h in drafts', 'Website drafts: ' + wd);
      const bar = await w.locator('.mark80').count();
      assert(bar === 1, '80% mark on bar');
      const b = await projectRow(page, 'Brand refresh');
      const bb = (await b.locator('[data-testid=burn]').innerText()).replace(/\s+/g, ' ');
      const bd = (await b.locator('[data-testid=drafts]').innerText()).trim();
      assert(/^37%/.test(bb), 'Brand burn: ' + bb);
      return `Signed in as Dana (admin). Website redesign: "${wb}", "${wd}", bar with 80% mark. Brand refresh: "${bb}", "${bd}".`;
    },
  },
  {
    phase: 3,
    text: "After Dana changes the Website redesign rate to $160, Lee's approved weeks still value at $150 per hour, while his draft hours show $160.",
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/admin/projects/project_website');
      const f = page.locator('main form[action="/admin/projects/project_website"]');
      await f.locator('input[name=rate]').fill('160.00');
      await submitAndWait(page, f.getByRole('button', { name: 'Save project' }));
      const err = await errorText(page);
      assert(!err || !/rate/i.test(err), 'saved: ' + err);
      await go(page, '/projects/project_website');
      const rows = (await weekRows(page)).filter((r) => r[1] === 'Lee Park');
      const appr = rows.filter((r) => r[2] === 'Approved');
      const draft = rows.filter((r) => r[2] === 'Draft');
      assert(appr.length === 2 && appr.every((r) => r[4] === '$150.00/h'), 'approved at $150: ' + JSON.stringify(appr));
      assert(appr.some((r) => r[3] === '36.00 h' && r[5] === '$5,400.00') && appr.some((r) => r[3] === '38.00 h' && r[5] === '$5,700.00'), 'approved values: ' + JSON.stringify(appr));
      assert(draft.length === 1 && draft[0][4] === '$160.00/h' && draft[0][5] === '$960.00', 'draft at $160: ' + JSON.stringify(draft));
      // Lee's own approved week page shows $150 per entry
      const mon = await currentMonday(page);
      await go(page, `/people/person_lee/week/${addDays(mon, -7)}`);
      const rates = [...new Set((await page.locator('main table[aria-label=Entries] tbody tr').filter({ hasText: 'Website redesign' }).locator('[data-testid=rate]').allInnerTexts()).map((s) => s.trim()))];
      assert(rates.length === 1 && rates[0] === '$150.00/h', 'entry rates: ' + rates);
      return `Rate saved as $160.00. Project page, Lee's weeks: ${rows.map((r) => `${r[0]} ${r[2]} ${r[3]} at ${r[4]} = ${r[5]}`).join('; ')}. Entries on Lee's approved week of ${short(addDays(mon, -7))}: ${rates.join(',')}.`;
    },
  },
  {
    phase: 3,
    text: 'Ben submits last week with the note "On leave"; signed in as Sam, rejecting it without a comment is refused, and with a comment it returns to Draft and Ben is emailed.',
    fn: async ({ page }) => {
      await signInAs(page, 'Ben Cho');
      const prev = addDays(await currentMonday(page), -7);
      await openWeek(page, prev);
      await page.locator('main form[action$="/submit"] [name=empty_note]').fill('On leave');
      const e0 = await clickSubmit(page);
      assert(!e0, 'submitted: ' + e0);
      const st0 = await weekStatus(page);
      assert(st0.includes('Submitted to Sam Okafor'), st0);
      await signInAs(page, 'Sam Okafor');
      await go(page, '/approvals');
      let row = await approvalRow(page, 'Ben Cho');
      assert((await row.count()) === 1, 'Ben in Sam approvals');
      await submitAndWait(page, row.getByRole('button', { name: 'Reject' }));
      const e1 = await errorText(page);
      assert(e1 && /comment/i.test(e1), 'refused without comment: ' + e1);
      row = await approvalRow(page, 'Ben Cho');
      assert((await row.count()) === 1, 'still waiting');
      await row.locator('input[name=comment]').fill('Please log the Monday client call.');
      await submitAndWait(page, row.getByRole('button', { name: 'Reject' }));
      assert((await (await approvalRow(page, 'Ben Cho')).count()) === 0, 'Ben gone from approvals');
      await signInAs(page, 'Ben Cho');
      await openWeek(page, prev);
      const st = await weekStatus(page);
      assert(/^Draft/.test(st), 'Ben week Draft: ' + st);
      await signInAs(page, 'Dana Ruiz');
      const rows = await outboxRows(page);
      const hit = rows.find((x) => x.to === 'ben@fernway.example' && x.subject.startsWith('Changes needed on your timesheet for the week of ' + short(prev)));
      assert(hit, 'email to Ben');
      await page.locator('main a', { hasText: hit.subject }).first().click();
      await page.waitForLoadState('load');
      const body = await text(page, 'main');
      assert(body.includes('Please log the Monday client call.'), 'email has the comment');
      return `Ben submitted with "On leave" ("${st0.slice(0, 40)}"). Sam rejected without comment: "${e1}". With comment: Ben's week "${st.slice(0, 80)}". Outbox to ${hit.to}: "${hit.subject}", body includes the comment.`;
    },
  },
  {
    phase: 3,
    text: "Dana withdraws approval of Lee's week of Oct 5 with a reason: it becomes Draft and editable, and both Lee and Maya are emailed.",
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const prev = addDays(await currentMonday(page), -7);
      await go(page, `/people/person_lee/week/${prev}`);
      const st0 = await weekStatus(page);
      assert(st0.includes('Approved by Maya Chen'), st0);
      const f = page.locator('main form.withdraw-approval');
      await submitAndWait(page, f.getByRole('button', { name: 'Withdraw approval' }));
      const e0 = await errorText(page);
      assert(e0 && /reason/i.test(e0), 'reason required: ' + e0);
      await page.locator('main form.withdraw-approval input[name=reason]').fill('Client disputed Thursday hours; please correct.');
      await submitAndWait(page, page.locator('main form.withdraw-approval').getByRole('button', { name: 'Withdraw approval' }));
      await go(page, `/people/person_lee/week/${prev}`);
      const st1 = await weekStatus(page);
      assert(/^Draft/.test(st1), 'Draft: ' + st1);
      const rows = await outboxRows(page);
      const subj = `Approval withdrawn: week of ${short(prev)}`;
      const toLee = rows.find((x) => x.to === 'lee@fernway.example' && x.subject === subj);
      const toMaya = rows.find((x) => x.to === 'maya@fernway.example' && x.subject === subj);
      assert(toLee && toMaya, 'emails to Lee and Maya: ' + JSON.stringify(rows.slice(0, 4)));
      await signInAs(page, 'Lee Park');
      await openWeek(page, prev, addDays(prev, 3));
      const editForms = await page.locator('main li.entry form[action^="/entries/"]').count();
      assert(editForms > 0, 'Lee has edit forms');
      // Lee edits Thursday's Website redesign entry from 7:00 to 6:00
      const li = page.locator('main li.entry').filter({ has: page.locator('select[name=project_id] option[selected]', { hasText: 'Website redesign' }) }).first();
      await li.locator('input[name=hours]').fill('6:00');
      await submitAndWait(page, li.getByRole('button', { name: 'Save' }));
      const e2 = await errorText(page);
      assert(!e2, 'edit ok: ' + e2);
      const row = await gridRow(page, 'Website redesign');
      assert(row[3] === '6.00 h', 'Thursday now 6.00 h: ' + JSON.stringify(row));
      return `Lee's week of ${short(prev)} was "${st0.slice(0, 40)}". Without reason: "${e0}". With reason: "${st1.slice(0, 60)}". Outbox "${subj}" to ${toLee.to} and ${toMaya.to}. Lee edited Thursday's Website redesign entry to 6:00 (grid ${row[3]}).`;
    },
  },
  {
    phase: 3,
    text: 'Submitting enough hours to take Website redesign past 120 h sends Maya the 100% warning once, and no second 80% warning.',
    fn: async ({ page }) => {
      await signInAs(page, 'Lee Park');
      const mon = await currentMonday(page);
      const prev = addDays(mon, -7);
      // Lee resubmits last week (35 h on Website redesign after his fix), then logs and submits this week
      await openWeek(page, prev);
      const e0 = await clickSubmit(page);
      assert(!e0, 'resubmit: ' + e0);
      await setClock(page, addDays(mon, 4), '16:00');
      for (const d of [1, 2, 3]) {
        await openWeek(page, mon, addDays(mon, d));
        const e = await addTime(page, { date: addDays(mon, d), project: 'Website redesign', hours: '8:00' });
        assert(!e, 'add: ' + e);
      }
      await openWeek(page, mon);
      const total = await weekTotal(page);
      const e1 = await clickSubmit(page);
      assert(!e1, 'submit: ' + e1);
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/projects');
      const burn = (await (await projectRow(page, 'Website redesign')).locator('[data-testid=burn]').innerText()).replace(/\s+/g, ' ');
      let rows = await outboxRows(page);
      const w100 = rows.filter((x) => x.to === 'maya@fernway.example' && /Website redesign has used 100% of its budget/.test(x.subject));
      const w80 = rows.filter((x) => /Website redesign has used 80%/.test(x.subject));
      assert(w100.length === 1, '100% warnings: ' + w100.length);
      assert(w80.length === 1, '80% warnings (seeded one only): ' + w80.length);
      // Another submission past 100% sends nothing new
      await signInAs(page, 'Jo Park');
      await openWeek(page, mon, addDays(mon, 1));
      const e2 = await addTime(page, { date: addDays(mon, 1), project: 'Website redesign', hours: '2:00' });
      assert(!e2, 'jo add: ' + e2);
      const e3 = await clickSubmit(page);
      assert(!e3, 'jo submit: ' + e3);
      await signInAs(page, 'Dana Ruiz');
      rows = await outboxRows(page);
      const w100b = rows.filter((x) => /Website redesign has used 100%/.test(x.subject));
      const w80b = rows.filter((x) => /Website redesign has used 80%/.test(x.subject));
      assert(w100b.length === 1 && w80b.length === 1, `after Jo: 100% ${w100b.length}, 80% ${w80b.length}`);
      await go(page, '/projects');
      const burn2 = (await (await projectRow(page, 'Website redesign')).locator('[data-testid=burn]').innerText()).replace(/\s+/g, ' ');
      return `Lee resubmitted last week and submitted this week (${total}); burn "${burn}". Outbox: 1 x "${w100[0].subject}" to Maya; 80% emails: ${w80.length} (the seeded one). Jo then submitted 2 h more (burn "${burn2}"): still 1 x 100% and 1 x 80%.`;
    },
  },
  {
    phase: 3,
    text: 'Maya submits a week of her own: it goes to Dana Ruiz, and Maya has no Approve button on it.',
    fn: async ({ page }) => {
      await signInAs(page, 'Maya Chen');
      const mon = await currentMonday(page);
      await openWeek(page, mon, addDays(mon, 1));
      const e = await addTime(page, { date: addDays(mon, 1), project: 'Admin and meetings', hours: '2:30', note: 'Team planning' });
      assert(!e, 'add: ' + e);
      const e1 = await clickSubmit(page);
      assert(!e1, 'submit: ' + e1);
      const st = await weekStatus(page);
      assert(st.includes('Submitted to Dana Ruiz'), 'banner: ' + st);
      const approveOnWeek = await page.locator('main').getByRole('button', { name: 'Approve' }).count();
      await go(page, `/people/person_maya/week/${mon}`);
      const approveOnPersonPage = await page.locator('main').getByRole('button', { name: 'Approve' }).count();
      await go(page, '/approvals');
      const mine = await (await approvalRow(page, 'Maya Chen')).count();
      assert(approveOnWeek === 0 && approveOnPersonPage === 0 && mine === 0, `Maya sees no Approve (${approveOnWeek}, ${approveOnPersonPage}, ${mine})`);
      // Direct request refused
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/approvals');
      const drow = await approvalRow(page, 'Maya Chen');
      assert((await drow.count()) === 1, 'in Dana approvals');
      const action = await drow.locator('form.approve-form').getAttribute('action');
      const version = await drow.locator('form.approve-form input[name=version]').getAttribute('value');
      await signInAs(page, 'Maya Chen');
      const r = await apiAs(page, 'POST', action, { form: { version } });
      assert(r.status >= 400, 'direct self-approve refused: ' + r.status);
      await go(page, `/people/person_maya/week/${mon}`);
      const st2 = await weekStatus(page);
      assert(st2.includes('Submitted to Dana Ruiz'), 'still submitted: ' + st2);
      return `Maya's banner "${st.slice(0, 40)}". Approve buttons for Maya: My week ${approveOnWeek}, week page ${approveOnPersonPage}, her Approvals list ${mine}. Dana's Approvals lists it. Direct POST ${action} as Maya -> ${r.status} "${r.msg}".`;
    },
  },
];
