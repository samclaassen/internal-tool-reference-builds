const { BASE, assert, signInAs, moveClock, text } = require('./lib');

const one = (s) => s.replace(/\s+/g, ' ').trim();

async function outboxRows(page) {
  await page.goto(BASE + '/admin/outbox');
  const rows = [];
  for (const r of await page.locator('[data-testid^="outbox-row-"]').all()) {
    rows.push({ to: one(await r.getByTestId('outbox-to').innerText()), subject: one(await r.getByTestId('outbox-subject').innerText()) });
  }
  return rows;
}

async function runJob(page) {
  await page.getByTestId('dev-run-job').click();
  await page.waitForLoadState('load');
  return one(await text(page, 'flash'));
}

const warrantyTag = (s) => { const m = s.match(/^Warranty ending [^:]+: (NW-\d{4}) /); return m && m[1]; };

module.exports = [
  {
    phase: 3,
    run: async (page) => {
      await signInAs(page, 'ben');
      const flash1 = await runJob(page);
      const box1 = await outboxRows(page);
      const w1 = box1.filter((m) => warrantyTag(m.subject));
      await runJob(page);
      const box2 = await outboxRows(page);
      const w2 = box2.filter((m) => warrantyTag(m.subject));
      const tags = [...new Set(w1.map((m) => warrantyTag(m.subject)))];
      const to = w1.map((m) => m.to).sort();
      assert(tags.length === 1 && tags[0] === 'NW-0001', `tags ${tags}`);
      assert(to.length === 2 && to[0].includes('ben@') && to[1].includes('dana@'), `to ${to}`);
      assert(!w1.some((m) => m.subject.includes('NW-0005')), 'no NW-0005');
      assert(box2.length === box1.length && w2.length === w1.length, `second run added ${box2.length - box1.length}`);
      return `First run ("${flash1}") wrote "${w1[0].subject}" to ${to.join(' and ')} and nothing for NW-0005; second run left the outbox at ${box2.length} rows (no new emails).`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await signInAs(page, 'ben');
      const before = await outboxRows(page);
      await moveClock(page, 123);
      const today = one(await text(page, 'dev-clock-today'));
      await page.goto(BASE + '/items/NW-0002');
      const w = one(await text(page, 'item-warranty'));
      const flash = await runJob(page);
      const after = await outboxRows(page);
      const fresh = after.slice(0, after.length - before.length).concat([]).filter((m) => warrantyTag(m.subject));
      const all = after.filter((m) => warrantyTag(m.subject)).map((m) => warrantyTag(m.subject));
      const newTags = [...new Set(all.filter((t) => t !== 'NW-0001'))].sort();
      assert(newTags.join(',') === 'NW-0002,NW-0003,NW-0008', `new tags ${newTags}`);
      assert(after.length - before.length === 6, `new emails ${after.length - before.length}`);
      return `Clock moved 123 days to ${today}; NW-0002 shows "${w}". Running the job ("${flash}") added ${after.length - before.length} outbox rows: warranty reminders for ${newTags.join(', ')} to both IT admins.`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await signInAs(page, 'ben');
      const before = await outboxRows(page);
      await page.goto(BASE + '/checks');
      await page.getByTestId('start-check').click();
      await page.waitForLoadState('load');
      const after = await outboxRows(page);
      const mails = after.filter((m) => m.subject === 'Please confirm the equipment you have');
      const to = mails.map((m) => m.to.replace(/.*?([a-z]+@fernway\.example).*/, '$1')).sort();
      await page.goto(BASE + '/checks');
      await page.getByTestId('start-check').click();
      await page.waitForLoadState('load');
      const err = one(await text(page, 'form-errors'));
      const direct = await page.request.post(BASE + '/checks', { headers: { Origin: BASE }, maxRedirects: 0 });
      const after2 = await outboxRows(page);
      assert(to.join(',') === 'jo@fernway.example,lee@fernway.example,sam@fernway.example', `to ${to}`);
      assert(after.length - before.length === 3, `new ${after.length - before.length}`);
      assert(/already open/i.test(err), `err ${err}`);
      assert(after2.length === after.length, 'second start sent nothing');
      return `Start check emailed "Please confirm the equipment you have" once each to ${to.join(', ')}; a second start was refused with "${err}" (direct POST ${direct.status()}), no new emails.`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await signInAs(page, 'jo');
      await page.goto(BASE + '/my');
      await page.getByTestId('check-have-it-NW-0002').click();
      await page.waitForLoadState('load');
      await page.getByTestId('check-note-NW-0003').fill('Left at the old office');
      await page.getByTestId('check-dont-have-it-NW-0003').click();
      await page.waitForLoadState('load');
      const a2 = one(await text(page, 'my-check-answer-NW-0002'));
      const a3 = one(await text(page, 'my-check-answer-NW-0003'));
      await signInAs(page, 'ben');
      const box = await outboxRows(page);
      const d = box.filter((m) => m.subject === 'Disputed: NW-0003 Dell 27 monitor (Jo Park)').map((m) => m.to).sort();
      assert(d.length === 2 && d[0].includes('ben@') && d[1].includes('dana@'), `disputed ${JSON.stringify(box.slice(0, 5))}`);
      return `Jo's My equipment shows NW-0002 "${a2}" and NW-0003 "${a3}"; outbox has "Disputed: NW-0003 Dell 27 monitor (Jo Park)" to ${d.join(' and ')}.`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await signInAs(page, 'ben');
      const before = await outboxRows(page);
      await moveClock(page, 7);
      const flash = await runJob(page);
      const after = await outboxRows(page);
      const rem = after.slice(0, after.length - before.length).filter((m) => m.subject === 'Reminder: please confirm your equipment');
      const allRem = after.filter((m) => m.subject === 'Reminder: please confirm your equipment').map((m) => m.to.replace(/.*?([a-z]+@fernway\.example).*/, '$1')).sort();
      await page.goto(BASE + '/checks');
      await page.getByTestId('close-check').click();
      await page.waitForLoadState('load');
      const c = one(await text(page, 'check-summary-confirmed'));
      const d = one(await text(page, 'check-summary-disputed'));
      const u = one(await text(page, 'check-summary-unanswered'));
      assert(allRem.join(',') === 'lee@fernway.example,sam@fernway.example', `reminders ${allRem}`);
      assert(/\b1\b/.test(c) && /\b1\b/.test(d) && /\b2\b/.test(u), `summary ${c} / ${d} / ${u}`);
      return `Clock +7 days, job ("${flash}") sent "Reminder: please confirm your equipment" to ${allRem.join(' and ')} only. Closed check summary: confirmed ${c}, disputed ${d}, unanswered ${u}.`;
    },
  },
];
