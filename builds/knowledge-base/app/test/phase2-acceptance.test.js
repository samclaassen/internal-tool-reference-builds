// Phase 2 acceptance checks (section 16), in order on the same data from one fresh load of the seed,
// run over HTTP like a person clicking through the app with the development toolbar.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, textOf } from './helpers.js';

let app;
before(async () => {
  app = await startApp();
  const r = await app.client().post('/dev/reset', { back: '/' });
  assert.equal(r.status, 303);
});
after(async () => { await app.stop(); });

async function as(email) {
  const c = app.client();
  await c.signInAs(email);
  return c;
}
const page = async (c, path) => {
  const r = await c.get(path);
  return { status: r.status, text: textOf(r.text), html: r.text };
};
const JSON_HEADERS = { headers: { accept: 'application/json' } };
const jpost = async (c, path, form = {}) => {
  const r = await c.post(path, form, JSON_HEADERS);
  return { status: r.status, body: JSON.parse(r.text) };
};

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** The values the card editor was opened with, as the browser would submit them. */
async function editorForm(c, n) {
  const r = await c.get(`/cards/${n}/edit`);
  assert.equal(r.status, 200, r.text);
  const h = r.text;
  const input = (name) => decode((new RegExp(`name="${name}" value="([^"]*)"`).exec(h) || [])[1] ?? '');
  const area = (name) => decode((new RegExp(`name="${name}"[^>]*>([\\s\\S]*?)</textarea>`).exec(h) || [])[1] ?? '');
  const interval = /name="review_interval_days">[\s\S]*?<option value="([^"]*)" selected>/.exec(h);
  const form = {
    version: input('version'), title: input('title'), body: area('body'), questions: area('questions'), tags: input('tags'),
    review_interval_days: interval ? interval[1] : '',
  };
  if (/name="notify_followers" value="1" checked/.test(h)) form.notify_followers = '1';
  if (/name="verify_now" value="1" checked/.test(h)) form.verify_now = '1';
  return { form, html: h, text: textOf(h) };
}

test('1. Collections and visibility: Jo sees two collections, Lee also sees Sales playbook', async () => {
  const jo = await as('jo@pinecrest.example');
  const cols = await page(jo, '/collections');
  assert.match(cols.text, /IT & Accounts · 5 cards · 2 verified \(40%\)/);
  assert.match(cols.text, /People & Policies · 3 cards · 2 verified \(67%\)/);
  assert.doesNotMatch(cols.text, /Sales playbook|Finance/);
  const kb107 = await page(jo, '/cards/107');
  assert.equal(kb107.status, 404);
  assert.match(kb107.text, /Not found/);
  assert.equal((await page(jo, '/cards/KB-107')).status, 404);

  const lee = await as('lee@pinecrest.example');
  const leeCols = await page(lee, '/collections');
  assert.match(leeCols.text, /Sales playbook · 1 card · 1 verified \(100%\)/);
  assert.doesNotMatch(leeCols.text, /Finance/);
  assert.equal((await page(lee, '/cards/107')).status, 200);
});

test('2. KB-101: trust, update line, History and Compare', async () => {
  const jo = await as('jo@pinecrest.example');
  const p = await page(jo, '/cards/101');
  assert.equal(p.status, 200);
  assert.match(p.text, /Verified Verified by Ben Cho on Tue 13 Oct · next review by Mon 11 Jan 2027/);
  assert.match(p.text, /Updated Tue 13 Oct by Ben Cho: Moved from Cisco AnyConnect to Tailscale/);
  const history = /<table class="list" id="history">([\s\S]*?)<\/table>/.exec(p.html)[1];
  const rows = [...history.matchAll(/<tr data-version="(\d+)">/g)].map((m) => m[1]);
  assert.deepEqual(rows, ['2', '1']);
  assert.match(textOf(history), /Version 2 Tue 13 Oct Ben Cho Moved from Cisco AnyConnect to Tailscale Compare Version 1 Mon 6 Jul Ben Cho/);

  const cmp = await page(jo, '/cards/101/compare/2');
  assert.equal(cmp.status, 200);
  assert.match(cmp.text, /- Install Cisco AnyConnect from the Self Service app\./);
  assert.match(cmp.text, /\+ Install Tailscale from tailscale\.com\/download\./);
  assert.match(cmp.html, /<div class="del"><span class="op">-<\/span> Install Cisco AnyConnect from the Self Service app\.<\/div>/);
  assert.match(cmp.html, /<div class="add"><span class="op">\+<\/span> Install Tailscale from tailscale\.com\/download\.<\/div>/);
});

