// End-to-end checks over HTTP: sign-in, R9 visibility, forms, and the development controls.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, mainText } from './helpers.js';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('signed-out visitors are sent to sign in; the API answers 401', async () => {
  const c = srv.client();
  const r = await c.get('/i/GC-32');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/signin?next=%2Fi%2FGC-32');
  assert.equal((await c.get('/api/items')).status, 401);
  const s = await c.get('/signin');
  assert.equal(s.status, 200);
  assert.match(s.text, /data-devbar/);
});

test('an email that does not match an active Person sees "Ask an admin to add you."', async () => {
  const c = srv.client();
  for (const email of ['stranger@brightside.example', 'dana@gmail.com']) {
    const r = await c.post('/dev/sign-in-as', { form: { email, back: '/' } });
    assert.equal(r.status, 403);
    assert.match(mainText(r.text), /Ask an admin to add you\./);
    assert.equal((await c.get('/')).status, 303, 'still signed out');
  }
});

test('signing in after following a label link returns to that page', async () => {
  const c = srv.client();
  const r = await c.post('/dev/sign-in-as', { form: { person_id: 'per_priya', back: '/signin?next=%2Fi%2FGC-32' } });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/i/GC-32');
});

test('Items list: eight seed items with totals; gloves show Low with "20 on order"', async () => {
  const c = srv.client();
  await c.signInAs('per_dana');
  const r = await c.get('/');
  assert.equal(r.status, 200);
  const rows = [...r.text.matchAll(/<tr data-sku="([^"]+)">([\s\S]*?)<\/tr>/g)];
  assert.equal(rows.length, 8);
  const totals = Object.fromEntries(rows.map(([, sku, row]) => [sku, Number(/data-total="(\d+)"/.exec(row)[1])]));
  assert.deepEqual(totals, { 'DS-1G': 8, 'GC-32': 13, 'MF-24': 14, 'MH-01': 18, 'GL-M': 7, 'PT-12': 4, 'TB-33': 6, 'VB-10': 6 });
  const gloves = rows.find(([, sku]) => sku === 'GL-M')[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(gloves, /Low 20 on order/);
  assert.equal(rows.filter(([, , row]) => /badge low/.test(row)).length, 1);
  assert.match(mainText(r.text), /\$1,133\.05/);
});

test('Glass cleaner page: Store room 8, Van 1 3, Van 2 2 and a history that adds up to 13', async () => {
  const c = srv.client();
  await c.signInAs('per_tom');
  const r = await c.get('/i/GC-32');
  assert.equal(r.status, 200);
  const t = mainText(r.text);
  assert.match(t, /Store room 8 bottles Van 1 3 bottles Van 2 2 bottles Total 13 bottles/);
  const changes = [...r.text.matchAll(/data-quantity="(-?\d+)"/g)].map((m) => Number(m[1]));
  assert.equal(changes.reduce((a, b) => a + b, 0), 13);
  assert.match(r.text, /data-history-sum="13"/);
  // Phase 2 added Use and Move for everyone; Adjust stays admin-only (Tom is staff).
  assert.ok(/>Use<\/button>/.test(r.text) && />Move<\/button>/.test(r.text), 'Use and Move buttons for everyone');
  assert.ok(!/>Adjust<\/(a|button)>/.test(r.text), 'no Adjust button for staff');
});

test('R9: signed in as Tom, costs and values appear nowhere and a direct cost request is refused', async () => {
  const c = srv.client();
  await c.signInAs('per_tom');
  for (const p of ['/', '/i/GC-32', '/i/GL-M', '/?low=1', '/api/items', '/api/items/GC-32']) {
    const r = await c.get(p);
    assert.equal(r.status, 200, p);
    const body = p.startsWith('/api') ? r.text : mainText(r.text);
    assert.ok(!/\$\d/.test(body), `${p} shows a dollar amount`);
    assert.ok(!/unit_cost|value_cents|Unit cost|Stock value|Value/.test(body), `${p} mentions cost or value`);
  }
  const cost = await c.get('/api/items/GC-32/cost');
  assert.equal(cost.status, 403);
  assert.match(JSON.parse(cost.text).error, /Only admins/);
  for (const p of ['/i/GC-32/edit', '/items/new', '/people', '/locations', '/suppliers', '/suppliers/sup_proclean/edit']) {
    assert.equal((await c.get(p)).status, 403, p);
  }
  // Direct writes are refused as well, and nothing changes.
  const edit = await c.post('/i/GC-32/edit', { multipart: { sku: 'GC-32', name: 'Hacked', unit: 'bottle', unit_cost: '0', reorder_point: '1', reorder_qty: '1', supplier_id: 'sup_proclean' } });
  assert.equal(edit.status, 403);
  assert.equal((await c.post('/i/MH-01/archive')).status, 403);
  const admin = srv.client();
  await admin.signInAs('per_dana');
  const ok = await admin.get('/api/items/GC-32/cost');
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.text), { sku: 'GC-32', unit_cost_cents: 425, value_cents: 5525 });
  assert.match(mainText((await admin.get('/i/GC-32')).text), /Unit cost \$4\.25 Stock value \$55\.25/);
});

