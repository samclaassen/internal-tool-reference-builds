// End-to-end checks over HTTP that follow the Phase 4 acceptance checks in order, on one fresh
// seed loaded on 2026-10-13 (America/New_York), signing in as each person with the switcher.
// The public page is fetched without any cookie, like a private window.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { nyClock } from './helpers.js';

let app;
let base;

before(async () => {
  app = createApp({
    db: openDb(':memory:'), dbFile: ':memory:', clock: nyClock('2026-10-13', 10, 0), dev: true, google: null, secret: 'test-secret',
    deliverAfterCommit: true, mailer: null, cronSecret: 'cron-test-secret',
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(async () => {
  await app.close();
});

const plain = (t) => t.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<noscript>[\s\S]*?<\/noscript>/g, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/\s+/g, ' ');

let ids = null;
function client() {
  let cookie = '';
  async function req(method, path, form) {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(cookie ? { cookie } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [name, value] = pair.split('=');
      if (name === 'cot_session') cookie = value ? `cot_session=${value}` : '';
    }
    const location = res.headers.get('location');
    return { status: res.status, headers: res.headers, text: await res.text(), location, msg: location ? new URL(location, base).searchParams.get('msg') : null };
  }
  return { get: (p) => req('GET', p), post: (p, form = {}) => req('POST', p, form) };
}

async function as(name) {
  const c = client();
  if (!ids) {
    ids = {};
    const page = await c.get('/signin');
    for (const m of page.text.matchAll(/name="person_id" value="([^"]+)">([^<]+)<br>/g)) ids[m[2]] = m[1];
  }
  const r = await c.post('/dev/signin-as', { person_id: ids[name] });
  assert.equal(r.status, 303);
  return c;
}

/** A visitor with no cookie at all (a private window). */
async function visit(path) {
  const res = await fetch(base + path, { redirect: 'manual' });
  return {
    status: res.status,
    text: await res.text(),
    headers: Object.fromEntries(['cache-control', 'x-robots-tag', 'referrer-policy', 'content-type', 'content-security-policy'].map((h) => [h, res.headers.get(h)])),
  };
}

async function boardCards(c, query = '') {
  const r = await c.get(`/${query}`);
  assert.equal(r.status, 200);
  const out = {};
  for (const col of r.text.matchAll(/<section class="col" id="col-(\w+)"[\s\S]*?<\/section>/g)) {
    for (const m of col[0].matchAll(/<li class="pcard" data-project="([^"]+)">([\s\S]*?)<\/li>/g)) {
      out[m[1]] = { stage: col[1], id: /href="\/projects\/([^"]+)"/.exec(m[2])[1] };
    }
  }
  return out;
}

function linkPanel(text) {
  const m = /<section class="card" id="client-link">([\s\S]*?)<\/section>/.exec(text);
  assert.ok(m, 'the project page has a Client link panel');
  return { html: m[1], plain: plain(m[1]), url: (/id="link-url" value="([^"]+)"/.exec(m[1]) || [])[1] || null };
}

function tokenOf(url) {
  return new URL(url).pathname.slice(3);
}

function publicTasks(text) {
  return [...text.matchAll(/<li class="task">([\s\S]*?)<\/li>/g)].map((m) => plain(m[1]).trim());
}

async function moveClock(c, days) {
  const r = await c.post('/dev/clock', { action: 'days', days: String(days) });
  assert.equal(r.status, 303);
}

const P = { nw: 'Northwind · Customer portal', bb: 'Bluebird · Analytics rollout', hs: 'Harbor Studio · Team workspace', ke: 'Kestrel · Support launch' };
const pid = {};
const tokens = {};

test('setup: four seeded projects, no client links', async () => {
  const dana = await as('Dana Ruiz');
  const cards = await boardCards(dana);
  for (const k of Object.keys(P)) pid[k] = cards[P[k]].id;
  const panel = linkPanel((await dana.get(`/projects/${pid.bb}`)).text);
  assert.match(panel.plain, /No client link yet\./);
  assert.match(panel.html, /id="link-create"/);
});

test('check 1: Sam creates a link on Bluebird; a visitor sees only the shared progress', async () => {
  const sam = await as('Sam Okafor');
  const r = await sam.post(`/projects/${pid.bb}/link`);
  assert.equal(r.status, 303);
  assert.equal(r.msg, 'Client link created.');
  const panel = linkPanel((await sam.get(`/projects/${pid.bb}`)).text);
  assert.ok(panel.url, 'the owner sees the link to copy');
  assert.match(panel.html, /id="link-copy"/);
  assert.match(panel.url, /^http:\/\/127\.0\.0\.1:\d+\/p\/[A-Za-z0-9_-]{43}$/);
  assert.match(panel.plain, /Not viewed yet/);
  tokens.bb1 = tokenOf(panel.url);

  const page = await visit(`/p/${tokens.bb1}`);
  assert.equal(page.status, 200);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['x-robots-tag'], 'noindex');
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  const text = plain(page.text);
  assert.match(text, /Copperline/);
  assert.match(text, /Bluebird · Analytics rollout/);
  assert.match(page.text, /<li class="stage-current" data-stage="setup" aria-current="step">/);
  assert.match(text, /2 of 5 done/);
  const tasks = publicTasks(page.text);
  assert.equal(tasks.length, 5);
  assert.deepEqual(tasks, [
    'Confirm success criteria · Dana Done Oct 6',
    'Run kickoff workshop · Maya Done Oct 7',
    'Import client data · Sam Due Oct 10',
    'Train client champions · Maya Due Oct 14',
    'Approve go-live checklist · Dana Due Oct 15',
  ]);
  assert.ok(!text.includes('Verify access and permissions'));
  assert.ok(!text.includes("Waiting on the client's data export"));
  assert.ok(!/[\w.+-]+@[\w-]+\.[\w.]+/.test(page.text), 'no email addresses');
  assert.ok(!page.text.includes('copperline.example'));
  assert.ok(!/overdue/i.test(page.text), 'no overdue labels');
  assert.ok(!/Sign in as|DEVELOPMENT|Northwind|Kestrel|Harbor/.test(page.text), 'no team layout, switcher or other projects');
});

