// Phase 2 rules enforced on the server: R1, R2, R4 to R11, R18 and R19, each from a fresh seed.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, textOf } from './helpers.js';
import { publishCard } from '../src/card-ops.js';
import { TABLES } from '../src/db.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });
beforeEach(async () => {
  const r = await app.client().post('/dev/reset', { back: '/' });
  assert.equal(r.status, 303);
});

async function as(email) {
  const c = app.client();
  await c.signInAs(email);
  return c;
}
const J = { headers: { accept: 'application/json' } };
const jpost = async (c, path, form = {}) => {
  const r = await c.post(path, form, J);
  return { status: r.status, body: JSON.parse(r.text) };
};
const jget = async (c, path) => {
  const r = await c.get(path, J);
  return { status: r.status, body: JSON.parse(r.text) };
};
const row = (sql, ...a) => app.db.prepare(sql).get(...a);
const pid = (name) => row('SELECT id FROM person WHERE name = ?', name).id;
const cid = (name) => row('SELECT id FROM collection WHERE name = ?', name).id;
const card = (n) => row('SELECT * FROM card WHERE number = ?', n);
const events = (n) => app.db.prepare('SELECT type, data FROM card_event WHERE card_id = ? ORDER BY created_at, rowid').all(card(n).id);
const counts = () => Object.fromEntries(TABLES.map((t) => [t, row(`SELECT COUNT(*) AS n FROM ${t}`).n]));

const VPN = {
  title: 'How do I connect to the VPN?',
  body: 'Install Tailscale.\nSign in with Google.',
  questions: 'VPN not working\nTailscale setup',
  tags: 'vpn, remote',
  review_interval_days: '90',
};

test('R1: editor actions by anyone else and actions in the wrong state are refused', async () => {
  const jo = await as('jo@pinecrest.example');
  const msg = 'Only editors of IT & Accounts can do this.';
  assert.equal((await jpost(jo, '/cards/101/edit', { ...VPN, version: '2', change_note: 'Hacked it', action: 'publish' })).body.error, msg);
  assert.equal((await jpost(jo, '/cards/101/archive')).body.error, msg);
  assert.equal((await jpost(jo, `/collections/${cid('IT & Accounts')}/cards`, { ...VPN, action: 'save_draft' })).body.error, msg);
  assert.equal((await jo.get(`/collections/${cid('IT & Accounts')}/new`)).status, 403);
  assert.equal((await jo.get('/cards/101/edit')).status, 403);
  assert.equal((await jpost(jo, '/cards/101/owner', { owner_id: pid('Sam Okafor') })).body.error, "Only the card's owner, Ben Cho, or an admin can change its owner.");

  const ben = await as('ben@pinecrest.example');
  assert.equal((await jpost(ben, '/cards/111/verify')).body.error, 'KB-111 is archived.');
  assert.equal((await jpost(ben, '/cards/111/archive')).body.error, 'KB-111 is archived.');
  assert.equal((await jpost(ben, '/cards/111/edit', { version: '1', change_note: 'Change', action: 'publish' })).body.error, 'KB-111 is archived.');
  assert.equal((await jpost(ben, '/cards/101/restore')).body.error, 'KB-101 is published.');
  assert.equal((await jpost(ben, '/cards/111/flag', { reason: 'Old card here' })).body.error, 'KB-111 is archived.');
  const ana = await as('ana@pinecrest.example');
  assert.equal((await jpost(ana, '/cards/110/verify')).body.error, 'KB-110 is a draft.');
  assert.equal((await jpost(ana, '/cards/110/archive')).body.error, 'KB-110 is a draft.');
  assert.equal((await jpost(ana, '/cards/110/flag', { reason: 'Drafts are not flaggable' })).body.error, 'KB-110 is a draft.');
  assert.equal((await jpost(ana, '/cards/105/edit', { version: '1', action: 'save_draft' })).body.error, 'KB-105 is published.');
});