test('creating another item with SKU GC-32 is refused; archiving mop heads is refused (18 on hand)', async () => {
  const c = srv.client();
  await c.signInAs('per_dana');
  const r = await c.post('/items/new', { multipart: { sku: 'GC-32', name: 'Another', unit: 'bottle', unit_cost: '1.00', reorder_point: '1', reorder_qty: '1', supplier_id: 'sup_proclean' } });
  assert.equal(r.status, 422);
  assert.match(mainText(r.text), /SKU GC-32 is already used by Glass cleaner, 32 oz\./);
  const a = await c.post('/i/MH-01/archive');
  assert.equal(a.status, 409);
  assert.match(mainText(a.text), /Mop head cannot be archived: 18 each on hand/);
});

test('admins create an item with a photo, and the photo is served to signed-in people only', async () => {
  const c = srv.client();
  await c.signInAs('per_marco');
  const r = await c.post('/items/new', { multipart: {
    sku: 'sp-500', name: 'Spray bottle, 500 ml', unit: 'bottle', barcode: '400638133393', unit_cost: '1.75',
    reorder_point: '5', reorder_qty: '10', supplier_id: 'sup_proclean', photo: new Blob([PNG], { type: 'image/png' }),
  } });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/i/SP-500?notice=created');
  const page = await c.get('/i/SP-500');
  const src = /<img src="(\/photos\/[a-f0-9]+\.png)"/.exec(page.text)[1];
  const img = await c.get(src);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal((await srv.client().get(src)).status, 303, 'signed-out request is redirected');
  // A non-image upload is refused with a message on the page.
  const bad = await c.post('/items/new', { multipart: { sku: 'X-1', name: 'X', unit: 'each', unit_cost: '1', reorder_point: '1', reorder_qty: '1', supplier_id: 'sup_proclean', photo: new Blob(['hello'], { type: 'image/png' }) } });
  assert.equal(bad.status, 422);
  assert.match(mainText(bad.text), /Photo must be a JPEG, PNG, GIF or WebP image\./);
});

