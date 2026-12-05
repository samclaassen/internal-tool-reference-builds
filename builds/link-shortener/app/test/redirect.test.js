'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const P = require('../src/redirect');
const L = require('../src/links');
const { makeApp, user, startServer } = require('./helpers');

const SPRING_DEST = 'https://northwind.example/pricing?utm_source=newsletter&utm_medium=email&utm_campaign=spring-sale-2026';
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

const lastClick = (app, linkId) => app.db.prepare('SELECT * FROM clicks WHERE link_id = ? ORDER BY at DESC, rowid DESC LIMIT 1').get(linkId);
const count = (app, linkId, where = '1 = 1') => app.db.prepare(`SELECT count(*) AS n FROM clicks WHERE link_id = ? AND ${where}`).get(linkId).n;
const counted = (app, linkId, kind) => count(app, linkId, `counted = 1 AND kind = '${kind}'`);

// ---- Pure helpers ----------------------------------------------------------------

test('classifyAgent: link previews first, then other crawlers; no user agent is a person', () => {
  for (const ua of ['Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)', 'Twitterbot/1.0', 'LinkedInBot/1.0',
    'facebookexternalhit/1.1', 'WhatsApp/2.23', 'Mozilla/5.0 (compatible; Discordbot/2.0)', 'TelegramBot (like TwitterBot)',
    'Mozilla/5.0 (Applebot/0.1)', 'SLACKBOT']) {
    assert.equal(P.classifyAgent(ua), 'preview', ua);
  }
  for (const ua of ['Googlebot/2.1', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'SomeCrawler/1.0', 'acme-spider', 'curl-BOT']) {
    assert.equal(P.classifyAgent(ua), 'bot', ua);
  }
  assert.equal(P.classifyAgent(BROWSER), 'person');
  assert.equal(P.classifyAgent(''), 'person');
  assert.equal(P.classifyAgent(undefined), 'person');
});

test('slugFromPath: case and trailing slash ignored; anything else is not a slug', () => {
  assert.equal(P.slugFromPath('/Spring/'), 'spring');
  assert.equal(P.slugFromPath('/SPRING'), 'spring');
  assert.equal(P.slugFromPath('/spring//'), 'spring');
  assert.equal(P.slugFromPath('/%53pring'), 'spring');
  assert.equal(P.slugFromPath('/a/b'), null);
  assert.equal(P.slugFromPath('/robots.txt'), null);
  assert.equal(P.slugFromPath('/%E0%A4%A'), null);
  assert.equal(P.slugFromPath('/' + 'a'.repeat(51)), null);
});

test('R7 visitor hash: SHA-256 with a daily salt; same day matches, a new day does not', () => {
  const h = P.createVisitorHasher();
  const tz = 'America/New_York';
  const a = h.hash('203.0.113.7', BROWSER, '2026-10-15T13:00:00.000Z', tz);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(h.hash('203.0.113.7', BROWSER, '2026-10-15T20:00:00.000Z', tz), a, 'same team day');
  assert.notEqual(h.hash('203.0.113.8', BROWSER, '2026-10-15T20:00:00.000Z', tz), a, 'different IP');
  assert.notEqual(h.hash('203.0.113.7', 'Other/1.0', '2026-10-15T20:00:00.000Z', tz), a, 'different user agent');
  // Without the salt you can't reproduce it.
  assert.notEqual(crypto.createHash('sha256').update(`203.0.113.7${BROWSER}`).digest('hex'), a);
  assert.notEqual(crypto.createHash('sha256').update(`203.0.113.7\n${BROWSER}`).digest('hex'), a);
  // Next day in team time (Oct 16, 00:30 New York): the salt is replaced.
  const b = h.hash('203.0.113.7', BROWSER, '2026-10-16T04:30:00.000Z', tz);
  assert.notEqual(b, a);
  assert.equal(h.day(), '2026-10-16');
  // Going back to the old day does not bring the old salt back.
  assert.notEqual(h.hash('203.0.113.7', BROWSER, '2026-10-15T20:00:00.000Z', tz), a);
});