test('R2: hidden collections and drafts don\'t exist, in pages and API calls', async () => {
  const jo = await as('jo@pinecrest.example');
  for (const path of ['/cards/107', '/cards/108', '/cards/110', '/cards/107/compare/1', '/cards/110/edit', `/collections/${cid('Sales playbook')}`, `/collections/${cid('Finance')}/new`, '/cards/999']) {
    const r = await jo.get(path);
    assert.equal(r.status, 404, path);
    assert.match(r.text, /Not found/);
  }
  for (const [path, form] of [['/cards/107/flag', { reason: 'I cannot see this' }], ['/cards/107/follow', {}], ['/cards/108/verify', {}], ['/cards/110/delete', {}], [`/collections/${cid('Finance')}/cards`, VPN]]) {
    const r = await jpost(jo, path, form);
    assert.equal(r.status, 404, path);
    assert.equal(r.body.error, 'Not found');
  }
  // Drafts tab is for editors only; readers get the published list.
  const pp = await jo.get(`/collections/${cid('People & Policies')}?tab=drafts`);
  assert.doesNotMatch(textOf(pp.text), /KB-110/);
  const ana = await as('ana@pinecrest.example');
  assert.match(textOf((await ana.get(`/collections/${cid('People & Policies')}?tab=drafts`)).text), /KB-110 How do I get a parking pass\?/);
  // Admins see everything.
  const dana = await as('dana@pinecrest.example');
  assert.equal((await dana.get('/cards/107')).status, 200);
  assert.equal((await dana.get('/cards/110')).status, 200);
});

test('R4: card field rules and messages', async () => {
  const ben = await as('ben@pinecrest.example');
  const it = cid('IT & Accounts');
  const create = (over) => jpost(ben, `/collections/${it}/cards`, { ...VPN, action: 'publish', verify_now: '1', ...over });
  assert.equal((await create({ title: 'VPN?' })).body.error, 'Write the title as a question of 5 to 120 characters.');
  assert.equal((await create({ title: 'x'.repeat(121) })).body.error, 'Write the title as a question of 5 to 120 characters.');
  assert.equal((await create({ body: '' })).body.error, 'The answer needs 1 to 5,000 characters.');
  assert.equal((await create({ body: 'x'.repeat(5001) })).body.error, 'The answer needs 1 to 5,000 characters.');
  assert.equal((await create({ tags: 'vpn, remote_access' })).body.error, 'Tags use lowercase letters, digits and hyphens.');
  assert.equal((await create({ review_interval_days: '' })).body.error, 'Pick how often this card is reviewed.');
  assert.equal((await create({ review_interval_days: '45' })).body.error, 'Pick how often this card is reviewed.');
  assert.equal((await create({ owner_id: pid('Jo Park') })).body.error, "Jo Park isn't an editor of IT & Accounts.");
  assert.equal((await create({ owner_id: pid('Kai Brooks') })).body.error, "Kai Brooks is inactive, so they can't own cards in IT & Accounts.");
  assert.equal((await create({ questions: 'ok\nVPN not working' })).body.error, 'Each alternate question needs 3 to 120 characters.');
  assert.equal((await create({ questions: 'one1\ntwo2\nthree\nfour\nfive\nsix6' })).body.error, 'Add at most 5 alternate questions.');
  assert.equal((await create({ tags: 'a b c d e f g h i'.split(' ').map((x) => x + x).join(',') })).body.error, 'Use at most 8 tags.');
  // A draft may have an empty answer; publishing needs one. Nothing was created by the refusals above.
  assert.equal(row('SELECT COUNT(*) AS n FROM card').n, 12);
  const draft = await create({ body: '', action: 'save_draft' });
  assert.equal(draft.status, 200);
  assert.equal(card(113).status, 'draft');
  // Tags are lowercased and de-duplicated; an admin may own a card without being an editor.
  const ok = await create({ title: 'Who can own an IT card?', tags: 'VPN, vpn, it-help', owner_id: pid('Dana Ruiz') });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(card(114).tags), ['vpn', 'it-help']);
  assert.equal(card(114).owner_id, pid('Dana Ruiz'));
});

