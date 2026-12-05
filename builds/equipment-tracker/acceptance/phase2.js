const { execFileSync } = require('child_process');
const fs = require('fs');
const { BASE, assert, signInAs, text } = require('./lib');

const one = (s) => s.replace(/\s+/g, ' ').trim();

async function outboxRows(page) {
  await page.goto(BASE + '/admin/outbox');
  const rows = [];
  for (const r of await page.locator('[data-testid^="outbox-row-"]').all()) {
    rows.push({ to: one(await r.getByTestId('outbox-to').innerText()), subject: one(await r.getByTestId('outbox-subject').innerText()) });
  }
  return rows;
}

async function historyRows(page, tag) {
  await page.goto(BASE + '/items/' + tag);
  const rows = [];
  for (const r of await page.locator('[data-testid="assignment-history"] [data-testid^="assignment-row-"]').all()) {
    rows.push({ person: one(await r.getByTestId('assignment-person').innerText()), from: one(await r.getByTestId('assignment-from').innerText()), to: one(await r.getByTestId('assignment-to').innerText()), out: one(await r.getByTestId('assignment-condition-out').innerText()), in: one(await r.getByTestId('assignment-condition-in').innerText()) });
  }
  return rows;
}

async function todayLabel(page) {
  // The dev bar shows the app's today, e.g. "Tue Nov 10, 2026"; history shows "Nov 10, 2026, ...".
  const t = await page.getByTestId('dev-clock-today').innerText();
  return t.replace(/^\w{3}\s+/, '').trim();
}

