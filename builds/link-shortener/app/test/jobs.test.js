'use strict';
// Phase 4 unit tests: the daily job (section 10), the R4 QR confirmation and
// R8 archiving.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, user } = require('./helpers');
const { resetToSeed, TEAM_TZ } = require('../src/seed');
const JOBS = require('../src/jobs');
const L = require('../src/links');
const { queueEmail } = require('../src/store');
const { zonedToUtc, tzParts, DAY_MS } = require('../src/time');
const { dayKey, addDays } = require('../src/reports');

const TZ = TEAM_TZ;
const at = (y, m, d, h, mi = 0) => zonedToUtc(y, m, d, h, mi, TZ);
const emails = (app, kind) => app.db.prepare('SELECT * FROM notifications WHERE kind = ? ORDER BY rowid').all(kind);

// Seeded on the spec's example day, Thu Oct 15, 2026 (clock 09:00 team time).
const SPEC_DAY = new Date('2026-10-15T16:00:00Z');
function freshApp() {
  const app = makeApp();
  const seedNow = resetToSeed(app, SPEC_DAY);
  return { app, seedNow };
}

// 08:00 team time on the first Monday after `date`.
function nextMondayAt8(date) {
  const idx = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(tzParts(date, TZ).weekday);
  const key = addDays(dayKey(date, TZ), 7 - idx);
  const [y, m, d] = key.split('-').map(Number);
  return at(y, m, d, 8);
}

test('digestWindow: due from Monday 08:00 to Tuesday 08:00 team time, covering the previous Monday to Sunday', () => {
  // The spec's example week: seed day Thu Oct 15, 2026; next Monday Oct 19.
  assert.equal(JOBS.digestWindow(at(2026, 10, 15, 9), TZ), null, 'Thursday: not due');
  assert.equal(JOBS.digestWindow(at(2026, 10, 19, 7, 59), TZ), null, 'Monday 07:59: not yet');
  const w = JOBS.digestWindow(at(2026, 10, 19, 8), TZ);
  assert.equal(w.from, '2026-10-12');
  assert.equal(w.to, '2026-10-18');
  assert.equal(w.since, at(2026, 10, 12, 0).toISOString());
  assert.equal(w.until, at(2026, 10, 19, 0).toISOString());
  assert.equal(JOBS.digestWindow(at(2026, 10, 19, 23, 59), TZ).from, '2026-10-12', 'later on Monday');
  assert.equal(JOBS.digestWindow(at(2026, 10, 20, 7, 59), TZ).from, '2026-10-12', 'Tuesday before 08:00 (a once-a-day job that runs early)');
  assert.equal(JOBS.digestWindow(at(2026, 10, 20, 8), TZ), null, 'Tuesday 08:00: closed');
  assert.equal(JOBS.digestWindow(at(2026, 10, 18, 23, 59), TZ), null, 'Sunday');
  // The week DST ends (Sun Nov 1, 2026): the window is 7 days and one hour long.
  const dst = JOBS.digestWindow(at(2026, 11, 2, 8), TZ);
  assert.equal(dst.since, '2026-10-26T04:00:00.000Z'); // 00:00 EDT
  assert.equal(dst.until, '2026-11-02T05:00:00.000Z'); // 00:00 EST
  // 08:00 EST is 13:00 UTC.
  assert.equal(JOBS.digestWindow(new Date('2026-11-02T12:59:00Z'), TZ), null);
  assert.ok(JOBS.digestWindow(new Date('2026-11-02T13:00:00Z'), TZ));
});

test('shortDate and digest subjects', () => {
  const now = at(2026, 10, 15, 9);
  assert.equal(JOBS.shortDate(at(2026, 10, 18, 9), TZ, now), 'Oct 18');
  assert.equal(JOBS.shortDate(at(2027, 1, 4, 9), TZ, now), 'Jan 4, 2027');
  // Late evening UTC is still the earlier day in New York.
  assert.equal(JOBS.shortDate(new Date('2026-10-19T02:00:00Z'), TZ, now), 'Oct 18');
  assert.equal(JOBS.digestSubject([{ clicks: 20, scans: 0 }, { clicks: 14, scans: 0 }]), 'Your links last week: 2 links, 34 clicks');
  assert.equal(JOBS.digestSubject([{ clicks: 1, scans: 0 }]), 'Your links last week: 1 link, 1 click');
  assert.equal(JOBS.digestSubject([{ clicks: 3, scans: 9 }, { clicks: 5, scans: 0 }]), 'Your links last week: 2 links, 8 clicks, 9 scans');
});

