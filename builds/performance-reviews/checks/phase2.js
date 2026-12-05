const { BASE, assert, click, signInAs, mainText, direct } = require('./lib');

async function outboxRows(page) {
  await signInAs(page, 'Hannah Cole');
  await page.goto(BASE + '/outbox');
  const rows = page.getByTestId('outbox-row');
  const out = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const cells = (await rows.nth(i).locator('td').allTextContents()).map((s) => s.trim());
    out.push({ kind: cells[1], to: cells[2], subject: cells[3], status: cells[4], body: cells[5] || '' });
  }
  return out;
}

const KAI_KEEP = 'Keep pairing with design early; your billing export walkthrough saved us a week.';
const KAI_DIFF = 'Share rough drafts sooner so designers can react before the details are fixed.';

module.exports = [
  // 1. Sofia: Kai's proposed peers are Ivy and Ella; approve Ivy emails her; decline Ella with reason emails Kai.
  async (page) => {
    const before = (await outboxRows(page)).length;
    await signInAs(page, 'Sofia Ruiz');
    await page.goto(BASE + '/peers');
    const kaiTable = page.locator('main table').filter({ has: page.getByRole('button', { name: 'Approve Ivy Tan' }) });
    const peers = (await kaiTable.locator('tbody tr td:first-child').allInnerTexts()).map((s) => s.trim()).sort();
    assert(JSON.stringify(peers) === JSON.stringify(['Ella Ford', 'Ivy Tan']), 'proposed peers ' + peers);
    const t0 = await mainText(page);
    assert(t0.includes("Kai Moore's peers"), "Kai Moore's peers heading");
    await click(page, 'Approve Ivy Tan');
    assert((await mainText(page)).includes('Approved Ivy Tan for Kai Moore'), 'approved notice');
    await page.getByLabel('Reason for declining Ella Ford').fill('Ella and Kai joined the same project only last week.');
    await click(page, 'Decline Ella Ford');
    const rows = await outboxRows(page);
    const fresh = rows.slice(0, rows.length - before);
    const toIvy = fresh.find((r) => r.to === 'ivy@pinecrest.example' && /Kai Moore asked for your feedback \(due Thu Oct 29\)/.test(r.subject));
    const toKai = fresh.find((r) => r.to === 'kai@pinecrest.example' && r.subject === "Ella Ford won't be asked for feedback");
    assert(toIvy, 'email to Ivy: ' + JSON.stringify(fresh));
    assert(toKai, 'email to Kai: ' + JSON.stringify(fresh));
    assert(toKai.body.includes('joined the same project only last week'), 'decline email has reason');
    return `Kai's proposed peers: ${peers.join(', ')}; outbox gained "${toIvy.subject}" to ivy@ (${toIvy.status}) and "${toKai.subject}" to kai@ with the reason (${toKai.status})`;
  },
  // 2. Kai's peer form on Ivy's review asks the two questions; after submit he sees only his own answers.
  async (page) => {
    await signInAs(page, 'Kai Moore');
    await page.goto(BASE + '/');
    await Promise.all([page.waitForLoadState('load'), page.getByRole('link', { name: 'Peer feedback for Ivy Tan' }).click()]);
    let t = await mainText(page);
    assert(t.includes('What should Ivy keep doing?') && t.includes('What could Ivy do differently?'), 'questions');
    const labels = await page.locator('main form textarea[name^="q_"]').count();
    assert(labels === 2, 'exactly two peer questions, got ' + labels);
    await page.locator('textarea[name="q_peer_keep"]').fill(KAI_KEEP);
    await page.locator('textarea[name="q_peer_differently"]').fill(KAI_DIFF);
    await click(page, 'Submit peer feedback');
    t = await mainText(page);
    assert(t.includes('Your peer feedback is submitted.'), 'submitted');
    assert(t.includes(KAI_KEEP) && t.includes(KAI_DIFF), 'own answers shown');
    assert(!t.includes('I shipped the new billing export'), "no Ivy self review");
    const r = await direct(page, 'GET', '/reviews/r_h2_ivy');
    assert(r.status === 403 && !r.text.includes('I shipped the new billing export'), 'full review still refused ' + r.status);
    return `Form asks "What should Ivy keep doing?" and "What could Ivy do differently?" (2 fields); after "Submit peer feedback" Kai sees only his own two answers; Ivy's self review and other sections are not shown (full review GET -> ${r.status})`;
  },
  // 3. Marcus sees Kai's peer answers with Kai's name.
  async (page) => {
    await signInAs(page, 'Marcus Webb');
    await page.goto(BASE + '/reviews/r_h2_ivy');
    const block = page.getByTestId('peer-feedback-p_kai');
    const bt = await block.innerText();
    assert(bt.includes('Kai Moore'), 'Kai name');
    assert(bt.includes(KAI_KEEP) && bt.includes(KAI_DIFF), 'Kai answers');
    return `Ivy's review, Peer feedback section: block headed "Kai Moore" with both of his answers`;
  },
  // 4. Past Oct 29, Leo's peer form for Ivy is closed and a direct submission is refused.
  async (page) => {
    await signInAs(page, 'Hannah Cole');
    const now = await (require('./lib').setClock)(page, '2026-10-30T09:00');
    await signInAs(page, 'Leo Grant');
    await page.goto(BASE + '/reviews/r_h2_ivy/peer');
    const t = await mainText(page);
    assert(/This form is closed\./.test(t), 'closed message');
    assert((await page.locator('main textarea[name="q_peer_keep"]').count()) === 0, 'no form fields');
    const d = await direct(page, 'POST', '/reviews/r_h2_ivy/peer', { q_peer_keep: 'Leo trying to submit after the due date passed.', q_peer_differently: 'Leo trying to submit after the due date passed.', action: 'submit' });
    assert(d.status === 403, 'direct refused ' + d.status);
    return `Clock ${now}: Leo's form shows "Peer feedback closed at the end of Thu Oct 29. This form is closed." with no fields; direct POST -> ${d.status}`;
  },
];