module.exports = [
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/items/NW-0004');
      await page.getByTestId('check-out-person').selectOption({ label: 'Priya Nair' });
      await page.getByTestId('check-out-condition').fill('New');
      await page.getByTestId('check-out-submit').click();
      await page.waitForLoadState('load');
      const status = await text(page, 'item-status');
      const today = await todayLabel(page);
      const hist = await historyRows(page, 'NW-0004');
      const box = await outboxRows(page);
      const mail = box.filter((m) => m.subject === 'You now have NW-0004 MacBook Pro 14');
      assert(/Assigned/i.test(status), `status: ${status}`);
      assert(hist.length === 1 && hist[0].person === 'Priya Nair' && hist[0].from.startsWith(today) && /now/i.test(hist[0].to) && hist[0].out === 'New', `history: ${JSON.stringify(hist)}`);
      assert(mail.length === 1 && mail[0].to.includes('priya@fernway.example'), `outbox: ${JSON.stringify(box)}`);
      return `NW-0004 status "${status}"; history row: ${hist[0].person}, from ${hist[0].from} to ${hist[0].to}, condition out "${hist[0].out}"; outbox row to ${mail[0].to}: "${mail[0].subject}".`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/items/NW-0002');
      await page.getByTestId('check-out-person').selectOption({ label: 'Priya Nair' });
      await page.getByTestId('check-out-submit').click();
      await page.waitForLoadState('load');
      const err = one(await text(page, 'form-errors'));
      const direct = await page.request.post(BASE + '/items/NW-0002/check-out', { form: { person_id: 'person-priya', version: '1' }, headers: { Origin: BASE }, maxRedirects: 0 });
      await page.goto(BASE + '/items/NW-0002');
      const holder = one(await text(page, 'item-holder'));
      assert(err.includes('NW-0002 is assigned to Jo Park. Check it in first.'), `message: ${err}`);
      assert(holder.includes('Jo Park'), `holder ${holder}`);
      assert(direct.status() >= 400 || direct.status() === 303, `direct ${direct.status()}`);
      return `Check out NW-0002 to Priya refused with "${err}"; a direct POST was answered ${direct.status()}; NW-0002 holder still "${holder}".`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/items/NW-0003');
      await page.getByTestId('check-in-condition').fill('Good');
      await page.getByTestId('check-in-submit').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/items/NW-0003');
      await page.getByTestId('check-out-person').selectOption({ label: 'Maya Chen' });
      await page.getByTestId('check-out-condition').fill('Good');
      await page.getByTestId('check-out-submit').click();
      await page.waitForLoadState('load');
      const hist = await historyRows(page, 'NW-0003');
      await page.goto(BASE + '/people');
      const jo = page.getByTestId('person-row-person-jo');
      const joValue = one(await jo.getByTestId('person-value').innerText());
      const maya = one(await page.getByTestId('person-row-person-maya').getByTestId('person-value').innerText());
      assert(hist.length === 2, `history rows ${hist.length}`);
      assert(hist.some((h) => h.person === 'Jo Park' && !/now/i.test(h.to)) && hist.some((h) => h.person === 'Maya Chen' && /now/i.test(h.to)), JSON.stringify(hist));
      assert(joValue === '$1,299', `Jo value ${joValue}`);
      return `NW-0003 history has ${hist.length} rows: ${hist.map((h) => `${h.person} ${h.from} to ${h.to}`).join('; ')}. People: Jo Park holds ${joValue}, Maya Chen ${maya}.`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/people');
      await page.getByTestId('person-deactivate-person-lee').click();
      await page.waitForLoadState('load');
      const err = one(await text(page, 'form-errors'));
      await page.goto(BASE + '/people');
      const status = one(await page.getByTestId('person-row-person-lee').getByTestId('person-status').innerText());
      assert(err.includes('Collect 1 item from Lee Park first') && err.includes('NW-0001'), `message: ${err}`);
      assert(/Active/.test(status) && !/Inactive/.test(status), `status ${status}`);
      return `Deactivate Lee Park refused with "${err}"; People still shows Lee as "${status}".`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'jo');
      await page.goto(BASE + '/my');
      const tags = [];
      for (const r of await page.locator('[data-testid^="my-item-row-"]').all()) tags.push(one(await r.getByTestId('my-item-tag').innerText()));
      await page.goto(BASE + '/items/NW-0001');
      const main = one(await page.locator('main').innerText());
      const msg = one(await text(page, 'found-item-message'));
      // Checks within a phase run in order: NW-0003 moved to Maya in the transfer check, so Jo holds only NW-0002.
      assert(tags.sort().join(',') === 'NW-0002', `Jo's items ${tags}`);
      assert(msg === 'This item belongs to Fernway. If you found it, contact it@fernway.example.', `msg ${msg}`);
      assert(!/MacBook|C02XK1|Lee Park|2,399/.test(main), `details leaked: ${main}`);
      return `Jo's My equipment lists ${tags.join(' and ')} only; /items/NW-0001 as Jo shows only "${main}".`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'lee');
      await page.goto(BASE + '/my');
      await page.getByTestId('report-problem-note-NW-0001').fill('Battery drains in two hours');
      await page.getByTestId('report-problem-submit-NW-0001').click();
      await page.waitForLoadState('load');
      const flash = one(await text(page, 'flash'));
      await signInAs(page, 'ben');
      const box = await outboxRows(page);
      const mails = box.filter((m) => m.subject === 'Problem reported with NW-0001 by Lee Park');
      const to = mails.map((m) => m.to).sort();
      assert(to.length === 2 && to[0].includes('ben@fernway.example') && to[1].includes('dana@fernway.example'), `outbox ${JSON.stringify(box)}`);
      return `Lee's report saved ("${flash}"); outbox has "Problem reported with NW-0001 by Lee Park" to ${to.join(' and ')}.`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/items');
      const before = one(await text(page, 'total-company-value'));
      await page.goto(BASE + '/items/NW-0001');
      await page.getByTestId('retire-reason').fill('Screen cracked');
      await page.getByTestId('retire-submit').click();
      await page.waitForLoadState('load');
      const err = one(await text(page, 'form-errors'));
      await page.goto(BASE + '/items/NW-0001');
      const st1 = one(await text(page, 'item-status'));
      await page.goto(BASE + '/items/NW-0005');
      await page.getByTestId('mark-lost-note').fill('Left in a taxi');
      await page.getByTestId('mark-lost-submit').click();
      await page.waitForLoadState('load');
      const hist = await historyRows(page, 'NW-0005');
      const st5 = one(await text(page, 'item-status'));
      await page.goto(BASE + '/items');
      const after = one(await text(page, 'total-company-value'));
      const sam = hist.find((h) => h.person === 'Sam Okafor');
      assert(/retire/i.test(err) && /NW-0001/.test(err), `retire msg ${err}`);
      assert(/Assigned/i.test(st1), `NW-0001 status ${st1}`);
      assert(sam && sam.in === 'Lost' && !/now/i.test(sam.to), `Sam row ${JSON.stringify(hist)}`);
      assert(/Lost/i.test(st5), `NW-0005 ${st5}`);
      assert(before === '$9,053' && after === '$8,154', `values ${before} -> ${after}`);
      return `Retire NW-0001 refused: "${err}" (still ${st1}). NW-0005 marked lost: status ${st5}, Sam Okafor's assignment closed ${sam.to} with condition in "${sam.in}"; company value ${before} -> ${after} (-$899).`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/items/NW-0004/label');
      const label = page.getByTestId('label-NW-0004');
      const company = one(await label.getByTestId('label-company').innerText());
      const tag = one(await label.getByTestId('label-tag').innerText());
      const model = one(await label.getByTestId('label-make-model').innerText());
      const png = '/tmp/et-qr-NW-0004.png';
      const svg = label.getByTestId('label-qr');
      await svg.evaluate((el) => { el.setAttribute('width', '400'); el.setAttribute('height', '400'); });
      await svg.screenshot({ path: png });
      const decoded = execFileSync('python3', ['-I', '-c', 'import cv2,sys; img=cv2.imread(sys.argv[1]); img=cv2.copyMakeBorder(img,40,40,40,40,cv2.BORDER_CONSTANT,value=(255,255,255)); print(cv2.QRCodeDetector().detectAndDecode(img)[0])', png]).toString().trim();
      await page.goto(decoded);
      const openedTag = one(await text(page, 'item-tag'));
      assert(company === 'Fernway' && tag === 'NW-0004' && /MacBook Pro 14/.test(model), `${company} ${tag} ${model}`);
      assert(decoded === BASE + '/items/NW-0004', `decoded ${decoded}`);
      assert(openedTag === 'NW-0004', `opened ${openedTag}`);
      fs.unlinkSync(png);
      return `Label shows "${company}", "${tag}", "${model}"; the QR image decoded with OpenCV to ${decoded}, which opens the item page for ${openedTag}.`;
    },
  },
];
