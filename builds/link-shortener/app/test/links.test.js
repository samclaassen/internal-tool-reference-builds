'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, user } = require('./helpers');
const L = require('../src/links');
const A = require('../src/admin');

const base = {
  title: 'Demo page', base_url: 'https://northwind.example/demo', utm_source: 'linkedin', utm_medium: 'social', campaign_id: 'cmp_q4_launch',
};

test('create a link: destination built, owner is the creator, event written', () => {
  const app = makeApp();
  const chris = user(app, 'usr_chris');
  const r = L.createLink(app, chris, { ...base, base_url: 'https://northwind.example/demo?ref=partner#form', utm_source: 'LinkedIn', utm_medium: 'paid-social',
    campaign_id: 'cmp_spring_sale_2026', utm_content: 'Carousel A' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.link.slug, 'demo-page'); // suggested from the title
  assert.equal(r.link.owner_id, 'usr_chris');
  assert.equal(r.link.status, 'active');
  assert.equal(r.link.destination_url, 'https://northwind.example/demo?ref=partner&utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a#form');
  const ev = app.db.prepare("SELECT * FROM events WHERE type = 'link_created'").get();
  assert.equal(JSON.parse(ev.data).link_id, r.link.id);
});

test('preset fills source, medium and content when blank', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const ev = L.evaluateLink(app, maya, { title: 'Pricing', base_url: 'https://northwind.example/pricing', preset_id: 'pre_newsletter', campaign_id: 'cmp_spring_sale_2026' });
  assert.deepEqual(ev.errors, {});
  assert.equal(ev.destination, 'https://northwind.example/pricing?utm_source=newsletter&utm_medium=email&utm_campaign=spring-sale-2026');
});

test('section 6 refusals: fb source, taken slug, reserved slug, javascript destination', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const r1 = L.createLink(app, maya, { ...base, utm_source: 'fb' });
  assert.equal(r1.errors.utm_source, "fb isn't an allowed source. Allowed: facebook, google, linkedin, newsletter, partner, podcast, print.");
  const r2 = L.createLink(app, maya, { ...base, slug: 'spring' });
  assert.equal(r2.errors.slug, 'go.northwind.example/spring is taken. Try spring-2.');
  const r2b = L.createLink(app, maya, { ...base, slug: 'Spring/' });
  assert.equal(r2b.errors.slug, 'go.northwind.example/spring is taken. Try spring-2.');
  const r3 = L.createLink(app, maya, { ...base, slug: 'admin' });
  assert.equal(r3.errors.slug, 'admin is a reserved word. Choose another slug.');
  const r4 = L.createLink(app, maya, { ...base, base_url: 'javascript:alert(1)' });
  assert.equal(r4.errors.base_url, 'Links must start with http:// or https://.');
  const r5 = L.createLink(app, maya, { ...base, utm_medium: 'banner' });
  assert.match(r5.errors.utm_medium, /^banner isn't an allowed medium\. Allowed: audio, cpc, email, paid-social, qr, referral, social\.$/);
  assert.equal(app.db.prepare('SELECT count(*) n FROM links').get().n, 5);
});

test('UTM warning when the base URL already has UTM tags; stored base URL is clean', () => {
  const app = makeApp();
  const r = L.createLink(app, user(app, 'usr_maya'), { ...base, base_url: 'https://northwind.example/demo?utm_source=twitter&x=1' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, ['This URL already has UTM tags; they will be replaced.']);
  assert.equal(r.link.base_url, 'https://northwind.example/demo?x=1');
  assert.equal(r.link.destination_url, 'https://northwind.example/demo?x=1&utm_source=linkedin&utm_medium=social&utm_campaign=q4-launch');
});

test('R2: 2,000-character limit and allowed destination domains', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const long = L.createLink(app, maya, { ...base, base_url: 'https://northwind.example/' + 'a'.repeat(1950) });
  assert.equal(long.errors.base_url, 'Links can be at most 2,000 characters, including UTM tags.');
  A.updateSettings(app, maya, { short_domain: 'go.northwind.example', main_site_url: 'https://northwind.example', expired_fallback_url: 'https://northwind.example',
    allowed_destination_domains: 'northwind.example', time_zone: 'America/New_York' });
  const other = L.createLink(app, maya, { ...base, base_url: 'https://elsewhere.example/x' });
  assert.equal(other.errors.base_url, 'Links must point to an allowed domain: northwind.example.');
  const sub = L.createLink(app, maya, { ...base, base_url: 'https://docs.northwind.example/x' });
  assert.equal(sub.ok, true);
});

test('missing required fields are reported', () => {
  const app = makeApp();
  const r = L.createLink(app, user(app, 'usr_maya'), {});
  assert.deepEqual(Object.keys(r.errors).sort(), ['base_url', 'campaign_id', 'slug', 'title', 'utm_medium', 'utm_source']);
});