test('R5: numbers in order from the next free number, never reused after a deleted draft', async () => {
  const sam = await as('sam@pinecrest.example');
  const it = cid('IT & Accounts');
  const r1 = await sam.post(`/collections/${it}/cards`, { ...VPN, title: 'Where do I find the printer?', action: 'save_draft' });
  assert.equal(r1.location, '/cards/113?done=created');
  assert.deepEqual(events(113).map((e) => e.type), ['created']);
  const del = await sam.post('/cards/113/delete', {});
  assert.equal(del.status, 303);
  assert.equal(card(113), undefined);
  assert.equal(row("SELECT COUNT(*) AS n FROM card_event WHERE data LIKE '%113%' OR card_id NOT IN (SELECT id FROM card)").n, 0);
  const r2 = await sam.post(`/collections/${it}/cards`, { ...VPN, title: 'Where do I find the printer?', action: 'save_draft' });
  assert.equal(r2.location, '/cards/114?done=created');
});

test('R6: a change note is needed, and a stale version is refused inside the save transaction', async () => {
  const sam = await as('sam@pinecrest.example');
  const ben = await as('ben@pinecrest.example');
  // Both open the editor at version 2.
  const form = { ...VPN, version: '2', notify_followers: '1' };
  assert.equal((await jpost(sam, '/cards/101/edit', { ...form, change_note: 'ok', action: 'publish' })).body.error, 'Say what changed in 3 to 200 characters.');
  assert.equal((await jpost(sam, '/cards/101/edit', { ...form, change_note: 'x'.repeat(201), action: 'publish' })).body.error, 'Say what changed in 3 to 200 characters.');
  assert.equal((await jpost(ben, '/cards/101/edit', { ...form, change_note: 'Added the Linux client', verify_now: '1', action: 'publish' })).status, 200);
  const before = counts();
  const stale = await jpost(sam, '/cards/101/edit', { ...form, body: 'Something else', change_note: 'My change', action: 'publish' });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'Someone published a newer version (version 3 by Ben Cho) while you were editing. Copy your changes, reload and edit again.');
  assert.deepEqual(counts(), before);
  assert.equal(card(101).version, 3);
  // In the browser the typed changes stay in the form, still at the old version.
  const page = await sam.post('/cards/101/edit', { ...form, body: 'Something else', change_note: 'My change', action: 'publish' });
  assert.match(page.text, /Something else/);
  assert.match(page.text, /name="version" value="2"/);

  // The check runs inside the transaction: a save checked against a version that moves on underneath is refused.
  const clock = app.clock;
  const benP = row('SELECT * FROM person WHERE name = ?', 'Ben Cho');
  assert.throws(() => publishCard(app.db, clock, benP, 101, { version: '2', change_note: 'Late', action: 'publish' }), /version 3 by Ben Cho/);
  // Versions are never changed.
  assert.throws(() => app.db.prepare("UPDATE card_version SET change_note = 'x' WHERE card_id = ?").run(card(101).id));
});

test('R7: only the owner verifies, only while published, never while the card needs a new owner', async () => {
  const dana = await as('dana@pinecrest.example');
  assert.equal((await jpost(dana, '/cards/101/verify')).body.error, "Only the card's owner, Ben Cho, can verify it.");
  // Ben stops being an editor and an admin: his IT cards need a new owner, and he can't verify them.
  await dana.post(`/admin/collections/${cid('IT & Accounts')}/editors/${pid('Ben Cho')}/remove`, {});
  await dana.post(`/admin/people/${pid('Ben Cho')}`, { name: 'Ben Cho', email: 'ben@pinecrest.example', team_id: row('SELECT team_id FROM person WHERE name = ?', 'Ben Cho').team_id });
  const ben = await as('ben@pinecrest.example');
  assert.equal((await jget(ben, '/cards/102')).body.trust_text, 'Needs a new owner: Ben Cho is no longer an editor of IT & Accounts.');
  assert.equal((await jpost(ben, '/cards/102/verify')).body.error, 'This card needs a new owner first.');
  // Verifying is allowed whatever the other reason: KB-103 is overdue, KB-105 flagged.
  const ana = await as('ana@pinecrest.example');
  assert.equal((await jpost(ana, '/cards/105/verify')).status, 200);
  assert.match((await jget(ana, '/cards/105')).body.trust_text, /^Verified by Ana Lima on Wed 14 Oct/);
  assert.deepEqual(JSON.parse(events(105).at(-1).data), { flags_resolved: 1 });
});

