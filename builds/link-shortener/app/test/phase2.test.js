'use strict';
// The Phase 2 acceptance checks, in order, from a fresh reset, over HTTP.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('./helpers');
const D = require('./qr-decode');

const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');

function rowFor(text, slug) {
  const m = new RegExp(`<tr data-slug="${slug}">([\\s\\S]*?)</tr>`).exec(text);
  assert.ok(m, `row for ${slug}`);
  const num = (attr) => Number(new RegExp(`<td class="num" ${attr}>(\\d+)</td>`).exec(m[1])[1]);
  return { clicks: num('data-clicks'), scans: num('data-scans') };
}

test('HTTP: Phase 2 acceptance checks', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-phase2-'));
  const dbPath = path.join(dir, 'test.db');
  const srv = await startServer({ dbPath, trustProxy: true });
  t.after(async () => { await srv.close(); srv.app.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { app } = srv;
  const admin = srv.client();
  const visitor = srv.client();
  const VISITOR_IP = '198.51.100.23';
  const visit = async (p, ua = BROWSER, ip = VISITOR_IP) => {
    const r = await visitor.request('GET', p, { headers: { 'user-agent': ua, 'x-forwarded-for': ip, 'cf-ipcountry': 'US' } });
    await app.recorder.idle();
    return r;
  };
  const links = async () => (await admin.get('/admin/links')).text;

  await t.test('reset to seed data', async () => {
    assert.equal((await admin.post('/admin/dev/reset', { return_to: '/admin/links' })).status, 303);
    await admin.signInAs('usr_maya');
    assert.equal(rowFor(await links(), 'spring').clicks, 342);
  });

  await t.test('1. /spring: 302 to the full pricing URL with UTMs; 342 -> 343', async () => {
    const r = await visit('/spring');
    assert.equal(r.status, 302);
    assert.equal(r.location, 'https://northwind.example/pricing?utm_source=newsletter&utm_medium=email&utm_campaign=spring-sale-2026');
    assert.equal(rowFor(await links(), 'spring').clicks, 343);
  });

  await t.test('2. again within 30 seconds: redirects, stays 343; Slackbot is a preview, not counted', async () => {
    const r = await visit('/spring');
    assert.equal(r.status, 302);
    assert.equal(rowFor(await links(), 'spring').clicks, 343);
    const p = await visit('/spring', 'Slackbot-LinkExpanding 1.0', '198.51.100.99');
    assert.equal(p.status, 302);
    const last = app.db.prepare("SELECT kind, counted FROM clicks WHERE link_id = 'lnk_spring' ORDER BY at DESC, rowid DESC LIMIT 1").get();
    assert.deepEqual({ ...last }, { kind: 'preview', counted: 0 });
    assert.equal(rowFor(await links(), 'spring').clicks, 343);
  });

  await t.test('3. /flyer QR downloads as SVG and PNG, encoding the short link with ?qr=1; the scan takes 57 -> 58', async () => {
    const page = await admin.get('/admin/links/lnk_flyer');
    assert.equal(page.status, 200);
    assert.match(page.text, /href="\/admin\/links\/lnk_flyer\/qr\.svg\?download=1"/);
    assert.match(page.text, /href="\/admin\/links\/lnk_flyer\/qr\.png\?download=1"/);
    assert.match(page.text, /<code data-qr-target>https:\/\/go\.northwind\.example\/flyer\?qr=1<\/code>/);

    const svg = await fetch(`${srv.base}/admin/links/lnk_flyer/qr.svg?download=1`, { headers: { cookie: admin.header() } });
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-type'), /^image\/svg\+xml/);
    assert.equal(svg.headers.get('content-disposition'), 'attachment; filename="flyer-qr.svg"');
    const { n, grid } = D.readSvg(await svg.text());
    const inner = grid.slice(4, n - 4).map((row) => row.slice(4, n - 4));
    assert.equal(D.decodeMatrix(inner).text, 'https://go.northwind.example/flyer?qr=1');

    const png = await fetch(`${srv.base}/admin/links/lnk_flyer/qr.png?download=1`, { headers: { cookie: admin.header() } });
    assert.equal(png.status, 200);
    assert.equal(png.headers.get('content-type'), 'image/png');
    assert.equal(png.headers.get('content-disposition'), 'attachment; filename="flyer-qr.png"');
    const img = D.readPng(Buffer.from(await png.arrayBuffer()));
    assert.deepEqual([img.width, img.height], [1024, 1024]);
    const size = n - 8;
    const target = D.decodeMatrix(D.sampleImage(img.px, size).modules).text;
    assert.equal(target, 'https://go.northwind.example/flyer?qr=1');

    // Open the address in the QR code.
    const r = await visit(new URL(target).pathname + new URL(target).search);
    assert.equal(r.status, 302);
    assert.equal(r.location, 'https://northwind.example/demo?utm_source=print&utm_medium=qr&utm_campaign=q4-launch');
    assert.doesNotMatch(r.location, /qr=1/);
    assert.equal(rowFor(await links(), 'flyer').scans, 58);

    // QR codes need sign-in (they are an admin screen), and members can download any link's.
    assert.equal((await fetch(`${srv.base}/admin/links/lnk_flyer/qr.png`, { redirect: 'manual' })).status, 302);
    const sana = srv.client();
    await sana.signInAs('usr_sana');
    assert.equal((await sana.get('/admin/links/lnk_flyer/qr.svg')).status, 200);
    assert.equal((await sana.get('/admin/links/lnk_spring')).status, 200);
  });

  await t.test('4. /webinar-may -> https://northwind.example (expired); /nothing-here 404 with a link; / -> main site', async () => {
    const r = await visit('/webinar-may');
    assert.equal(r.status, 302);
    assert.equal(r.location, 'https://northwind.example');
    const last = app.db.prepare("SELECT kind, counted FROM clicks WHERE link_id = 'lnk_webinar_may' ORDER BY at DESC, rowid DESC LIMIT 1").get();
    assert.deepEqual({ ...last }, { kind: 'expired', counted: 0 });
    const nf = await visit('/nothing-here');
    assert.equal(nf.status, 404);
    assert.ok(decode(nf.text).includes("This link doesn't exist."));
    assert.match(nf.text, /<a [^>]*href="https:\/\/northwind\.example"/);
    const root = await visit('/');
    assert.equal(root.status, 302);
    assert.equal(root.location, 'https://northwind.example');
  });

  await t.test('5. changing /spring-li destination records old and new URLs; the next click goes to the new one', async () => {
    const csrf = await admin.csrf();
    const oldDest = 'https://northwind.example/pricing?utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a';
    const newDest = 'https://northwind.example/pricing-2027?utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a';
    assert.equal((await visit('/spring-li')).location, oldDest);
    const save = await admin.post('/admin/links/lnk_spring_li', {
      _csrf: csrf, title: 'Spring sale pricing (LinkedIn ads)', slug: 'spring-li', base_url: 'https://northwind.example/pricing-2027',
      utm_source: 'linkedin', utm_medium: 'paid-social', campaign_id: 'cmp_spring_sale_2026', utm_content: 'carousel-a', owner_id: 'usr_maya',
    });
    assert.equal(save.status, 303);
    assert.equal(save.location, '/admin/links/lnk_spring_li');
    const page = decode((await admin.get('/admin/links/lnk_spring_li')).text);
    const row = /<tr data-field="destination_url">([\s\S]*?)<\/tr>/.exec(page);
    assert.ok(row, 'destination change in the history');
    assert.ok(row[1].includes(`<td data-old><code>${oldDest}</code></td>`));
    assert.ok(row[1].includes(`<td data-new><code>${newDest}</code></td>`));
    assert.match(row[1], /Maya Lopez/);
    app.clock.forward(60 * 1000);
    assert.equal((await visit('/spring-li')).location, newDest);
  });

  await t.test('6. no IP address is stored anywhere in the database', async () => {
    // Every row of every table, as text...
    const tables = app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    let dump = '';
    for (const tname of tables) dump += JSON.stringify(app.db.prepare(`SELECT * FROM "${tname}"`).all());
    for (const ip of [VISITOR_IP, '198.51.100.99', '127.0.0.1']) assert.equal(dump.includes(ip), false, `${ip} in a table`);
    // ...and the raw bytes of the database file and its write-ahead log.
    app.db.exec('PRAGMA wal_checkpoint(FULL)');
    for (const f of [dbPath, `${dbPath}-wal`]) {
      if (!fs.existsSync(f)) continue;
      const bytes = fs.readFileSync(f);
      for (const ip of [VISITOR_IP, '198.51.100.99', '127.0.0.1']) assert.equal(bytes.includes(Buffer.from(ip)), false, `${ip} in ${path.basename(f)}`);
    }
    // The clicks really were recorded, with hashes.
    const n = app.db.prepare("SELECT count(*) AS n FROM clicks WHERE visitor_hash GLOB '[0-9a-f]*' AND length(visitor_hash) = 64 AND id NOT LIKE 'clk_seed_%'").get().n;
    assert.equal(n, 7, `recorded ${n}`); // 3 /spring, 1 scan, 1 expired, 2 /spring-li
  });
});

test('HTTP: New/Edit link show a live QR preview for the typed slug', async (t) => {
  const srv = await startServer();
  t.after(srv.close);
  const c = srv.client();
  await c.signInAs('usr_chris');
  const csrf = await c.csrf();
  const r = await c.request('POST', '/admin/links/preview', {
    headers: { 'x-csrf-token': csrf },
    json: { title: 'Trade show', slug: 'Trade-Show', base_url: 'https://northwind.example/events', utm_source: 'print', utm_medium: 'qr', campaign_id: 'cmp_q4_launch' },
  });
  const d = JSON.parse(r.text);
  assert.equal(d.qr, 'https://go.northwind.example/trade-show?qr=1');
  assert.equal(d.qr_url, '/admin/qr.svg?slug=trade-show');
  const svg = await c.get(d.qr_url);
  assert.equal(svg.status, 200);
  const { n, grid } = D.readSvg(svg.text);
  assert.equal(D.decodeMatrix(grid.slice(4, n - 4).map((row) => row.slice(4, n - 4))).text, d.qr);
  assert.equal((await c.get('/admin/qr.png?slug=trade-show')).status, 200);
  assert.equal((await c.get('/admin/qr.svg?slug=no')).status, 400);
  const bad = JSON.parse((await c.request('POST', '/admin/links/preview', { headers: { 'x-csrf-token': csrf }, json: { title: 'x', slug: 'admin' } })).text);
  assert.equal(bad.qr_url, '');
  const edit = await c.get('/admin/links/lnk_flyer/edit');
  assert.match(edit.text, /data-preview-qr src="\/admin\/qr\.svg\?slug=flyer"/);
  assert.match(edit.text, /\/admin\/links\/lnk_flyer\/qr\.png\?download=1/);
  const fresh = await c.get('/admin/links/new');
  assert.match(fresh.text, /data-preview-qr hidden/);
});