test('daily job: after a reset, one expiry reminder to Chris for /q4-podcast; running it again sends nothing more', () => {
  const { app, seedNow } = freshApp();
  const first = JOBS.runDailyJob(app, { trigger: 'dev' });
  assert.equal(first.reminders.queued, 1);
  const [r] = emails(app, 'expiry_reminder');
  assert.equal(r.to_email, 'chris@northwind.example');
  assert.equal(seedNow.toISOString(), '2026-10-15T13:00:00.000Z');
  assert.equal(r.subject, 'go.northwind.example/q4-podcast expires on Oct 18');
  assert.equal(r.status, 'logged');
  assert.match(r.body, /Hi Chris Doyle,/);
  assert.match(r.body, /https:\/\/northwind\.example/);
  assert.match(r.body, /\/admin\/links\/lnk_q4_podcast\/edit/);
  // Twice more, and at a later time the same day: nothing new.
  assert.equal(JOBS.runDailyJob(app).reminders.queued, 0);
  app.clock.forward(5 * 60 * 60 * 1000);
  const third = JOBS.runDailyJob(app);
  assert.equal(third.reminders.queued, 0);
  assert.equal(third.reminders.already_sent, 1);
  assert.equal(emails(app, 'expiry_reminder').length, 1);
  // Each run is recorded as an event.
  assert.equal(app.db.prepare("SELECT count(*) AS n FROM events WHERE type = 'daily_job_ran'").get().n, 3);
});

test('daily job: the seed day is not a digest day unless it is Monday after 08:00', () => {
  const { app, seedNow } = freshApp();
  const sum = JOBS.runDailyJob(app);
  const due = !!JOBS.digestWindow(seedNow, TZ);
  assert.equal(sum.digests.due, due);
  if (!due) assert.equal(emails(app, 'weekly_digest').length, 0);
});

test('expiry reminder: links expiring further out, expired, archived or without expiry get none; a new expiry gets a new reminder', () => {
  const { app } = freshApp();
  const { db } = app;
  const maya = user(app, 'usr_maya');
  const now = app.clock.now().getTime();
  // /spring expires in 4 days: not yet.
  db.prepare('UPDATE links SET expires_at = ? WHERE id = ?').run(new Date(now + 4 * DAY_MS).toISOString(), 'lnk_spring');
  JOBS.runDailyJob(app);
  assert.deepEqual(emails(app, 'expiry_reminder').map((e) => e.subject.split(' ')[0]), ['go.northwind.example/q4-podcast']);
  // One day later it is within 3 days.
  app.clock.forward(DAY_MS);
  JOBS.runDailyJob(app);
  const subjects = emails(app, 'expiry_reminder').map((e) => e.subject);
  assert.equal(subjects.length, 2);
  assert.match(subjects[1], /^go\.northwind\.example\/spring expires on /);
  assert.equal(emails(app, 'expiry_reminder')[1].to_email, 'maya@northwind.example');
  // Moving /spring's expiry later (still within 3 days) is a new expiry, so a new reminder.
  const r = L.updateLink(app, maya, 'lnk_spring', { ...editInput(db, 'lnk_spring'), expires_at: new Date(app.clock.now().getTime() + 2.5 * DAY_MS).toISOString() });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  JOBS.runDailyJob(app);
  assert.equal(emails(app, 'expiry_reminder').length, 3);
  // An archived link gets none.
  db.prepare('UPDATE links SET expires_at = ? WHERE id = ?').run(new Date(app.clock.now().getTime() + DAY_MS).toISOString(), 'lnk_spring_li');
  L.archiveLink(app, maya, 'lnk_spring_li');
  JOBS.runDailyJob(app);
  assert.equal(emails(app, 'expiry_reminder').length, 3);
});

test('expiry reminder: a deactivated owner is skipped and the active admins are told instead', () => {
  const { app } = freshApp();
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'usr_chris'").run();
  JOBS.runDailyJob(app);
  const rs = emails(app, 'expiry_reminder');
  assert.deepEqual(rs.map((e) => e.to_email), ['maya@northwind.example']);
  assert.match(rs[0].body, /Its owner, Chris Doyle, is no longer active/);
});