test('R8: owner publishing without "Verify now", and anyone else publishing version 1', async () => {
  const ben = await as('ben@pinecrest.example');
  await jpost(ben, '/cards/102/edit', { version: '1', change_note: 'Small fix', action: 'publish' });
  assert.equal((await jget(ben, '/cards/102')).body.trust_text, 'Edited by Ben Cho on Wed 14 Oct. Waiting for Ben Cho to verify.');
  const sam = await as('sam@pinecrest.example');
  const r = await sam.post(`/collections/${cid('IT & Accounts')}/cards`, { ...VPN, title: 'How do I get a new monitor?', owner_id: pid('Ben Cho'), verify_now: '1', action: 'publish' });
  assert.equal(r.location, '/cards/113?done=published');
  assert.equal((await jget(sam, '/cards/113')).body.trust_text, 'Not verified yet. Waiting for Ben Cho.');
  assert.deepEqual(events(113).map((e) => [e.type, JSON.parse(e.data)]), [['created', {}], ['published', { version: 1, verified: false }]]);
  const c = card(113);
  assert.equal(c.needs_verification, 'not_verified');
  assert.equal(c.needs_verification_by, pid('Sam Okafor'));
  assert.equal(c.needs_verification_at, '2026-10-14T13:00:00Z');
  // The owner's own version 1 without "Verify now" is not verified either.
  const ana = await as('ana@pinecrest.example');
  await jpost(ana, '/cards/110/edit', { version: '0', action: 'publish' });
  assert.equal((await jget(ana, '/cards/110')).body.trust_text, 'Not verified yet. Waiting for Ana Lima.');
});

test('R9: flag reasons, withdrawing only your own flag', async () => {
  const tom = await as('tom@pinecrest.example');
  assert.equal((await jpost(tom, '/cards/106/flag', { reason: 'bad' })).body.error, "Explain what's wrong in 5 to 500 characters.");
  assert.equal((await jpost(tom, '/cards/106/flag', { reason: 'x'.repeat(501) })).body.error, "Explain what's wrong in 5 to 500 characters.");
  assert.equal((await jpost(tom, '/cards/105/withdraw')).body.error, 'There is no open flag of yours on this card.');
  const jos = row("SELECT id FROM flag WHERE status = 'open'").id;
  assert.equal((await jpost(tom, '/cards/105/withdraw', { flag_id: jos })).body.error, 'Only the person who flagged can withdraw it.');
  const jo = await as('jo@pinecrest.example');
  const p = await jo.get('/cards/105');
  assert.match(p.text, /action="\/cards\/105\/withdraw"/);
  assert.doesNotMatch(p.text, /id="flag-form"/);
  const r = await jo.follow(await jo.post('/cards/105/withdraw', {}));
  assert.match(textOf(r.text), /Verified by Ana Lima on Mon 14 Sep · next review by Sun 13 Dec/);
  assert.equal(row('SELECT resolution FROM flag WHERE id = ?', jos).resolution, 'withdrawn');
  assert.equal(events(105).at(-1).type, 'flag_withdrawn');
  // Jo can flag again; two open flags show the oldest with (+1 more).
  await jpost(jo, '/cards/105/flag', { reason: 'Still $50 here?' });
  await app.client().post('/dev/clock/plus-day', { back: '/' });
  await jpost(tom, '/cards/105/flag', { reason: 'Receipts window is 60 days now' });
  assert.equal((await jget(tom, '/cards/105')).body.trust_text, 'Flagged by Jo Park on Wed 14 Oct: Still $50 here? (+1 more)');
});