test('3. Trust texts of KB-103, KB-104, KB-105, KB-109 and KB-112', async () => {
  const jo = await as('jo@pinecrest.example');
  const expected = {
    103: 'Unverified Review was due Sun 4 Oct.',
    104: 'Unverified Edited by Sam Okafor on Tue 13 Oct. Waiting for Ben Cho to verify.',
    105: 'Unverified Flagged by Jo Park on Mon 12 Oct: The meal limit changed to $60 in October.',
    109: "Verified Verified by Dana Ruiz on Mon 2 Mar · doesn't expire",
    112: 'Unverified Needs a new owner: Kai Brooks is inactive.',
  };
  for (const [n, text] of Object.entries(expected)) {
    const p = await page(jo, `/cards/${n}`);
    assert.ok(p.text.includes(text), `KB-${n}: ${p.text.slice(0, 400)}`);
  }
});

test('4. Only the owner verifies: Sam is refused, Ben verifies KB-104', async () => {
  const sam = await as('sam@pinecrest.example');
  const p = await page(sam, '/cards/104');
  assert.doesNotMatch(p.html, /action="\/cards\/104\/verify"/);
  const r = await jpost(sam, '/cards/104/verify');
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "Only the card's owner, Ben Cho, can verify it.");
  // Also through a normal form post.
  const form = await sam.post('/cards/104/verify', {});
  assert.match(textOf(form.text), /Only the card's owner, Ben Cho, can verify it\./);

  const ben = await as('ben@pinecrest.example');
  const v = await ben.follow(await ben.post('/cards/104/verify', {}));
  assert.match(textOf(v.text), /Verified by Ben Cho on Wed 14 Oct · next review by Tue 12 Jan 2027/);
  assert.match((await page(ben, '/collections')).text, /IT & Accounts · 5 cards · 3 verified \(60%\)/);
});

test('5. Tom flags KB-106; a second flag and the owner\'s flag are refused', async () => {
  const tom = await as('tom@pinecrest.example');
  const r = await tom.follow(await tom.post('/cards/106/flag', { reason: 'Is this still 20 days after the new policy?' }));
  assert.match(textOf(r.text), /Flagged by Tom Bennett on Wed 14 Oct: Is this still 20 days after the new policy\?/);
  const again = await jpost(tom, '/cards/106/flag', { reason: 'Is this still 20 days after the new policy?' });
  assert.equal(again.body.error, 'You already flagged this card.');

  const ana = await as('ana@pinecrest.example');
  const own = await jpost(ana, '/cards/106/flag', { reason: 'Testing my own card' });
  assert.equal(own.body.error, 'You own this card. Edit or verify it instead.');
});

test('6. Ana edits KB-105: a change note is needed; with "Verify now" it is verified and Jo\'s flag resolved', async () => {
  const ana = await as('ana@pinecrest.example');
  const { form, html } = await editorForm(ana, 105);
  assert.match(html, /name="verify_now" value="1" checked/);
  assert.match(html, /name="notify_followers" value="1" checked/);
  form.body = form.body.replace('$50', '$60');

  const noNote = await ana.post('/cards/105/edit', { ...form, change_note: '', action: 'publish' });
  assert.equal(noNote.status, 400);
  assert.match(textOf(noNote.text), /Say what changed in 3 to 200 characters\./);
  assert.match(noNote.text, /Meals are reimbursed up to \$60 per person\./); // the typed changes are kept in the form

  const ok = await ana.follow(await ana.post('/cards/105/edit', { ...form, change_note: 'Meal limit is now $60', action: 'publish' }));
  const t = textOf(ok.text);
  assert.match(t, /Verified by Ana Lima on Wed 14 Oct · next review by Tue 12 Jan 2027/);
  assert.match(t, /Updated Wed 14 Oct by Ana Lima: Meal limit is now \$60/);
  assert.match(t, /Meals are reimbursed up to \$60 per person\./);
  assert.doesNotMatch(t, /Open flags/);
  const card = app.db.prepare('SELECT * FROM card WHERE number = 105').get();
  assert.equal(card.version, 2);
  const flag = app.db.prepare("SELECT f.* FROM flag f JOIN person p ON p.id = f.person_id WHERE f.card_id = ? AND p.name = 'Jo Park'").get(card.id);
  assert.equal(flag.status, 'resolved');
  assert.equal(flag.resolution, 'verified');
  assert.match(t, /Published version 2 and verified it and resolved 1 flag/);
});

