// Capture screenshots of the final build. Usage: node screens.js OUTDIR
const fs = require('fs');
const { BASE, launch, resetSeed, signInAs, setClock, click } = require('./lib');
(async () => {
  const out = process.argv[2];
  fs.mkdirSync(out, { recursive: true });
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  await resetSeed(page);
  const notes = {};
  const shot = async (name, sel) => {
    if (sel) await page.locator(sel).first().evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 16));
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${out}/test-${name}.png` });
    notes[name] = (await page.locator('main').innerText()).slice(0, 3000);
  };
  // Phone: Kai's peer feedback page for Ivy (before he answers)
  await signInAs(page, 'Kai Moore');
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const pp = await phone.newPage();
  await pp.context().addCookies(await ctx.cookies());
  await pp.goto(BASE + '/reviews/r_h2_ivy/peer');
  await pp.locator('main textarea[name="q_peer_keep"]').fill('Keep pairing with design early; your billing export walkthrough saved us a week.');
  await pp.locator('main h1').evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 8));
  await pp.waitForTimeout(250);
  await pp.screenshot({ path: `${out}/test-phone-peer-feedback.png` });
  notes['phone-peer-feedback'] = await pp.locator('main').innerText();
  // Kai submits peer feedback
  await page.goto(BASE + '/reviews/r_h2_ivy/peer');
  await page.locator('textarea[name="q_peer_keep"]').fill('Keep pairing with design early; your billing export walkthrough saved us a week.');
  await page.locator('textarea[name="q_peer_differently"]').fill('Share rough drafts sooner so designers can react before the details are fixed.');
  await click(page, 'Submit peer feedback');
  // Marcus on Ivy's review: self review and Kai's named peer feedback
  await signInAs(page, 'Marcus Webb');
  await page.goto(BASE + '/reviews/r_h2_ivy');
  await shot('manager-view', 'main h2:text-is("Peers")');
  await page.goto(BASE + '/reviews/r_h2_leo');
  notes['leo-as-marcus'] = (await page.locator('main').innerText()).slice(0, 1500);
  // Hannah's dashboard on Oct 15
  await signInAs(page, 'Hannah Cole');
  await page.goto(BASE + '/cycles/c_h2_2026');
  await shot('dashboard', 'main h1');
  // Oct 19 reminder job, outbox
  await setClock(page, '2026-10-19T09:00');
  await page.goto(BASE + '/outbox');
  await click(page, 'Run reminder job now');
  await page.goto(BASE + '/outbox');
  await shot('outbox', 'main h1');
  // Leo submits his self review after the reminder
  await signInAs(page, 'Leo Grant');
  await page.goto(BASE + '/reviews/r_h2_leo');
  await page.locator('textarea[name="q_do_better"]').fill('I want to ask for code review earlier and split large changes into smaller pull requests.');
  await page.locator('select[name="q_collaboration"]').selectOption('3');
  await page.locator('select[name="q_ownership"]').selectOption('4');
  await click(page, 'Submit self review');
  // Oct 23: Marcus submits Leo's manager review (4); Hannah calibrates to 3
  await setClock(page, '2026-10-23T09:00');
  await signInAs(page, 'Marcus Webb');
  await page.goto(BASE + '/reviews/r_h2_leo');
  await page.locator('textarea[name="q_went_well"]').fill('Leo stabilised the search indexing deploys and now owns the service end to end.');
  await page.locator('textarea[name="q_do_better"]').fill('Raise risks earlier in planning, and write down decisions so the team can follow them.');
  for (const [n, v] of [['q_quality', '4'], ['q_collaboration', '3'], ['q_ownership', '4'], ['q_overall', '4']]) await page.locator(`select[name="${n}"]`).selectOption(v);
  await click(page, 'Submit manager review');
  await signInAs(page, 'Hannah Cole');
  await page.goto(BASE + '/cycles/c_h2_2026');
  await page.getByLabel('Calibrated rating for Leo Grant').selectOption('3');
  await page.getByLabel('Reason for calibrating Leo Grant').fill('Across engineering, the same evidence was rated Meets expectations for other engineers.');
  await click(page, 'Calibrate Leo Grant');
  await page.goto(BASE + '/cycles/c_h2_2026');
  await shot('calibration', '#calibration :is(h3,h4):text-is("Engineering")');
  // Nov 12: release Leo; Leo's view
  await setClock(page, '2026-11-12T09:00');
  await page.goto(BASE + '/cycles/c_h2_2026');
  await click(page, "Release Leo Grant's review");
  await signInAs(page, 'Leo Grant');
  await page.goto(BASE + '/reviews/r_h2_leo');
  await shot('released', '[data-testid="manager-section"], main h2:has-text("Manager review")');
  notes['released-full'] = await page.locator('main').innerText();
  fs.writeFileSync(`${out}/notes.json`, JSON.stringify(notes, null, 2));
  await browser.close();
})();