test('R10: change owner by the current owner or an admin, for drafts and published cards', async () => {
  const ben = await as('ben@pinecrest.example');
  assert.equal((await jpost(ben, '/cards/101/owner', { owner_id: pid('Ben Cho') })).body.error, 'Ben Cho already owns KB-101.');
  assert.equal((await jpost(ben, '/cards/101/owner', { owner_id: pid('Kai Brooks') })).body.error, "Kai Brooks is inactive, so they can't own cards in IT & Accounts.");
  assert.equal((await jpost(ben, '/cards/101/owner', { owner_id: pid('Sam Okafor') })).status, 200);
  assert.equal((await jget(ben, '/cards/101')).body.trust_text, 'Not verified yet. Waiting for Sam Okafor.');
  assert.deepEqual(JSON.parse(events(101).at(-1).data), { old_owner_id: pid('Ben Cho'), new_owner_id: pid('Sam Okafor') });
  // Ben is no longer the owner, but he is an admin, so he may still change it.
  assert.equal((await jpost(ben, '/cards/101/owner', { owner_id: pid('Ben Cho') })).status, 200);
  // A draft keeps no trust state when its owner changes.
  const ana = await as('ana@pinecrest.example');
  assert.equal((await jpost(ana, '/cards/110/owner', { owner_id: pid('Dana Ruiz') })).status, 200);
  assert.equal(card(110).needs_verification, null);
  assert.equal((await jpost(ana, '/cards/110/owner', { owner_id: pid('Ana Lima') })).body.error, "Only the card's owner, Dana Ruiz, or an admin can change its owner.");
  assert.equal((await jpost(ben, '/cards/111/owner', { owner_id: pid('Sam Okafor') })).body.error, 'KB-111 is archived.');
});

test('R11: archive resolves flags; restore is unverified; only drafts are deleted, by their creator or an admin', async () => {
  const ana = await as('ana@pinecrest.example');
  assert.equal((await jpost(ana, '/cards/105/archive')).status, 200);
  assert.equal(row("SELECT COUNT(*) AS n FROM flag WHERE status = 'open'").n, 0);
  assert.equal(row("SELECT resolution FROM flag WHERE reason LIKE 'The meal%'").resolution, 'archived');
  assert.deepEqual(JSON.parse(events(105).at(-1).data), { flags_resolved: 1 });
  const jo = await as('jo@pinecrest.example');
  const arch = await jo.get('/cards/105'); // archived cards keep their page
  assert.equal(arch.status, 200);
  assert.match(textOf(arch.text), /Archived on Wed 14 Oct by Ana Lima\./);
  assert.doesNotMatch(arch.text, /id="flag-form"|cards\/105\/follow/);
  assert.equal((await jpost(ana, '/cards/105/restore')).status, 200);
  assert.equal((await jget(ana, '/cards/105')).body.trust_text, 'Restored on Wed 14 Oct. Waiting for Ana Lima to verify.');

  assert.equal((await jpost(ana, '/cards/105/delete')).body.error, 'KB-105 is published. Only drafts can be deleted.');
  const ben = await as('ben@pinecrest.example');
  assert.equal((await jpost(ben, '/cards/111/delete')).body.error, 'KB-111 is archived. Only drafts can be deleted.');
  // Jo becomes an IT editor; Sam's draft can't be deleted by Jo, but can by an admin.
  const dana = await as('dana@pinecrest.example');
  await dana.post(`/admin/collections/${cid('IT & Accounts')}/editors`, { person_id: pid('Jo Park') });
  const sam = await as('sam@pinecrest.example');
  await sam.post(`/collections/${cid('IT & Accounts')}/cards`, { ...VPN, title: 'Where is the printer?', action: 'save_draft' });
  await jpost(jo, '/cards/113/follow');
  assert.equal((await jpost(jo, '/cards/113/delete')).body.error, "Only the draft's creator, Sam Okafor, or an admin can delete it.");
  assert.equal((await jpost(dana, '/cards/113/delete')).status, 200);
  assert.equal(card(113), undefined);
});