test('weekly digest: next Monday 08:00 sends one to Maya and Chris with each link\'s counted clicks and scans, none to Sana', () => {
  const { app, seedNow } = freshApp();
  JOBS.runDailyJob(app); // the seed-day run (reminder)
  const monday = nextMondayAt8(seedNow);
  app.clock.setTo(monday);
  assert.equal(monday.toISOString(), '2026-10-19T12:00:00.000Z'); // Mon Oct 19, 08:00 EDT
  const w = JOBS.digestWindow(app.clock.now(), TZ);
  assert.equal(w.from, '2026-10-12');
  // Expected counts, straight from the clicks table.
  const expected = (linkId) => app.db.prepare(`SELECT sum(kind = 'click') AS clicks, sum(kind = 'scan') AS scans FROM clicks
    WHERE link_id = ? AND counted = 1 AND kind IN ('click', 'scan') AND at >= ? AND at < ?`).get(linkId, w.since, w.until);
  const sum = JOBS.runDailyJob(app);
  assert.equal(sum.digests.due, true);
  assert.equal(sum.digests.queued, 2);
  const ds = emails(app, 'weekly_digest');
  assert.deepEqual(ds.map((d) => d.to_email).sort(), ['chris@northwind.example', 'maya@northwind.example']);
  const byTo = Object.fromEntries(ds.map((d) => [d.to_email, d]));
  const line = (body, slug) => new RegExp(`^- go\\.northwind\\.example/${slug} \\(.*\\): (.*)$`, 'm').exec(body);
  const maya = byTo['maya@northwind.example'];
  const spring = expected('lnk_spring');
  const springLi = expected('lnk_spring_li');
  assert.ok(spring.clicks > 0 && springLi.clicks > 0);
  assert.equal(maya.subject, `Your links last week: 2 links, ${spring.clicks + springLi.clicks} clicks`);
  assert.match(line(maya.body, 'spring')[1], new RegExp(`^${spring.clicks} clicks`));
  assert.match(line(maya.body, 'spring-li')[1], new RegExp(`^${springLi.clicks} clicks`));
  const chris = byTo['chris@northwind.example'];
  const flyer = expected('lnk_flyer');
  const pod = expected('lnk_q4_podcast');
  assert.ok(flyer.scans > 0 && pod.clicks > 0);
  assert.equal(chris.subject, `Your links last week: 2 links, ${flyer.clicks + pod.clicks} clicks, ${flyer.scans} scans`);
  assert.match(line(chris.body, 'flyer')[1], new RegExp(`^${flyer.clicks} clicks?, ${flyer.scans} scans`));
  assert.match(line(chris.body, 'q4-podcast')[1], new RegExp(`^${pod.clicks} clicks \\[expired\\]$`)); // expired Oct 18
  assert.match(chris.body, /Mon, Oct 12 to Sun, Oct 18 \(America\/New_York\)/);
  assert.doesNotMatch(maya.body + chris.body, /webinar-may/);
  // Running it again, or later that Monday, sends nothing more.
  assert.equal(JOBS.runDailyJob(app).digests.queued, 0);
  app.clock.forward(6 * 60 * 60 * 1000);
  const again = JOBS.runDailyJob(app);
  assert.equal(again.digests.queued, 0);
  assert.equal(again.digests.already_sent, 2);
  assert.equal(emails(app, 'weekly_digest').length, 2);
});

test('weekly digest: deactivated users and users without counted clicks get none; links count for their current owner', () => {
  const { app, seedNow } = freshApp();
  // Sana takes over /spring-li; Maya is left with /spring. Chris is deactivated.
  app.db.prepare("UPDATE links SET owner_id = 'usr_sana' WHERE id = 'lnk_spring_li'").run();
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'usr_chris'").run();
  app.clock.setTo(nextMondayAt8(seedNow));
  JOBS.runDailyJob(app);
  const ds = emails(app, 'weekly_digest');
  assert.deepEqual(ds.map((d) => d.to_email).sort(), ['maya@northwind.example', 'sana@northwind.example']);
  assert.match(ds.find((d) => d.to_email === 'sana@northwind.example').subject, /^Your links last week: 1 link, \d+ clicks$/);
});