test('country and referrer helpers', () => {
  const req = (headers) => ({ headers, socket: { remoteAddress: '::ffff:10.0.0.1' } });
  const H = P.DEFAULT_COUNTRY_HEADERS;
  assert.equal(P.countryFrom(req({ 'cf-ipcountry': 'gb' }), H), 'GB');
  assert.equal(P.countryFrom(req({ 'x-vercel-ip-country': 'US' }), H), 'US');
  assert.equal(P.countryFrom(req({ 'cf-ipcountry': 'XX' }), H), '');
  assert.equal(P.countryFrom(req({ 'cf-ipcountry': 'T1' }), H), '');
  assert.equal(P.countryFrom(req({}), H), '');
  assert.equal(P.referrerDomain(req({ referer: 'https://www.LinkedIn.com/feed/' })), 'linkedin.com');
  assert.equal(P.referrerDomain(req({ referer: 'android-app://com.slack' })), '');
  assert.equal(P.referrerDomain(req({ referer: 'not a url' })), '');
  assert.equal(P.clientIp(req({ 'x-forwarded-for': '203.0.113.9, 10.0.0.2' }), false), '10.0.0.1');
  assert.equal(P.clientIp(req({ 'x-forwarded-for': '203.0.113.9, 10.0.0.2' }), true), '203.0.113.9');
});

test('the redirect is one indexed lookup, and the repeat check uses an index', () => {
  const app = makeApp();
  const plan = (sql, ...args) => app.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail).join(' | ');
  assert.match(plan('SELECT id, destination_url, status, expires_at FROM links WHERE slug = ?', 'spring'), /SEARCH links USING INDEX/);
  assert.match(plan(`SELECT 1 FROM clicks WHERE link_id = ? AND visitor_hash = ? AND counted = 1 AND kind IN ('click', 'scan') AND at > ? AND at <= ?`,
    'x', 'y', 'z', 'w'), /USING INDEX clicks_repeat/);
});

test('the click is written after the response, not before', async () => {
  const app = makeApp();
  const before = count(app, 'lnk_spring');
  const headers = {};
  let ended = false;
  const res = {
    statusCode: 0, headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; }, getHeader(k) { return headers[k.toLowerCase()]; },
    end() { ended = true; },
  };
  app.handler({ method: 'GET', url: '/spring', headers: { 'user-agent': BROWSER }, socket: { remoteAddress: '203.0.113.5' } }, res);
  assert.equal(ended, true);
  assert.equal(res.statusCode, 302);
  assert.equal(headers.location, SPRING_DEST);
  assert.equal(count(app, 'lnk_spring'), before, 'nothing written yet when the response ends');
  await app.recorder.idle();
  assert.equal(count(app, 'lnk_spring'), before + 1);
});

// ---- Section 7 over HTTP ------------------------------------------------------------