test('people, locations and suppliers screens work for admins', async () => {
  const c = srv.client();
  await c.signInAs('per_dana');
  const p = await c.post('/people/new', { form: { name: 'Ana Ruiz', email: 'ana@brightside.example', role: 'staff', default_location_id: 'loc_van1', active: '1' } });
  assert.equal(p.status, 303);
  assert.match(mainText((await c.get('/people')).text), /Ana Ruiz ana@brightside\.example Staff Van 1 Active/);
  const anaClient = srv.client();
  await anaClient.signInAs((await c.get('/people')).text.match(/\/people\/(per_[a-z0-9]+)\/edit">Edit<span class="visually-hidden"> Ana Ruiz/)[1]);
  assert.equal((await anaClient.get('/')).status, 200);

  const l = await c.post('/locations/new', { form: { name: 'Shelf B', code: 'shb' } });
  assert.equal(l.status, 303);
  assert.match(mainText((await c.get('/locations')).text), /Shelf B SHB 0 Active/);
  const deact = await c.post('/locations/loc_store/deactivate');
  assert.equal(deact.status, 409);
  assert.match(mainText(deact.text), /Store room can be deactivated only when empty/);

  const s = await c.post('/suppliers/new', { form: { name: 'Shine Co', email: 'hello@shine.example', lead_time_days: '3' } });
  assert.equal(s.status, 303);
  assert.match(mainText((await c.get('/suppliers')).text), /Shine Co hello@shine\.example 3 days/);
  const bad = await c.post('/suppliers/new', { form: { name: '', email: 'x', lead_time_days: 'soon' } });
  assert.equal(bad.status, 422);
  assert.match(mainText(bad.text), /Name is required\./);
});

test('cross-site form posts are refused', async () => {
  const c = srv.client();
  await c.signInAs('per_dana');
  const r = await c.post('/locations/new', { form: { name: 'Evil', code: 'EVIL' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});

test('dev controls: clock forward, then reset restores seed data and real time', async () => {
  const c = srv.client();
  await c.signInAs('per_dana');
  const before = srv.app.clock.now().getTime();
  const r = await c.post('/dev/clock', { form: { days: '6', hours: '0', back: '/' } });
  assert.equal(r.status, 303);
  const moved = srv.app.clock.now().getTime() - before;
  assert.ok(moved >= 6 * 86400000 && moved < 6 * 86400000 + 60000);
  assert.match((await c.get('/')).text, /6 days ahead of real time/);
  assert.equal((await c.post('/dev/clock', { form: { days: '0', hours: '0' } })).status, 400);

  await c.post('/items/new', { multipart: { sku: 'TMP-1', name: 'Temporary', unit: 'each', unit_cost: '1', reorder_point: '0', reorder_qty: '1', supplier_id: 'sup_metro' } });
  assert.equal((await c.get('/i/TMP-1')).status, 200);
  const reset = await c.post('/dev/reset', { form: { back: '/' } });
  assert.equal(reset.status, 303);
  assert.equal(srv.app.clock.offsetMs(), 0);
  assert.equal((await c.get('/i/TMP-1')).status, 404);
  const page = await c.get('/');
  assert.equal(page.status, 200, 'the seeded admin stays signed in after a reset');
  assert.match(page.text, /\(real time\)/);
  assert.equal([...page.text.matchAll(/<tr data-sku=/g)].length, 8);
});

test('every page has one <main> and the development bar wrapped in data-devbar', async () => {
  const c = srv.client();
  await c.signInAs('per_dana');
  for (const p of ['/', '/i/GC-32', '/i/GC-32/edit', '/items/new', '/people', '/people/new', '/locations', '/locations/new', '/suppliers', '/suppliers/new', '/nope']) {
    const r = await c.get(p);
    assert.equal((r.text.match(/<main\b/g) || []).length, 1, p);
    assert.match(r.text, /<div data-devbar/, p);
    assert.match(r.text, /Sign in as/);
    assert.match(r.text, /Move the clock forward/);
    assert.match(r.text, /Reset to seed data/);
  }
});

test('production mode: no development bar and the dev routes do not exist', async () => {
  const prod = await startServer({ production: true });
  try {
    const c = prod.client();
    const s = await c.get('/signin');
    assert.ok(!/data-devbar/.test(s.text));
    assert.ok(!/Reset to seed data/.test(s.text));
    for (const p of ['/dev/sign-in-as', '/dev/clock', '/dev/reset']) {
      assert.equal((await c.post(p, { form: { person_id: 'per_dana', days: '1' } })).status, 404, p);
    }
    assert.equal((await c.get('/')).status, 303, 'still signed out');
    // Sign in the way production would (a verified Google email), then check the page.
    const session = prod.app.auth.completeSignIn('dana@brightside.example');
    c.cookies.inv_session = session.sessionId;
    const r = await c.get('/');
    assert.equal(r.status, 200);
    assert.ok(!/data-devbar/.test(r.text));
  } finally {
    await prod.stop();
  }
});