test('check 2: the panel shows "Last viewed"; Jo has no link actions and is refused on the server', async () => {
  const sam = await as('Sam Okafor');
  const panel = linkPanel((await sam.get(`/projects/${pid.bb}`)).text);
  assert.match(panel.plain, /Last viewed Oct 13, 2026, 10:00/);

  const jo = await as('Jo Park');
  const joPage = (await jo.get(`/projects/${pid.bb}`)).text;
  const joPanel = linkPanel(joPage);
  assert.equal(joPanel.url, null);
  assert.ok(!/\/link(\/replace|\/revoke)?"/.test(joPanel.html), 'no create, replace or revoke forms');
  assert.ok(!/link-copy/.test(joPanel.html));
  assert.ok(!joPage.includes(tokens.bb1), 'Jo never sees the token');
  assert.match(joPanel.plain, /The client link is active\./);
  assert.match(joPanel.plain, /Last viewed/);
  for (const action of ['', '/replace', '/revoke']) {
    const r = await jo.post(`/projects/${pid.bb}/link${action}`);
    assert.equal(r.status, 403);
    assert.match(plain(r.text), /Only the project owner or an admin can manage the client link\./);
  }
  assert.equal((await visit(`/p/${tokens.bb1}`)).status, 200, 'the link still works');
});

test('check 3: Sam revokes; the page says not active; a new link works and the old one stays inactive', async () => {
  const sam = await as('Sam Okafor');
  const r = await sam.post(`/projects/${pid.bb}/link/revoke`);
  assert.equal(r.status, 303);
  assert.equal(r.msg, 'Client link revoked.');
  const gone = await visit(`/p/${tokens.bb1}`);
  assert.equal(gone.status, 404);
  assert.match(plain(gone.text), /This link is not active\. Ask your Copperline contact for a new one\./);
  assert.equal(gone.headers['cache-control'], 'no-store');

  assert.equal((await sam.post(`/projects/${pid.bb}/link`)).status, 303);
  tokens.bb2 = tokenOf(linkPanel((await sam.get(`/projects/${pid.bb}`)).text).url);
  assert.notEqual(tokens.bb2, tokens.bb1);
  assert.equal((await visit(`/p/${tokens.bb2}`)).status, 200);
  assert.equal((await visit(`/p/${tokens.bb1}`)).status, 404);

  // Replace: one step, old link inactive at once, one link_created event that says so.
  assert.equal((await sam.post(`/projects/${pid.bb}/link/replace`)).status, 303);
  const page = (await sam.get(`/projects/${pid.bb}`)).text;
  tokens.bb3 = tokenOf(linkPanel(page).url);
  assert.equal((await visit(`/p/${tokens.bb2}`)).status, 404);
  assert.equal((await visit(`/p/${tokens.bb3}`)).status, 200);
  const log = plain(/<section class="card" id="activity">([\s\S]*?)<\/section>/.exec(page)[1]);
  assert.match(log, /Sam Okafor replaced the client link; the old link no longer works\./);
  assert.match(log, /Sam Okafor revoked the client link\./);
  assert.equal(log.match(/Sam Okafor created a client link\./g).length, 2);
  for (const t of [tokens.bb1, tokens.bb2, tokens.bb3]) assert.ok(!log.includes(t), 'tokens never appear in the activity log');
});

test('check 4: Kestrel shows "Live since" and 5 of 5; 27 days later the link is not active and Kestrel leaves the Live column', async () => {
  const dana = await as('Dana Ruiz');
  assert.equal((await dana.post(`/projects/${pid.ke}/link`)).status, 303);
  tokens.ke = tokenOf(linkPanel((await dana.get(`/projects/${pid.ke}`)).text).url);
  const page = await visit(`/p/${tokens.ke}`);
  assert.equal(page.status, 200);
  const text = plain(page.text);
  assert.match(text, /Live since Oct 9/);
  assert.match(text, /5 of 5 done/);
  assert.match(page.text, /data-stage="live" aria-current="step"/);

  await moveClock(dana, 27);
  try {
    const expired = await visit(`/p/${tokens.ke}`);
    assert.equal(expired.status, 404);
    assert.match(plain(expired.text), /This link is not active\. Ask your Copperline contact for a new one\./);
    assert.ok(!(P.ke in await boardCards(dana)), 'Kestrel is hidden from the Live column');
    assert.equal((await boardCards(dana, '?older=1'))[P.ke].stage, 'live');
    const panel = linkPanel((await dana.get(`/projects/${pid.ke}`)).text);
    assert.match(panel.plain, /went live more than 30 days ago, so its client link no longer works/);
    const r = await dana.post(`/projects/${pid.ke}/link/replace`);
    assert.equal(r.status, 409);
    assert.match(plain(r.text), /went live more than 30 days ago; a client link can't be created/);
  } finally {
    await moveClock(dana, -27);
  }
  assert.equal((await visit(`/p/${tokens.ke}`)).status, 200, 'back in range after the clock moves back');
});

test('check 5: Handoffs lists the six seeded handoffs newest first, with filters', async () => {
  const jo = await as('Jo Park');
  const r = await jo.get('/handoffs');
  assert.equal(r.status, 200);
  assert.match(r.text, /href="\/handoffs"[^>]*>Handoffs</);
  const items = [...r.text.matchAll(/<li class="handoff"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => plain(m[1]).trim());
  assert.equal(items.length, 6);
  assert.match(items[0], /^Oct 10, 2026, 17:00 · 3 days ago Harbor Studio · Team workspace Setup → Training Owner: Sam Okafor → Maya Chen Handed off by Sam Okafor/);
  assert.match(items[1], /4 days ago Kestrel · Support launch Training → Live Owner: Maya Chen → Dana Ruiz Handed off by Maya Chen/);
  assert.match(items[2], /6 days ago Bluebird · Analytics rollout Kickoff → Setup Owner: Dana Ruiz → Sam Okafor Handed off by Dana Ruiz/);
  assert.match(items[3], /7 days ago Harbor Studio/);
  assert.match(items[4], /8 days ago Kestrel · Support launch Setup → Training/);
  assert.match(items[5], /^Oct 1, 2026, 17:00 · 12 days ago Kestrel · Support launch Kickoff → Setup Owner: Dana Ruiz → Sam Okafor Handed off by Dana Ruiz/);
  for (const i of items) assert.match(i, /Open project/);

  const count = async (q) => [...(await jo.get(`/handoffs?range=${q}`)).text.matchAll(/<li class="handoff"/g)].length;
  assert.equal(await count('7'), 3);
  assert.equal(await count('30'), 6);
  assert.equal(await count('all'), 6);

  // A new handoff with a note goes to the top.
  const dana = await as('Dana Ruiz');
  const nw = await dana.get(`/projects/${pid.nw}`);
  const kickoff = [...nw.text.matchAll(/<section class="card checklist" id="stage-kickoff">([\s\S]*?)<\/section>/g)][0][1];
  for (const m of kickoff.matchAll(/action="(\/projects\/[^/]+\/tasks\/[^/]+\/complete)"/g)) assert.equal((await dana.post(m[1])).status, 303);
  const ho = await dana.post(`/projects/${pid.nw}/handoff`, { to_owner_id: ids['Sam Okafor'], note: 'Data export arrives Friday', from_stage: 'kickoff' });
  assert.equal(ho.status, 303);
  const top = plain(/<li class="handoff"[^>]*>([\s\S]*?)<\/li>/.exec((await jo.get('/handoffs')).text)[1]);
  assert.match(top, /today Northwind · Customer portal Kickoff → Setup Owner: Dana Ruiz → Sam Okafor Handed off by Dana Ruiz Note: Data export arrives Friday/);
});

test('check 6: Dana exports CSV; Jo has no Export button and is refused on the server', async () => {
  const dana = await as('Dana Ruiz');
  const list = await dana.get('/projects');
  assert.match(list.text, /id="export-csv" href="\/projects\/export\.csv"/);
  const r = await dana.get('/projects/export.csv');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/csv/);
  assert.match(r.headers.get('content-disposition'), /attachment; filename="projects-2026-10-13\.csv"/);
  const lines = r.text.replace(/^﻿/, '').split('\r\n').filter(Boolean);
  const head = lines[0].split(',');
  const rows = lines.slice(1).map((l) => Object.fromEntries(l.split(',').map((v, i) => [head[i], v])));
  assert.equal(rows.length, 4);
  const by = Object.fromEntries(rows.map((x) => [x.client, x]));
  // Northwind moved to Setup in check 5; the Bluebird and Kestrel values are from the seed.
  assert.equal(by.Bluebird.stage, 'setup');
  assert.equal(by.Bluebird.progress_percent, '33');
  assert.equal(by.Bluebird.overdue, '2');
  assert.equal(by.Kestrel.days_to_live, '10');
  assert.equal(by.Kestrel.live_date, '2026-10-09');
  assert.equal(by.Bluebird.days_to_live, '');

  // The export follows the Projects filters.
  const setup = (await dana.get('/projects/export.csv?stage=setup')).text.replace(/^﻿/, '').split('\r\n').filter(Boolean);
  assert.deepEqual(setup.slice(1).map((l) => l.split(',')[0]).sort(), ['Bluebird', 'Northwind']);
  assert.match((await dana.get('/projects?stage=live')).text, /href="\/projects\/export\.csv\?stage=live"/);

  const jo = await as('Jo Park');
  assert.ok(!/export-csv|Export CSV/.test((await jo.get('/projects')).text));
  const refused = await jo.get('/projects/export.csv');
  assert.equal(refused.status, 403);
  assert.match(plain(refused.text), /Admins only\./);
  assert.ok(!refused.text.includes('Bluebird'));
});

test('unknown, revoked, cancelled and expired links all return the same "not active" page', async () => {
  const dana = await as('Dana Ruiz');
  const maya = await as('Maya Chen');
  // Cancelled: Maya (owner) creates a link on Harbor Studio, then Dana cancels the project.
  assert.equal((await maya.post(`/projects/${pid.hs}/link`)).status, 303);
  tokens.hs = tokenOf(linkPanel((await maya.get(`/projects/${pid.hs}`)).text).url);
  assert.equal((await visit(`/p/${tokens.hs}`)).status, 200);
  assert.equal((await dana.post(`/projects/${pid.hs}/cancel`, { reason: 'Client churned' })).status, 303);
  const hsPanel = linkPanel((await maya.get(`/projects/${pid.hs}`)).text);
  assert.match(hsPanel.plain, /This project is cancelled, so its client link no longer works\./);
  assert.equal(hsPanel.url, null);
  assert.equal((await maya.post(`/projects/${pid.hs}/link`)).status, 409);

  const pages = {
    unknown: await visit(`/p/${'A'.repeat(43)}`),
    malformed: await visit('/p/not-a-token!'),
    empty: await visit('/p/'),
    revoked: await visit(`/p/${tokens.bb1}`),
    replaced: await visit(`/p/${tokens.bb2}`),
    cancelled: await visit(`/p/${tokens.hs}`),
  };
  await moveClock(dana, 27);
  try {
    pages.expired = await visit(`/p/${tokens.ke}`);
  } finally {
    await moveClock(dana, -27);
  }
  const ref = pages.unknown;
  assert.equal(ref.status, 404);
  assert.equal(plain(ref.text).trim(), 'Link not active This link is not active. Ask your Copperline contact for a new one.');
  assert.deepEqual(ref.headers, {
    'cache-control': 'no-store',
    'x-robots-tag': 'noindex',
    'referrer-policy': 'no-referrer',
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  for (const [why, pg] of Object.entries(pages)) {
    assert.equal(pg.status, ref.status, why);
    assert.equal(pg.text, ref.text, why);
    assert.deepEqual(pg.headers, ref.headers, why);
  }
  // A working link gets the same headers.
  const ok = await visit(`/p/${tokens.bb3}`);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.headers, ref.headers);
});