test('R19: every section 7 action writes exactly one event of its type', async () => {
  const ben = await as('ben@pinecrest.example');
  const sam = await as('sam@pinecrest.example');
  const tom = await as('tom@pinecrest.example');
  const ev = () => row('SELECT COUNT(*) AS n FROM card_event').n;
  const last = () => row('SELECT type FROM card_event ORDER BY rowid DESC LIMIT 1').type;
  const steps = [
    ['created', () => sam.post(`/collections/${cid('IT & Accounts')}/cards`, { ...VPN, title: 'How do I order a phone?', owner_id: pid('Sam Okafor'), action: 'save_draft' })],
    [null, () => sam.post('/cards/113/edit', { ...VPN, title: 'How do I order a phone?', version: '0', action: 'save_draft' })],
    ['published', () => sam.post('/cards/113/edit', { version: '0', verify_now: '1', action: 'publish' })],
    ['updated', () => ben.post('/cards/113/edit', { version: '1', change_note: 'Clarified', action: 'publish' })],
    ['verified', () => sam.post('/cards/113/verify', {})],
    ['flagged', () => tom.post('/cards/113/flag', { reason: 'Which phones?' })],
    ['flag_withdrawn', () => tom.post('/cards/113/withdraw', {})],
    ['owner_changed', () => sam.post('/cards/113/owner', { owner_id: pid('Ben Cho') })],
    ['archived', () => ben.post('/cards/113/archive', {})],
    ['restored', () => ben.post('/cards/113/restore', {})],
    [null, () => tom.post('/cards/113/follow', {})],
  ];
  for (const [type, fn] of steps) {
    const n = ev();
    const r = await fn();
    assert.equal(r.status, 303, `${type}: ${textOf(r.text).slice(0, 200)}`);
    assert.equal(ev(), n + (type ? 1 : 0), type);
    if (type) assert.equal(last(), type);
  }
  // Refused actions write nothing.
  const n = ev();
  await tom.post('/cards/113/verify', {});
  await tom.post('/cards/113/archive', {});
  assert.equal(ev(), n);
  // Events are never edited.
  assert.throws(() => app.db.prepare("UPDATE card_event SET type = 'verified'").run());
  // Activity lists them newest first.
  const page = await ben.get('/cards/113');
  const types = [...page.text.matchAll(/<li data-event="([a-z_]+)">/g)].map((m) => m[1]);
  assert.deepEqual(types, ['restored', 'archived', 'owner_changed', 'flag_withdrawn', 'flagged', 'verified', 'updated', 'published', 'created']);
});

test('R18: opening pages writes nothing', async () => {
  const before = counts();
  const dbBefore = JSON.stringify(app.db.prepare('SELECT * FROM card ORDER BY number').all());
  for (const email of ['jo@pinecrest.example', 'ben@pinecrest.example', 'dana@pinecrest.example']) {
    const c = await as(email);
    for (const path of ['/collections', `/collections/${cid('IT & Accounts')}`, `/collections/${cid('IT & Accounts')}?tab=drafts`, `/collections/${cid('IT & Accounts')}?tab=archived`, '/my-cards', '/cards/101', '/cards/101/compare/2', '/cards/101/compare/1', '/cards/110', '/cards/101/edit', '/cards/111', `/collections/${cid('IT & Accounts')}/new`]) {
      await c.get(path);
    }
  }
  assert.deepEqual(counts(), before);
  assert.equal(JSON.stringify(app.db.prepare('SELECT * FROM card ORDER BY number').all()), dbBefore);
});