test('outbox dedupe: an email key can be queued only once, even past the pre-check', () => {
  const { app } = freshApp();
  const a = queueEmail(app, { kind: 'test', to: 'x@northwind.example', subject: 's', body: 'b', dedupeKey: 'k1' });
  const b = queueEmail(app, { kind: 'test', to: 'x@northwind.example', subject: 's', body: 'b', dedupeKey: 'k1' });
  assert.ok(a);
  assert.equal(b, null);
  // The unique index itself refuses a second event with the key.
  assert.throws(() => app.db.prepare("INSERT INTO events (id, at, actor, type, data) VALUES ('e1', 'x', 'system', 'email_queued', ?)")
    .run(JSON.stringify({ dedupe_key: 'k1' })), /UNIQUE/);
  assert.equal(app.db.prepare("SELECT count(*) AS n FROM notifications WHERE kind = 'test'").get().n, 1);
  // Emails without a key are never deduplicated.
  queueEmail(app, { kind: 'test', to: 'x@northwind.example', subject: 's', body: 'b' });
  queueEmail(app, { kind: 'test', to: 'x@northwind.example', subject: 's', body: 'b' });
  assert.equal(app.db.prepare("SELECT count(*) AS n FROM notifications WHERE kind = 'test'").get().n, 3);
});

test('CRON_SECRET check', () => {
  assert.equal(JOBS.checkCronSecret('', { 'x-cron-secret': 'x' }).status, 503);
  assert.equal(JOBS.checkCronSecret('s3cret', {}).status, 401);
  assert.equal(JOBS.checkCronSecret('s3cret', { 'x-cron-secret': 'nope' }).status, 401);
  assert.equal(JOBS.checkCronSecret('s3cret', { 'x-cron-secret': 's3cret' }).ok, true);
  assert.equal(JOBS.checkCronSecret('s3cret', { authorization: 'Bearer s3cret' }).ok, true);
  assert.equal(JOBS.checkCronSecret('s3cret', { cron_secret: 's3cret' }).ok, true);
  assert.equal(JOBS.checkCronSecret('s3cret', { 'cron-secret': 's3cret' }).ok, true);
  assert.equal(JOBS.checkCronSecret('s3cret', { authorization: 'Basic s3cret' }).ok, false);
});

// The Edit link form values for a stored link.
function editInput(db, id) {
  const l = db.prepare('SELECT * FROM links WHERE id = ?').get(id);
  return {
    title: l.title, slug: l.slug, base_url: l.base_url, utm_source: l.utm_source, utm_medium: l.utm_medium, campaign_id: l.campaign_id,
    utm_term: l.utm_term || '', utm_content: l.utm_content || '', expires_at: l.expires_at || '', notes: l.notes, owner_id: l.owner_id,
  };
}

test('R4: moving a QR link scanned in the last 30 days to another domain needs confirmation', () => {
  const { app } = freshApp();
  const chris = user(app, 'usr_chris');
  const maya = user(app, 'usr_maya');
  const base = editInput(app.db, 'lnk_flyer');
  // Another domain: refused until confirmed, with the spec's message.
  const r = L.updateLink(app, chris, 'lnk_flyer', { ...base, base_url: 'https://events.example.org/demo' });
  assert.equal(r.ok, false);
  assert.equal(r.needsConfirmation.scans, 57);
  assert.equal(r.needsConfirmation.message, 'This link is in a QR code that was scanned 57 times in the last 30 days.');
  assert.equal(r.needsConfirmation.to_domain, 'events.example.org');
  assert.equal(app.db.prepare("SELECT base_url FROM links WHERE id = 'lnk_flyer'").get().base_url, 'https://northwind.example/demo');
  // A confirmation for a different destination doesn't count.
  const wrong = L.updateLink(app, chris, 'lnk_flyer', { ...base, base_url: 'https://events.example.org/demo', confirm_destination: 'https://events.example.org/other' });
  assert.ok(wrong.needsConfirmation);
  // Confirmed: saved, with history.
  const dest = r.destination;
  const ok = L.updateLink(app, chris, 'lnk_flyer', { ...base, base_url: 'https://events.example.org/demo', confirm_destination: dest });
  assert.equal(ok.ok, true);
  assert.equal(ok.link.destination_url, dest);
  assert.ok(L.listChanges(app.db, 'lnk_flyer').some((c) => c.field === 'destination_url' && c.new_value === dest));
  // Same domain (and www.) needs no confirmation.
  const same = L.updateLink(app, maya, 'lnk_flyer', { ...editInput(app.db, 'lnk_flyer'), base_url: 'https://www.events.example.org/demo-2' });
  assert.equal(same.ok, true);
  // A link with no scans (only clicks) moves freely.
  assert.equal(L.updateLink(app, maya, 'lnk_spring', { ...editInput(app.db, 'lnk_spring'), base_url: 'https://elsewhere.example/pricing' }).ok, true);
  // Singular wording.
  assert.equal(L.qrMessage(1), 'This link is in a QR code that was scanned 1 time in the last 30 days.');
});