test('R1: slug of /spring is permanent (counted clicks); slug of a new link can change', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const spring = app.db.prepare("SELECT * FROM links WHERE slug = 'spring'").get();
  const r = L.updateLink(app, maya, spring.id, { ...spring, slug: 'spring-sale' });
  assert.equal(r.ok, false);
  assert.match(r.errors.slug, /permanent/);
  const created = L.createLink(app, maya, { ...base, slug: 'temp-link' });
  const r2 = L.updateLink(app, maya, created.link.id, { ...created.link, slug: 'better-link' });
  assert.equal(r2.ok, true, JSON.stringify(r2.errors));
  assert.equal(r2.link.slug, 'better-link');
  const ch = app.db.prepare("SELECT * FROM link_changes WHERE link_id = ? AND field = 'slug'").get(created.link.id);
  assert.equal(ch.old_value, 'temp-link');
  assert.equal(ch.new_value, 'better-link');
});

test('R1: a link with only previews or bot hits still lets its slug change', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const c = L.createLink(app, maya, { ...base, slug: 'preview-only' });
  app.db.prepare("INSERT INTO clicks (id, link_id, at, kind, counted, country, referrer_domain, visitor_hash) VALUES ('k1', ?, ?, 'preview', 0, '', '', 'h')")
    .run(c.link.id, app.clock.nowIso());
  assert.equal(L.updateLink(app, maya, c.link.id, { ...c.link, slug: 'preview-only-2' }).ok, true);
});

test('R8: Chris can edit /flyer but not /spring; admins can edit any link', () => {
  const app = makeApp();
  const chris = user(app, 'usr_chris');
  const maya = user(app, 'usr_maya');
  const flyer = app.db.prepare("SELECT * FROM links WHERE slug = 'flyer'").get();
  const spring = app.db.prepare("SELECT * FROM links WHERE slug = 'spring'").get();
  const ok = L.updateLink(app, chris, flyer.id, { ...flyer, title: 'Q4 flyer (v2)' });
  assert.equal(ok.ok, true);
  assert.throws(() => L.updateLink(app, chris, spring.id, { ...spring, title: 'hijack' }), (e) => e.status === 403);
  assert.equal(app.db.prepare('SELECT title FROM links WHERE id = ?').get(spring.id).title, 'Spring sale pricing (newsletter)');
  assert.equal(L.updateLink(app, maya, flyer.id, { ...flyer, title: 'Admin edit' }).ok, true);
});

test('R8: members cannot reassign owners; admins can reassign to an active user', () => {
  const app = makeApp();
  const chris = user(app, 'usr_chris');
  const maya = user(app, 'usr_maya');
  const flyer = app.db.prepare("SELECT * FROM links WHERE slug = 'flyer'").get();
  const r = L.updateLink(app, chris, flyer.id, { ...flyer, owner_id: 'usr_sana' });
  assert.equal(r.errors.owner_id, 'Only admins can change who owns a link.');
  const r2 = L.updateLink(app, maya, flyer.id, { ...flyer, owner_id: 'usr_sana' });
  assert.equal(r2.ok, true);
  assert.equal(r2.link.owner_id, 'usr_sana');
  // Edge case: deactivated owner -> link stays, admin reassigns.
  A.updateUser(app, maya, 'usr_sana', { name: 'Sana Iqbal', email: 'sana@northwind.example', role: 'member' });
  assert.equal(app.db.prepare("SELECT count(*) n FROM links WHERE owner_id = 'usr_sana'").get().n, 2);
  const r3 = L.updateLink(app, maya, flyer.id, { ...r2.link, owner_id: 'usr_chris' });
  assert.equal(r3.ok, true);
  const r4 = L.updateLink(app, maya, flyer.id, { ...r3.link, owner_id: 'usr_sana' });
  assert.equal(r4.errors.owner_id, 'Choose an active user as the owner.');
});

test('every changed field writes a LinkChange; unchanged saves write nothing', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const li = app.db.prepare("SELECT * FROM links WHERE slug = 'spring-li'").get();
  const same = L.updateLink(app, maya, li.id, { ...li });
  assert.equal(same.ok, true);
  assert.deepEqual(same.changed, []);
  const r = L.updateLink(app, maya, li.id, { ...li, base_url: 'https://northwind.example/pricing-2026' });
  assert.deepEqual(r.changed.sort(), ['base_url', 'destination_url']);
  const ch = app.db.prepare("SELECT * FROM link_changes WHERE link_id = ? AND field = 'destination_url'").get(li.id);
  assert.equal(ch.old_value, li.destination_url);
  assert.equal(ch.new_value, 'https://northwind.example/pricing-2026?utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a');
  assert.throws(() => app.db.prepare('DELETE FROM link_changes').run(), /append-only/);
  assert.throws(() => app.db.prepare("UPDATE clicks SET counted = 0").run(), /append-only/);
  assert.throws(() => app.db.prepare('DELETE FROM events').run(), /append-only/);
});

