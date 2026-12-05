import {
  go, text, assert, apiAs, signInAs, submitAndWait, errorText, setClock, addDays, short,
  today, currentMonday, openWeek, weekStatus, weekTotal, addTime, projectOptions, gridRow, outboxRows, clickSubmit,
} from './common.mjs';

const state = {};

export const checks = [
  {
    phase: 2,
    text: 'Signed in as Lee, My week for the current week shows 6.00 h on Website redesign on Monday and the status Draft.',
    fn: async ({ page }) => {
      await signInAs(page, 'Lee Park');
      await go(page, '/');
      const h1 = await text(page, 'main h1');
      const mon = await currentMonday(page);
      assert(h1.includes('My week') && h1.includes(short(mon)), 'My week for current week: ' + h1);
      const row = await gridRow(page, 'Website redesign');
      assert(row && row[0] === '6.00 h', 'Monday cell 6.00 h: ' + JSON.stringify(row));
      assert(row.slice(1, 7).every((c) => c === ''), 'other days empty: ' + JSON.stringify(row));
      const st = await weekStatus(page);
      assert(/^Draft/.test(st), 'status Draft: ' + st);
      const tot = await weekTotal(page);
      return `"${h1}"; Website redesign row ${JSON.stringify(row)}; status "${st}"; week total ${tot}.`;
    },
  },
  {
    phase: 2,
    text: 'Adding 1:45 on Website redesign works; adding 1:40 is refused; adding an entry that takes one day over 24 hours is refused.',
    fn: async ({ page }) => {
      await signInAs(page, 'Lee Park');
      const mon = await currentMonday(page);
      const tue = addDays(mon, 1);
      await openWeek(page, mon, tue);
      const e1 = await addTime(page, { date: tue, project: 'Website redesign', hours: '1:45', note: 'Homepage review' });
      assert(!e1, 'no error for 1:45: ' + e1);
      let row = await gridRow(page, 'Website redesign');
      assert(row[1] === '1.75 h', 'Tuesday shows 1.75 h: ' + JSON.stringify(row));
      const e2 = await addTime(page, { date: tue, project: 'Website redesign', hours: '1:40' });
      assert(e2 && /15/.test(e2), '1:40 refused with a 15-minute message: ' + e2);
      row = await gridRow(page, 'Website redesign');
      assert(row[1] === '1.75 h', 'Tuesday still 1.75 h after 1:40: ' + JSON.stringify(row));
      // Monday already has 6:00; 18:15 more would make 24:15
      await openWeek(page, mon, mon);
      const e3 = await addTime(page, { date: mon, project: 'Admin and meetings', hours: '18:15' });
      assert(e3 && /24|1,440|day/i.test(e3), 'over-24h day refused: ' + e3);
      row = await gridRow(page, 'Website redesign');
      const adm = await gridRow(page, 'Admin and meetings');
      assert(!adm || adm[0] === '', 'no Admin and meetings time added on Monday: ' + JSON.stringify(adm));
      const tot = await weekTotal(page);
      assert(tot === '7.75 h', 'week total 7.75 h: ' + tot);
      return `1:45 added on ${tue} (Tuesday cell 1.75 h). 1:40 refused: "${e2}". 18:15 on Monday (already 6:00) refused: "${e3}". Week total ${tot}.`;
    },
  },
  {
    phase: 2,
    text: 'Adding time to Brand refresh is not possible for Lee (he is not assigned), and a direct request to do so is refused.',
    fn: async ({ page }) => {
      await signInAs(page, 'Lee Park');
      const mon = await currentMonday(page);
      await openWeek(page, mon, mon);
      const opts = await projectOptions(page);
      assert(!opts.some((o) => o.includes('Brand refresh')), 'Brand refresh not in picker: ' + opts.join(' | '));
      assert(opts.some((o) => o.includes('Website redesign')), 'Website redesign in picker');
      const r = await apiAs(page, 'POST', '/entries', { form: { date: mon, project_id: 'project_brand', hours: '1:00', note: '' } });
      assert(r.status >= 400 && r.status < 500, 'direct request refused, status ' + r.status);
      await openWeek(page, mon);
      const row = await gridRow(page, 'Brand refresh');
      assert(!row, 'no Brand refresh row on Lee\'s week');
      return `Picker offers: ${opts.filter((o) => o && !/choose/i.test(o)).join(' | ')}. Direct POST /entries project_brand -> ${r.status} "${r.msg}"; no Brand refresh row.`;
    },
  },
  {
    phase: 2,
    text: 'Submitting the current week before Friday is refused; after moving the clock to Friday, Lee submits it, the banner says "Submitted to Maya Chen", and the outbox has "Timesheet to approve" for Maya.',
    fn: async ({ page }) => {
      await signInAs(page, 'Lee Park');
      const mon = await currentMonday(page);
      await openWeek(page, mon, mon);
      const act = await page.locator('main li.entry form[action^="/entries/"]').first().getAttribute('action');
      state.entryId = act.split('/')[2];
      const t0 = await today(page);
      const e = await clickSubmit(page);
      assert(e && /Friday/i.test(e), 'refused before Friday: ' + e);
      let st = await weekStatus(page);
      assert(/^Draft/.test(st), 'still Draft: ' + st);
      const fri = addDays(mon, 4);
      await setClock(page, fri, '09:00');
      await openWeek(page, mon);
      const e2 = await clickSubmit(page);
      assert(!e2, 'no error on Friday: ' + e2);
      st = await weekStatus(page);
      assert(st.includes('Submitted to Maya Chen'), 'banner: ' + st);
      await signInAs(page, 'Dana Ruiz');
      const rows = await outboxRows(page);
      const hit = rows.find((r) => r.subject.startsWith('Timesheet to approve: Lee Park') && r.to === 'maya@fernway.example');
      assert(hit, 'outbox row for Maya: ' + JSON.stringify(rows.slice(0, 3)));
      return `Clock ${t0}: "${e}". Clock set to ${fri} 09:00; Lee submitted; banner "${st}". Outbox: to ${hit.to}, "${hit.subject}" (${hit.status}).`;
    },
  },
  {
    phase: 2,
    text: 'While submitted, Lee cannot edit or delete an entry, including through a direct request; withdrawing returns the week to Draft and emails Maya.',
    fn: async ({ page }) => {
      await signInAs(page, 'Lee Park');
      const mon = await currentMonday(page);
      await openWeek(page, mon, mon);
      let st = await weekStatus(page);
      assert(st.includes('Submitted to Maya Chen'), 'still submitted from previous check: ' + st);
      const editForms = await page.locator('main form[action^="/entries/"]').count();
      const addForms = await page.locator('main form.add-time').count();
      assert(editForms === 0 && addForms === 0, `no edit/delete/add forms (edit ${editForms}, add ${addForms})`);
      const id = state.entryId; // read from Lee's Monday entry form before he submitted
      const r1 = await apiAs(page, 'POST', `/entries/${id}`, { form: { project_id: 'project_website', hours: '8:00', note: 'changed' } });
      const r2 = await apiAs(page, 'POST', `/entries/${id}/delete`, { form: {} });
      const r3 = await apiAs(page, 'POST', '/entries', { form: { date: mon, project_id: 'project_website', hours: '1:00' } });
      assert(r1.status >= 400 && r2.status >= 400 && r3.status >= 400, `direct edit/delete/add refused: ${r1.status} ${r2.status} ${r3.status}`);
      await openWeek(page, mon);
      const row = await gridRow(page, 'Website redesign');
      assert(row[0] === '6.00 h', 'Monday still 6.00 h: ' + JSON.stringify(row));
      await submitAndWait(page, page.locator('main form[action$="/withdraw"]').getByRole('button', { name: /Withdraw/ }));
      st = await weekStatus(page);
      assert(/^Draft/.test(st), 'Draft after withdraw: ' + st);
      await openWeek(page, mon, mon);
      const editable = await page.locator(`main form[action="/entries/${id}"]`).count();
      assert(editable === 1, 'entry editable again');
      await signInAs(page, 'Dana Ruiz');
      const rows = await outboxRows(page);
      const hit = rows.find((r) => r.subject.startsWith("Withdrawn: Lee Park's timesheet") && r.to === 'maya@fernway.example');
      assert(hit, 'withdraw email to Maya: ' + JSON.stringify(rows.slice(0, 3)));
      const msg = (s) => s.msg;
      return `Submitted week shows no edit, delete or add forms. Direct edit -> ${r1.status} "${msg(r1)}"; delete -> ${r2.status}; add -> ${r3.status}; Monday still 6.00 h. Withdraw -> "${st}", entry editable again. Outbox: to ${hit.to}, "${hit.subject}".`;
    },
  },
  {
    phase: 2,
    text: 'Signed in as Ben, submitting last week with no entries is refused until he adds the note "On leave", then it submits to Sam Okafor.',
    fn: async ({ page }) => {
      await signInAs(page, 'Ben Cho');
      const mon = await currentMonday(page);
      const prev = addDays(mon, -7);
      await go(page, '/');
      await submitAndWait(page, page.getByRole('link', { name: 'Previous week' }));
      const h1 = await text(page, 'main h1');
      assert(h1.includes(short(prev)), 'previous week: ' + h1);
      assert((await weekTotal(page)) === '0.00 h', 'no hours');
      const e = await clickSubmit(page);
      assert(e, 'refused without note');
      let st = await weekStatus(page);
      assert(/^Draft/.test(st), 'still Draft: ' + st);
      const note = page.locator('main form[action$="/submit"] [name=empty_note]');
      await note.fill('On leave');
      const e2 = await clickSubmit(page);
      assert(!e2, 'no error with note: ' + e2);
      st = await weekStatus(page);
      assert(st.includes('Submitted to Sam Okafor'), 'banner: ' + st);
      await signInAs(page, 'Dana Ruiz');
      const rows = await outboxRows(page);
      const hit = rows.find((r) => r.subject.startsWith('Timesheet to approve: Ben Cho') && r.to === 'sam@fernway.example');
      assert(hit, 'email to Sam');
      return `Week of ${short(prev)}, 0.00 h. Submit without note: "${e}". With "On leave": banner "${st}"; outbox to ${hit.to}: "${hit.subject}".`;
    },
  },
];