test('R4: scans older than 30 days, uncounted scans and previews do not trigger the confirmation', () => {
  const { app } = freshApp();
  // 31 days later every seed scan is outside the window.
  app.clock.forward(31 * DAY_MS);
  const flyer = L.getLink(app.db, 'lnk_flyer');
  assert.equal(L.recentScans(app, 'lnk_flyer'), 0);
  assert.equal(L.qrConfirmation(app, flyer, 'https://other.example/x'), null);
  // A repeat (uncounted) scan doesn't count either.
  app.db.prepare("INSERT INTO clicks (id, link_id, at, kind, counted, country, referrer_domain, visitor_hash) VALUES ('c1', 'lnk_flyer', ?, 'scan', 0, '', '', 'h')")
    .run(app.clock.nowIso());
  assert.equal(L.qrConfirmation(app, flyer, 'https://other.example/x'), null);
  app.db.prepare("INSERT INTO clicks (id, link_id, at, kind, counted, country, referrer_domain, visitor_hash) VALUES ('c2', 'lnk_flyer', ?, 'scan', 1, '', '', 'h')")
    .run(app.clock.nowIso());
  assert.equal(L.qrConfirmation(app, flyer, 'https://other.example/x').scans, 1);
});

test('R8: archive, restore and delete with ownership; links with counted clicks or any history are never deleted', () => {
  const { app } = freshApp();
  const { db } = app;
  const chris = user(app, 'usr_chris');
  const maya = user(app, 'usr_maya');
  // Members archive only their own links.
  assert.throws(() => L.archiveLink(app, chris, 'lnk_spring'), /only archive your own links/);
  const a = L.archiveLink(app, chris, 'lnk_flyer');
  assert.equal(a.link.status, 'archived');
  assert.ok(L.listChanges(db, 'lnk_flyer').some((c) => c.field === 'status' && c.old_value === 'active' && c.new_value === 'archived'));
  assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE type = 'link_archived'").get().n, 1);
  // Archiving twice is a no-op.
  assert.equal(L.archiveLink(app, chris, 'lnk_flyer').changed, false);
  // Restore: back to active (expired if its expiry has passed).
  assert.equal(L.restoreLink(app, maya, 'lnk_flyer').link.status, 'active');
  L.archiveLink(app, maya, 'lnk_webinar_may');
  assert.equal(L.restoreLink(app, maya, 'lnk_webinar_may').link.status, 'expired');
  // Delete is refused for links with counted clicks or scans.
  assert.match(L.deleteBlocker(db, L.getLink(db, 'lnk_flyer')), /counted clicks or scans/);
  assert.throws(() => L.deleteLink(app, chris, 'lnk_flyer'), (err) => err.status === 409);
  assert.throws(() => L.deleteLink(app, maya, 'lnk_spring'), (err) => err.status === 409);
  assert.ok(L.getLink(db, 'lnk_flyer'));
  // A brand-new link can be deleted by its owner (not by another member).
  const input = { title: 'Unused test link', base_url: 'https://northwind.example/x', utm_source: 'google', utm_medium: 'cpc', campaign_id: 'cmp_q4_launch' };
  const n = L.createLink(app, chris, input);
  assert.equal(n.ok, true);
  assert.equal(L.deleteBlocker(db, n.link), null);
  assert.throws(() => L.deleteLink(app, user(app, 'usr_sana'), n.link.id), /only delete your own links/);
  L.deleteLink(app, chris, n.link.id);
  assert.equal(L.getLink(db, n.link.id), null);
  const ev = db.prepare("SELECT data FROM events WHERE type = 'link_deleted'").get();
  assert.equal(JSON.parse(ev.data).link.slug, 'unused-test-link');
  // A link with only a preview, or with change history, is kept (R9).
  const p = L.createLink(app, chris, { ...input, title: 'Previewed link' });
  db.prepare("INSERT INTO clicks (id, link_id, at, kind, counted, country, referrer_domain, visitor_hash) VALUES ('p1', ?, ?, 'preview', 0, '', '', 'h')")
    .run(p.link.id, app.clock.nowIso());
  assert.match(L.deleteBlocker(db, p.link), /recorded visits/);
  const h = L.createLink(app, chris, { ...input, title: 'Edited link' });
  L.updateLink(app, chris, h.link.id, { ...editInput(db, h.link.id), notes: 'changed' });
  assert.match(L.deleteBlocker(db, h.link), /change history/);
  assert.throws(() => L.deleteLink(app, chris, h.link.id), (err) => err.status === 409);
});