test('edge cases: deactivated source and archived campaign stay on existing links but are refused for new ones', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const podcast = app.db.prepare("SELECT id FROM utm_values WHERE kind = 'source' AND value = 'podcast'").get();
  A.setUtmValueActive(app, maya, podcast.id, false);
  A.setCampaignArchived(app, maya, 'cmp_q4_launch', true);
  const q4 = app.db.prepare("SELECT * FROM links WHERE slug = 'q4-podcast'").get();
  const keep = L.updateLink(app, maya, q4.id, { ...q4, title: 'Q4 podcast (renamed)' });
  assert.equal(keep.ok, true, JSON.stringify(keep.errors));
  const fresh = L.createLink(app, maya, { ...base, utm_source: 'podcast' });
  assert.equal(fresh.errors.utm_source, "podcast isn't an allowed source. Allowed: facebook, google, linkedin, newsletter, partner, print.");
  assert.equal(fresh.errors.campaign_id, 'q4-launch is archived. Choose another campaign.');
});

test('expiry must be in the future and is read in the team time zone', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const past = L.createLink(app, maya, { ...base, expires_at: '2020-01-01T09:00' });
  assert.equal(past.errors.expires_at, 'Choose an expiry in the future.');
  const bad = L.createLink(app, maya, { ...base, expires_at: 'soon' });
  assert.equal(bad.errors.expires_at, 'Enter the expiry as a date and time.');
  const ok = L.createLink(app, maya, { ...base, expires_at: '2099-07-01T12:00' });
  assert.equal(ok.link.expires_at, '2099-07-01T16:00:00.000Z');
  // The expired seed link can still be edited without touching its (past) expiry.
  const web = app.db.prepare("SELECT * FROM links WHERE slug = 'webinar-may'").get();
  const { toLocalInput } = require('../src/time');
  const r = L.updateLink(app, maya, web.id, { ...web, notes: 'kept for history', expires_at: toLocalInput(web.expires_at, 'America/New_York') });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('edge case: same slug at the same moment - one succeeds, the other is told it is taken', () => {
  const app = makeApp();
  const chris = user(app, 'usr_chris');
  // Chris's request passes validation, then another request inserts the same
  // slug just before Chris's insert runs (simulated by hooking BEGIN).
  const realExec = app.db.exec.bind(app.db);
  let raced = false;
  app.db.exec = (sql) => {
    if (!raced && sql === 'BEGIN IMMEDIATE') {
      raced = true;
      app.db.prepare(`INSERT INTO links (id, slug, title, base_url, utm_source, utm_medium, campaign_id, destination_url, owner_id, created_at)
        VALUES ('lnk_other', 'race-slug', 'Other', 'https://northwind.example/', 'print', 'qr', 'cmp_q4_launch', 'https://northwind.example/', 'usr_maya', ?)`).run(app.clock.nowIso());
    }
    return realExec(sql);
  };
  const r = L.createLink(app, chris, { ...base, slug: 'race-slug' });
  app.db.exec = realExec;
  assert.equal(raced, true);
  assert.equal(r.ok, false);
  assert.equal(r.errors.slug, 'go.northwind.example/race-slug is taken. Try race-slug-2.');
  assert.equal(app.db.prepare("SELECT owner_id FROM links WHERE slug = 'race-slug'").get().owner_id, 'usr_maya');
});

test('Links list: search and filters', () => {
  const app = makeApp();
  const slugs = (f) => L.listLinks(app, f).map((r) => r.slug).sort();
  assert.deepEqual(slugs({ q: 'pricing' }), ['spring', 'spring-li']);
  assert.deepEqual(slugs({ q: 'FLY' }), ['flyer']);
  assert.deepEqual(slugs({ q: 'webinars/may' }), ['webinar-may']);
  assert.deepEqual(slugs({ campaign: 'cmp_q4_launch' }), ['flyer', 'q4-podcast']);
  assert.deepEqual(slugs({ owner: 'usr_maya' }), ['spring', 'spring-li']);
  assert.deepEqual(slugs({ source: 'newsletter' }), ['spring', 'webinar-may']);
  assert.deepEqual(slugs({ medium: 'qr' }), ['flyer']);
  assert.deepEqual(slugs({ status: 'expired' }), ['webinar-may']);
  assert.deepEqual(slugs({ q: '100%_' }), []);
});