test('HTTP: section 7 redirects and counting', async (t) => {
  const srv = await startServer({ trustProxy: true });
  t.after(srv.close);
  const { app } = srv;
  const c = srv.client();
  const hit = async (path, { ip = '203.0.113.10', ua = BROWSER, method = 'GET', headers = {} } = {}) => {
    const h = { 'x-forwarded-for': ip, ...headers };
    if (ua != null) h['user-agent'] = ua;
    const r = await c.request(method, path, { headers: h });
    await app.recorder.idle();
    return r;
  };

  await t.test('/spring: 302 to the destination, counted click; no cookies, not cacheable', async () => {
    const before = counted(app, 'lnk_spring', 'click');
    const r = await hit('/spring', { headers: { referer: 'https://www.linkedin.com/feed/', 'cf-ipcountry': 'GB' } });
    assert.equal(r.status, 302);
    assert.equal(r.location, SPRING_DEST);
    assert.equal(r.headers.get('set-cookie'), null);
    assert.match(r.headers.get('cache-control'), /no-store/);
    assert.equal(counted(app, 'lnk_spring', 'click'), before + 1);
    const k = lastClick(app, 'lnk_spring');
    assert.equal(k.kind, 'click');
    assert.equal(k.counted, 1);
    assert.equal(k.country, 'GB');
    assert.equal(k.referrer_domain, 'linkedin.com');
    assert.match(k.visitor_hash, /^[0-9a-f]{64}$/);
  });

  await t.test('same visitor within 30 seconds: still 302, not counted; after 30 seconds counted again', async () => {
    const before = counted(app, 'lnk_spring', 'click');
    const r = await hit('/spring');
    assert.equal(r.status, 302);
    assert.equal(lastClick(app, 'lnk_spring').counted, 0);
    assert.equal(lastClick(app, 'lnk_spring').kind, 'click');
    assert.equal(counted(app, 'lnk_spring', 'click'), before);
    // A different visitor is counted.
    await hit('/spring', { ip: '203.0.113.11' });
    assert.equal(counted(app, 'lnk_spring', 'click'), before + 1);
    // 31 seconds later the first visitor counts again.
    app.clock.forward(31 * 1000);
    await hit('/spring');
    assert.equal(counted(app, 'lnk_spring', 'click'), before + 2);
  });

  await t.test('a repeat is measured from the last counted click or scan, on the same link only', async () => {
    app.clock.forward(60 * 1000);
    const ip = '198.51.100.40';
    await hit('/flyer?qr=1', { ip });
    assert.deepEqual([lastClick(app, 'lnk_flyer').kind, lastClick(app, 'lnk_flyer').counted], ['scan', 1]);
    await hit('/flyer', { ip }); // tapping the printed link right after scanning: a repeat
    assert.deepEqual([lastClick(app, 'lnk_flyer').kind, lastClick(app, 'lnk_flyer').counted], ['click', 0]);
    await hit('/spring-li', { ip }); // another link: counted
    assert.equal(lastClick(app, 'lnk_spring_li').counted, 1);
  });

  await t.test('link previews and other crawlers: 302, recorded, not counted', async () => {
    app.clock.forward(60 * 1000);
    const before = counted(app, 'lnk_spring', 'click');
    let r = await hit('/spring', { ua: 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)' });
    assert.equal(r.status, 302);
    assert.equal(r.location, SPRING_DEST);
    assert.deepEqual([lastClick(app, 'lnk_spring').kind, lastClick(app, 'lnk_spring').counted], ['preview', 0]);
    r = await hit('/spring', { ua: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' });
    assert.equal(r.status, 302);
    assert.deepEqual([lastClick(app, 'lnk_spring').kind, lastClick(app, 'lnk_spring').counted], ['bot', 0]);
    // A preview of the QR address is still a preview, not a scan.
    await hit('/flyer?qr=1', { ua: 'WhatsApp/2.23.20.0' });
    assert.equal(lastClick(app, 'lnk_flyer').kind, 'preview');
    assert.equal(counted(app, 'lnk_spring', 'click'), before);
  });

  await t.test('no user agent: counted as a click', async () => {
    app.clock.forward(60 * 1000);
    const r = await hit('/spring', { ua: null, ip: '192.0.2.77' });
    assert.equal(r.status, 302);
    assert.deepEqual([lastClick(app, 'lnk_spring').kind, lastClick(app, 'lnk_spring').counted], ['click', 1]);
  });

  await t.test('/flyer?qr=1: 302 to the destination without qr=1, counted scan', async () => {
    app.clock.forward(60 * 1000);
    const before = counted(app, 'lnk_flyer', 'scan');
    const r = await hit('/flyer?qr=1', { ip: '192.0.2.88' });
    assert.equal(r.status, 302);
    assert.equal(r.location, 'https://northwind.example/demo?utm_source=print&utm_medium=qr&utm_campaign=q4-launch');
    assert.doesNotMatch(r.location, /qr=1/);
    assert.equal(counted(app, 'lnk_flyer', 'scan'), before + 1);
  });

  await t.test('slugs match without regard to case or a trailing slash', async () => {
    app.clock.forward(60 * 1000);
    for (const p of ['/Spring/', '/SPRING', '/spring/']) {
      const r = await hit(p, { ip: `192.0.2.${p.length}` });
      assert.equal(r.status, 302, p);
      assert.equal(r.location, SPRING_DEST, p);
    }
  });

  await t.test('/webinar-may (expired): 302 to the expired fallback, recorded as expired', async () => {
    const before = count(app, 'lnk_webinar_may');
    const r = await hit('/webinar-may');
    assert.equal(r.status, 302);
    assert.equal(r.location, 'https://northwind.example');
    assert.equal(count(app, 'lnk_webinar_may'), before + 1);
    assert.deepEqual([lastClick(app, 'lnk_webinar_may').kind, lastClick(app, 'lnk_webinar_may').counted], ['expired', 0]);
  });

  await t.test('unknown and archived links: the 404 page, nothing recorded', async () => {
    const total = app.db.prepare('SELECT count(*) AS n FROM clicks').get().n;
    let r = await hit('/nothing-here');
    assert.equal(r.status, 404);
    assert.match(r.text, /This link doesn(&#39;|')t exist\./);
    assert.match(r.text, /href="https:\/\/northwind\.example"/);
    assert.equal(r.headers.get('set-cookie'), null);
    for (const p of ['/admin-x/y', '/robots.txt', '/qr', '/%zz']) assert.equal((await hit(p)).status, 404, p);
    app.db.prepare("UPDATE links SET status = 'archived' WHERE id = 'lnk_spring_li'").run();
    r = await hit('/spring-li');
    assert.equal(r.status, 404);
    assert.match(r.text, /This link doesn(&#39;|')t exist\./);
    app.db.prepare("UPDATE links SET status = 'active' WHERE id = 'lnk_spring_li'").run();
    assert.equal(app.db.prepare('SELECT count(*) AS n FROM clicks').get().n, total);
  });

  await t.test('/ redirects to the main site, nothing recorded', async () => {
    const total = app.db.prepare('SELECT count(*) AS n FROM clicks').get().n;
    const r = await hit('/');
    assert.equal(r.status, 302);
    assert.equal(r.location, 'https://northwind.example');
    assert.equal(app.db.prepare('SELECT count(*) AS n FROM clicks').get().n, total);
  });

  await t.test('HEAD: same status, no body, nothing recorded; other methods are refused', async () => {
    const total = app.db.prepare('SELECT count(*) AS n FROM clicks').get().n;
    app.clock.forward(60 * 1000);
    let r = await hit('/spring', { method: 'HEAD' });
    assert.equal(r.status, 302);
    assert.equal(r.location, SPRING_DEST);
    r = await hit('/flyer?qr=1', { method: 'HEAD' });
    assert.equal(r.status, 302);
    r = await hit('/webinar-may', { method: 'HEAD' });
    assert.equal(r.status, 302);
    r = await hit('/nothing-here', { method: 'HEAD' });
    assert.equal(r.status, 404);
    r = await hit('/', { method: 'HEAD' });
    assert.equal(r.status, 302);
    const raw = await fetch(`${srv.base}/nothing-here`, { method: 'HEAD' });
    assert.equal((await raw.arrayBuffer()).byteLength, 0);
    assert.equal(app.db.prepare('SELECT count(*) AS n FROM clicks').get().n, total);
    r = await hit('/spring', { method: 'POST' });
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('allow'), 'GET, HEAD');
  });

  await t.test('a session cookie sent to a public path is ignored and nothing is set', async () => {
    const admin = srv.client();
    await admin.signInAs('usr_maya');
    const r = await admin.request('GET', '/spring', { headers: { 'user-agent': BROWSER } });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('set-cookie'), null);
    assert.equal(r.headers.get('x-frame-options'), null);
    await app.recorder.idle();
  });
});

// ---- R4 and R5 -------------------------------------------------------------------

test('R4: a destination change is recorded with old and new values and the next click uses it', async (t) => {
  const srv = await startServer();
  t.after(srv.close);
  const { app } = srv;
  const maya = user(app, 'usr_maya');
  const link = L.getLink(app.db, 'lnk_spring_li');
  const oldDest = link.destination_url;
  for (let i = 1; i <= 3; i++) {
    const r = L.updateLink(app, maya, link.id, {
      title: link.title, slug: link.slug, base_url: `https://northwind.example/pricing-v${i}`, utm_source: link.utm_source, utm_medium: link.utm_medium,
      campaign_id: link.campaign_id, utm_content: link.utm_content, owner_id: link.owner_id,
    });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    const res = await fetch(`${srv.base}/spring-li`, { redirect: 'manual' });
    assert.equal(res.headers.get('location'), `https://northwind.example/pricing-v${i}?utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a`);
  }
  await app.recorder.idle();
  const changes = L.listChanges(app.db, link.id).filter((c) => c.field === 'destination_url');
  assert.equal(changes.length, 3, 'no limit on changes');
  assert.equal(changes[0].old_value, oldDest);
  assert.equal(changes[0].new_value, changes[1].old_value);
  assert.equal(changes[2].new_value, L.getLink(app.db, link.id).destination_url);
  assert.equal(changes[0].user_name, 'Maya Lopez');
});

test('R5: at expires_at the link becomes expired and redirects to the fallback', async (t) => {
  const srv = await startServer();
  t.after(srv.close);
  const { app } = srv;
  const go = async () => {
    const r = await fetch(`${srv.base}/q4-podcast`, { redirect: 'manual', headers: { 'user-agent': BROWSER } });
    await app.recorder.idle();
    return r.headers.get('location');
  };
  assert.equal(await go(), 'https://northwind.example/launch?utm_source=podcast&utm_medium=audio&utm_campaign=q4-launch');
  assert.equal(lastClick(app, 'lnk_q4_podcast').kind, 'click');
  // Seed: expires 3 days after the seed time. One minute before: still active.
  app.clock.forward(3 * 24 * 3600 * 1000 - 60 * 1000);
  assert.match(await go(), /\/launch\?/);
  assert.equal(L.getLink(app.db, 'lnk_q4_podcast').status, 'active');
  app.clock.forward(2 * 60 * 1000);
  assert.equal(await go(), 'https://northwind.example');
  assert.deepEqual([lastClick(app, 'lnk_q4_podcast').kind, lastClick(app, 'lnk_q4_podcast').counted], ['expired', 0]);
  assert.equal(L.getLink(app.db, 'lnk_q4_podcast').status, 'expired');
  const ev = app.db.prepare("SELECT * FROM events WHERE type = 'link_expired'").all();
  assert.equal(ev.length, 1);
  assert.equal(JSON.parse(ev[0].data).link_id, 'lnk_q4_podcast');
  assert.equal(ev[0].actor, 'system');
  // The fallback follows Settings.
  app.db.prepare("UPDATE settings SET expired_fallback_url = 'https://northwind.example/expired'").run();
  assert.equal(await go(), 'https://northwind.example/expired');
});

test('R5: the screens expire due links too (no click needed), once', () => {
  const app = makeApp();
  app.clock.forward(3 * 24 * 3600 * 1000 + 1000);
  assert.equal(P.expireDueLinks(app), 1);
  assert.equal(P.expireDueLinks(app), 0);
  assert.equal(L.getLink(app.db, 'lnk_q4_podcast').status, 'expired');
  const rows = L.listLinks(app, { status: 'expired' }).map((r) => r.slug).sort();
  assert.deepEqual(rows, ['q4-podcast', 'webinar-may']);
});

test('R5 on edit: a later expiry (or none) reactivates an expired link, with a history row', async (t) => {
  const srv = await startServer();
  t.after(srv.close);
  const { app } = srv;
  const sana = user(app, 'usr_sana');
  const link = L.getLink(app.db, 'lnk_webinar_may');
  const input = {
    title: link.title, slug: link.slug, base_url: link.base_url, utm_source: link.utm_source, utm_medium: link.utm_medium,
    campaign_id: link.campaign_id, owner_id: link.owner_id,
  };
  // Unchanged past expiry: stays expired.
  let r = L.updateLink(app, sana, link.id, { ...input, expires_at: link.expires_at, notes: 'kept for the archive' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(L.getLink(app.db, link.id).status, 'expired');
  // A future expiry: active again.
  const future = new Date(app.clock.now().getTime() + 10 * 24 * 3600 * 1000).toISOString();
  r = L.updateLink(app, sana, link.id, { ...input, expires_at: future });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(L.getLink(app.db, link.id).status, 'active');
  const st = L.listChanges(app.db, link.id).find((c) => c.field === 'status');
  assert.deepEqual([st.old_value, st.new_value, st.user_id], ['expired', 'active', 'usr_sana']);
  const res = await fetch(`${srv.base}/webinar-may`, { redirect: 'manual' });
  assert.equal(res.headers.get('location'), link.destination_url);
  await app.recorder.idle();
});
