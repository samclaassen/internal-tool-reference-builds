'use strict';
// The Phase 3 acceptance checks, in order, from a fresh reset, over HTTP.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');
const REP = require('../src/reports');

const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// The campaign card for `value`, with its total and the breakdown tables.
function campaignCard(text, value) {
  const m = new RegExp(`<section class="card campaign" id="campaign-${value}"[\\s\\S]*?</section>`).exec(text);
  assert.ok(m, `card for ${value}`);
  const card = m[0];
  const total = Number(/data-campaign-total>([\d,]+)</.exec(card)[1].replace(/,/g, ''));
  const table = (kind) => {
    const t = new RegExp(`data-breakdown="${kind}">([\\s\\S]*?)</table>`).exec(card);
    return t ? [...t[1].matchAll(/<tr data-key="([^"]+)">[\s\S]*?data-total>([\d,]+)</g)].map((x) => [x[1], Number(x[2].replace(/,/g, ''))]) : [];
  };
  return { card, total, source: table('source'), medium: table('medium') };
}

test('HTTP: Phase 3 acceptance checks', async (t) => {
  const srv = await startServer({ trustProxy: true });
  t.after(srv.close);
  const { app } = srv;
  const admin = srv.client();

  await t.test('reset to seed data', async () => {
    assert.equal((await admin.post('/admin/dev/reset', { return_to: '/admin/links' })).status, 303);
    await admin.signInAs('usr_maya');
  });

  await t.test('1. campaign spring-sale-2026 shows 470 clicks: newsletter 342 and linkedin 128; email 342 and paid-social 128', async () => {
    const r = await admin.get('/admin/campaigns');
    assert.equal(r.status, 200);
    const c = campaignCard(r.text, 'spring-sale-2026');
    assert.equal(c.total, 470);
    assert.match(c.card, /<span data-campaign-clicks>470<\/span> clicks/);
    assert.deepEqual(c.source, [['newsletter', 342], ['linkedin', 128]]);
    assert.deepEqual(c.medium, [['email', 342], ['paid-social', 128]]);
    assert.match(c.card, /<tr data-slug="spring">/);
    assert.match(c.card, /<tr data-slug="spring-li">/);
    const q4 = campaignCard(r.text, 'q4-launch');
    assert.equal(q4.total, 79);
    assert.deepEqual(q4.medium, [['qr', 60], ['audio', 19]]);
    assert.equal(campaignCard(r.text, 'webinar-may-2026').total, 0);
    // Other periods.
    const all = await admin.get('/admin/campaigns?period=all');
    assert.equal(campaignCard(all.text, 'webinar-may-2026').total, 88);
    assert.equal(campaignCard(all.text, 'spring-sale-2026').total, 470);
    assert.match(all.text, /<span class="tab current" aria-current="true">All time<\/span>/);
    assert.equal(campaignCard((await admin.get('/admin/campaigns?period=90')).text, 'spring-sale-2026').total, 470);
  });

  await t.test("2. /spring's page shows US 210, GB 61, CA 40, DE 31 and 25 previews left out", async () => {
    const r = await admin.get('/admin/links/lnk_spring');
    assert.equal(r.status, 200);
    const countries = /data-breakdown="country">([\s\S]*?)<\/table>/.exec(r.text)[1];
    const rows = [...countries.matchAll(/<tr data-key="([A-Z]{2})">\s*<td>([^<]+)<\/td>[\s\S]*?data-total>(\d+)</g)].map((x) => [x[1], x[2], Number(x[3])]);
    assert.deepEqual(rows, [['US', 'United States (US)', 210], ['GB', 'United Kingdom (GB)', 61], ['CA', 'Canada (CA)', 40], ['DE', 'Germany (DE)', 31]]);
    assert.match(r.text, /<b data-previews>25<\/b> previews left out of the count/);
    assert.match(r.text, /<b data-period-clicks>342<\/b> clicks · <b data-period-scans>0<\/b> scans/);
    // The daily chart: 30 days by default, 90 on request.
    assert.equal((r.text.match(/<g data-day="/g) || []).length, 30);
    assert.match(r.text, /<span class="tab current" aria-current="true">30 days<\/span>/);
    const sumDays = [...r.text.matchAll(/<g data-day="[^"]+" data-clicks="(\d+)"/g)].reduce((s, x) => s + Number(x[1]), 0);
    assert.equal(sumDays, 342);
    const r90 = await admin.get('/admin/links/lnk_spring?days=90');
    assert.equal((r90.text.match(/<g data-day="/g) || []).length, 90);
    assert.match(r90.text, /<b data-period-clicks>342<\/b>/);
    assert.match(r.text, /data-breakdown="referrer"/);
  });

  await t.test('2b. a new counted click shows on the chart and in the countries; a preview only in the previews', async () => {
    const v = srv.client();
    const go = async (ua, ip, country) => {
      await v.request('GET', '/spring', { headers: { 'user-agent': ua, 'x-forwarded-for': ip, 'cf-ipcountry': country, referer: 'https://www.linkedin.com/feed/' } });
      await app.recorder.idle();
    };
    await go(BROWSER, '203.0.113.10', 'FR');
    await go(BROWSER, '203.0.113.10', 'FR'); // repeat within 30 seconds
    await go('Slackbot-LinkExpanding 1.0', '203.0.113.11', 'FR');
    await go('Googlebot/2.1', '203.0.113.12', 'FR');
    const r = await admin.get('/admin/links/lnk_spring');
    assert.match(r.text, /<b data-period-clicks>343<\/b>/);
    assert.match(r.text, /<tr data-key="FR">\s*<td>France \(FR\)<\/td>[\s\S]*?data-total>1</);
    assert.match(r.text, /<tr data-key="linkedin.com">/);
    assert.match(r.text, /<b data-previews>26<\/b> previews/);
    assert.match(decode(r.text), /Also left out: 1 bot visit, 1 repeat\./);
    const today = REP.dayKey(app.clock.now(), app.db.prepare('SELECT time_zone FROM settings').get().time_zone);
    const g = new RegExp(`<g data-day="${today}" data-clicks="(\\d+)"`).exec(r.text);
    assert.ok(Number(g[1]) >= 1);
    // Reset again so the remaining checks start from the seed, as the build plan asks.
    await admin.post('/admin/dev/reset', { return_to: '/admin/links' });
  });

  await t.test('3. filtering Links by campaign q4-launch shows /flyer and /q4-podcast only', async () => {
    const r = await admin.get('/admin/links?campaign=cmp_q4_launch');
    const slugs = [...r.text.matchAll(/<tr data-slug="([^"]+)">/g)].map((x) => x[1]).sort();
    assert.deepEqual(slugs, ['flyer', 'q4-podcast']);
    // The export links carry the filter.
    assert.match(r.text, /href="\/admin\/exports\/links\.csv\?campaign=cmp_q4_launch"/);
    assert.match(r.text, /<input type="hidden" name="campaign" value="cmp_q4_launch">/);
  });

  await t.test('4a. the links export lists all five links with UTM values, owner and counted clicks and scans', async () => {
    const r = await admin.get('/admin/exports/links.csv');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.match(r.headers.get('content-disposition'), /^attachment; filename="links-\d{4}-\d{2}-\d{2}\.csv"$/);
    const rows = parseCsv(r.text);
    assert.deepEqual(rows[0], ['short link', 'title', 'destination', 'source', 'medium', 'campaign', 'term', 'content', 'owner',
      'created', 'status', 'counted clicks', 'counted scans']);
    const recs = rows.slice(1).map((x) => Object.fromEntries(rows[0].map((h, i) => [h, x[i]])));
    assert.equal(recs.length, 5);
    const by = Object.fromEntries(recs.map((x) => [x['short link'].replace('https://go.northwind.example/', ''), x]));
    const pick = (x) => [x.source, x.medium, x.campaign, x.content, x.owner, x['counted clicks'], x['counted scans']];
    assert.deepEqual(pick(by.spring), ['newsletter', 'email', 'spring-sale-2026', '', 'Maya Lopez', '342', '0']);
    assert.deepEqual(pick(by['spring-li']), ['linkedin', 'paid-social', 'spring-sale-2026', 'carousel-a', 'Maya Lopez', '128', '0']);
    assert.deepEqual(pick(by.flyer), ['print', 'qr', 'q4-launch', '', 'Chris Doyle', '3', '57']);
    assert.deepEqual(pick(by['q4-podcast']), ['podcast', 'audio', 'q4-launch', '', 'Chris Doyle', '19', '0']);
    assert.deepEqual(pick(by['webinar-may']), ['newsletter', 'email', 'webinar-may-2026', '', 'Sana Iqbal', '88', '0']);
    // Filtered export.
    const f = parseCsv((await admin.get('/admin/exports/links.csv?campaign=cmp_q4_launch')).text);
    assert.deepEqual(f.slice(1).map((x) => x[0]).sort(), ['https://go.northwind.example/flyer', 'https://go.northwind.example/q4-podcast']);
  });

  await t.test('4b. the clicks export for the last 30 days has one row per link per day with clicks', async () => {
    const page = await admin.get('/admin/links');
    const from = /<input type="date" name="from" value="([^"]+)"/.exec(page.text)[1];
    const to = /<input type="date" name="to" value="([^"]+)"/.exec(page.text)[1];
    assert.equal(REP.addDays(from, 29), to);
    const r = await admin.get(`/admin/exports/clicks.csv?from=${from}&to=${to}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-disposition'), `attachment; filename="clicks-${from}-to-${to}.csv"`);
    const rows = parseCsv(r.text);
    assert.deepEqual(rows[0], ['date', 'slug', 'counted clicks', 'counted scans', 'previews']);
    const body = rows.slice(1);
    const keys = body.map((x) => `${x[0]}|${x[1]}`);
    assert.equal(new Set(keys).size, keys.length);
    for (const x of body) {
      assert.ok(x[0] >= from && x[0] <= to, x[0]);
      assert.ok(Number(x[2]) + Number(x[3]) + Number(x[4]) > 0);
    }
    const sum = (slug, col) => body.filter((x) => x[1] === slug).reduce((s, x) => s + Number(x[col]), 0);
    assert.deepEqual([sum('spring', 2), sum('spring', 4), sum('spring-li', 2), sum('flyer', 2), sum('flyer', 3), sum('q4-podcast', 2)],
      [342, 25, 128, 3, 57, 19]);
    assert.equal(body.filter((x) => x[1] === 'webinar-may').length, 0);
    // With no dates, it defaults to the same 30 days.
    assert.equal((await admin.get('/admin/exports/clicks.csv')).text, r.text);
    // The Links filters apply.
    const f = parseCsv((await admin.get(`/admin/exports/clicks.csv?from=${from}&to=${to}&campaign=cmp_q4_launch`)).text).slice(1);
    assert.deepEqual([...new Set(f.map((x) => x[1]))].sort(), ['flyer', 'q4-podcast']);
  });
});

test('HTTP: exports and reports permissions and errors', async (t) => {
  const srv = await startServer();
  t.after(srv.close);
  const anon = srv.client();
  for (const p of ['/admin/exports/links.csv', '/admin/exports/clicks.csv', '/admin/campaigns', '/admin/links/lnk_spring']) {
    const r = await anon.get(p);
    assert.equal(r.status, 302, p);
    assert.equal(r.location, '/admin/sign-in');
  }
  // Members see every link and every report (section 4), including exports.
  const sana = srv.client();
  await sana.signInAs('usr_sana');
  assert.equal((await sana.get('/admin/exports/links.csv')).status, 200);
  assert.equal(parseCsv((await sana.get('/admin/exports/links.csv')).text).length, 6);
  assert.equal((await sana.get('/admin/exports/clicks.csv')).status, 200);
  assert.equal((await sana.get('/admin/campaigns')).status, 200);
  const page = await sana.get('/admin/links/lnk_spring');
  assert.equal(page.status, 200);
  assert.match(page.text, /<b data-previews>25<\/b>/);
  // Archive buttons only for the campaign owner (or admins).
  const camp = (await sana.get('/admin/campaigns')).text;
  assert.match(/id="campaign-webinar-may-2026"[\s\S]*?<\/section>/.exec(camp)[0], /Archive/);
  assert.doesNotMatch(/id="campaign-spring-sale-2026"[\s\S]*?<\/section>/.exec(camp)[0], /Archive<\/button>/);
  // Bad ranges show the Links page with a message.
  const bad = await sana.get('/admin/exports/clicks.csv?from=2026-10-20&to=2026-10-01');
  assert.equal(bad.status, 400);
  assert.match(bad.text, /Choose a start date on or before the end date\./);
  assert.match(bad.text, /<details class="exports card" open>/);
  const junk = await sana.get('/admin/exports/clicks.csv?from=yesterday&to=2026-10-01');
  assert.equal(junk.status, 400);
  assert.match(junk.text, /Enter the dates as YYYY-MM-DD\./);
  // HEAD gives the headers without a body.
  const head = await sana.request('HEAD', '/admin/exports/links.csv');
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-type'), 'text/csv; charset=utf-8');
  // Unknown period values fall back to the defaults.
  assert.match((await sana.get('/admin/links/lnk_spring?days=7')).text, /<span class="tab current" aria-current="true">30 days<\/span>/);
});

test('HTTP: a title that looks like a spreadsheet formula is exported as text', async (t) => {
  const srv = await startServer();
  t.after(srv.close);
  const c = srv.client();
  await c.signInAs('usr_chris');
  const csrf = await c.csrf();
  const r = await c.post('/admin/links', {
    _csrf: csrf, title: '=HYPERLINK("https://evil.example","Click, me")', slug: 'formula-test', base_url: 'https://northwind.example/x',
    utm_source: 'print', utm_medium: 'qr', campaign_id: 'cmp_q4_launch',
  });
  assert.equal(r.status, 303);
  const rows = parseCsv((await c.get('/admin/exports/links.csv')).text);
  const row = rows.find((x) => x[0] === 'https://go.northwind.example/formula-test');
  assert.equal(row[1], '\'=HYPERLINK("https://evil.example","Click, me")');
  assert.deepEqual(row.slice(-3), ['active', '0', '0']);
  // The new link has no clicks: it appears in Campaigns with zero and in no clicks-export row.
  const camp = (await c.get('/admin/campaigns')).text;
  assert.match(/id="campaign-q4-launch"[\s\S]*?<\/section>/.exec(camp)[0], /<tr data-slug="formula-test">/);
  assert.doesNotMatch((await c.get('/admin/exports/clicks.csv')).text, /formula-test/);
});