test('Follow and unfollow', async () => {
  const jo = await as('jo@pinecrest.example');
  assert.match((await jo.get('/cards/101')).text, /action="\/cards\/101\/unfollow"/); // seed: Jo follows KB-101
  await jo.post('/cards/101/unfollow', {});
  assert.match((await jo.get('/cards/101')).text, /action="\/cards\/101\/follow"/);
  await jo.post('/cards/101/follow', {});
  await jo.post('/cards/101/follow', {});
  assert.equal(row('SELECT COUNT(*) AS n FROM follow WHERE card_id = ? AND person_id = ?', card(101).id, pid('Jo Park')).n, 1);
});

test('My cards: Unverified first with the reason, then due soon, then Verified; and drafts', async () => {
  const ben = await as('ben@pinecrest.example');
  const mine = (await jget(ben, '/my-cards')).body;
  assert.deepEqual(mine.unverified.map((c) => [c.number, c.trust_text]), [
    [103, 'Review was due Sun 4 Oct.'],
    [104, 'Edited by Sam Okafor on Tue 13 Oct. Waiting for Ben Cho to verify.'],
  ]);
  assert.deepEqual(mine.verified.map((c) => c.number), [101, 102]);
  assert.deepEqual(mine.drafts, []);
  const page = textOf((await ben.get('/my-cards')).text);
  assert.ok(page.indexOf('KB-103') < page.indexOf('KB-101'));
  const ana = await as('ana@pinecrest.example');
  const anas = (await jget(ana, '/my-cards')).body;
  assert.deepEqual(anas.unverified.map((c) => c.number), [105]);
  assert.deepEqual(anas.drafts.map((c) => c.number), [110]);
  // Rosa's KB-107 is due soon from Sun 18 Oct.
  await app.client().post('/dev/clock', { date: '2026-10-19', time: '09:00', back: '/' });
  const rosa = await as('rosa@pinecrest.example');
  const r = (await jget(rosa, '/my-cards')).body;
  assert.deepEqual(r.due_soon.map((c) => c.number), [107]);
  assert.match(textOf((await rosa.get('/cards/107')).text), /Verified Due soon Verified by Rosa Quinn on Mon 27 Jul · next review by Sun 25 Oct/);
});

test('Card bodies are Markdown; typed HTML is shown as text everywhere', async () => {
  const ben = await as('ben@pinecrest.example');
  const r = await ben.follow(await ben.post(`/collections/${cid('IT & Accounts')}/cards`, {
    title: 'Is <b>this</b> safe?', body: '**Bold** and [docs](https://example.com/docs)\n- one\n- two\n<script>alert(1)</script>',
    questions: '<img src=x onerror=alert(1)>', tags: 'safe', review_interval_days: '90', verify_now: '1', action: 'publish',
  }));
  assert.match(r.text, /<strong>Bold<\/strong> and <a href="https:\/\/example.com\/docs" rel="noopener noreferrer">docs<\/a>/);
  assert.match(r.text, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(r.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(r.text, /<script>alert|<b>this|<img src=x/);
  assert.match(r.text, /Is &lt;b&gt;this&lt;\/b&gt; safe\?/);
});

test('The development clock drives every date: verifying after +1 day uses the new today', async () => {
  await app.client().post('/dev/clock', { date: '2026-10-13', time: '23:30', back: '/' });
  const ben = await as('ben@pinecrest.example');
  await jpost(ben, '/cards/103/verify');
  // 23:30 New York on Tue 13 Oct is 03:30 UTC on Wed 14 Oct; the review date counts from Tue 13 Oct.
  assert.equal(card(103).verified_at, '2026-10-14T03:30:00Z');
  assert.equal(card(103).verified_until, '2026-11-12');
  assert.equal((await jget(ben, '/cards/103')).body.trust_text, 'Verified by Ben Cho on Tue 13 Oct · next review by Thu 12 Nov');
});