test('7. Sam edits KB-102 without "Verify now"; it waits for Ben and Activity lists the update', async () => {
  const sam = await as('sam@pinecrest.example');
  const { form, text } = await editorForm(sam, 102);
  assert.doesNotMatch(text, /Verify now/);
  assert.equal(form.verify_now, undefined);
  form.body += '\nOn the sign-in screen, click your name, then Forgot password.';
  const r = await sam.follow(await sam.post('/cards/102/edit', { ...form, verify_now: '1', change_note: 'Added the sign-in screen steps', action: 'publish' }));
  const t = textOf(r.text);
  assert.match(t, /Edited by Sam Okafor on Wed 14 Oct\. Waiting for Ben Cho to verify\./);
  const activity = textOf(/<ul class="activity" id="activity">([\s\S]*?)<\/ul>/.exec(r.text)[1]);
  assert.match(activity, /^Wed 14 Oct 09:00 · Sam Okafor · Published version 2/);
});

test('8. Draft KB-110: hidden from Jo; Ana publishes it as its owner with "Verify now"', async () => {
  const jo = await as('jo@pinecrest.example');
  assert.equal((await page(jo, '/cards/110')).status, 404);
  assert.equal((await jpost(jo, '/cards/110/edit', { action: 'publish', version: '0' })).status, 404);

  const ana = await as('ana@pinecrest.example');
  const { form } = await editorForm(ana, 110);
  assert.equal(form.verify_now, '1');
  const r = await ana.follow(await ana.post('/cards/110/edit', { ...form, owner_id: app.db.prepare("SELECT id FROM person WHERE name = 'Ana Lima'").get().id, action: 'publish' }));
  const t = textOf(r.text);
  assert.match(t, /Verified Verified by Ana Lima on Wed 14 Oct · next review by Tue 12 Jan 2027/);
  assert.match(t, /Published Wed 14 Oct by Ana Lima/);
  assert.match((await page(ana, '/collections')).text, /People & Policies · 4 cards · 3 verified \(75%\)/);
});

test('9. Owners, archive and restore', async () => {
  const dana = await as('dana@pinecrest.example');
  const pid = (name) => app.db.prepare('SELECT id FROM person WHERE name = ?').get(name).id;
  const refused = await jpost(dana, '/cards/112/owner', { owner_id: pid('Jo Park') });
  assert.equal(refused.body.error, "Jo Park isn't an editor of IT & Accounts.");
  const changed = await dana.follow(await dana.post('/cards/112/owner', { owner_id: pid('Ben Cho') }));
  assert.match(textOf(changed.text), /Unverified Not verified yet\. Waiting for Ben Cho\./);

  const ben = await as('ben@pinecrest.example');
  const it = app.db.prepare("SELECT id FROM collection WHERE name = 'IT & Accounts'").get().id;
  assert.match((await page(ben, `/collections/${it}`)).text, /KB-103 What is the office Wi-Fi password\?/);
  const archived = await ben.follow(await ben.post('/cards/103/archive', {}));
  assert.match(textOf(archived.text), /Archived on Wed 14 Oct by Ben Cho\./);
  assert.doesNotMatch(archived.text, /id="flag-form"|\/cards\/103\/follow/);
  assert.doesNotMatch((await page(ben, `/collections/${it}`)).text, /KB-103/);
  assert.match((await page(ben, `/collections/${it}?tab=archived`)).text, /KB-103 What is the office Wi-Fi password\?/);
  const restored = await ben.follow(await ben.post('/cards/103/restore', {}));
  assert.match(textOf(restored.text), /Restored on Wed 14 Oct\. Waiting for Ben Cho to verify\./);
});
