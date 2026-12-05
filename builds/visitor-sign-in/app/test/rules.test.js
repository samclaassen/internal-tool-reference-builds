import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, seed, settings } from '../lib/db.js';
import { now, zonedToUtc, localDate, localTime, dayLabel, addDaysToDate, atLocal } from '../lib/time.js';
import { createVisit, documentNeeded, lookupReturning, hostSubject, RuleError } from '../lib/core.js';
import { checkInvite, createInvite, signOut, runAutoSignOut } from '../lib/flows.js';
import { runRetention, deleteVisitorByEmail, exportCsv } from '../lib/privacy.js';

function fresh() { const db = openDb(':memory:'); seed(db); return db; }
const tz = 'America/Chicago';
const person = (db, name) => db.prepare('SELECT * FROM person WHERE name = ?').get(name);
const visitByName = (db, name) => db.prepare('SELECT * FROM visit WHERE visitor_name = ?').get(name);
const setClockTo = (db, hhmm) => {
  const target = atLocal(localDate(now(), tz), hhmm, tz).getTime();
  db.prepare('UPDATE settings SET dev_clock_offset_ms = dev_clock_offset_ms + ? WHERE id = 1').run(target - now().getTime());
};
const guest = (over = {}) => ({ visit_type_id: 'vt_guest', visitor_name: 'Lucy Chen', company: 'Northwind', typed_name: 'Lucy Chen', document_version: 2, ...over });

test('time: wall clock in Chicago converts to UTC across DST', () => {
  assert.equal(zonedToUtc(2026, 10, 15, 8, 30, tz).toISOString(), '2026-10-15T13:30:00.000Z');
  assert.equal(zonedToUtc(2026, 12, 15, 8, 30, tz).toISOString(), '2026-12-15T14:30:00.000Z');
  assert.equal(localTime('2026-10-15T13:30:00.000Z', tz), '08:30');
  assert.equal(dayLabel('2026-10-16'), 'Fri Oct 16');
  assert.equal(addDaysToDate('2026-10-15', -91), '2026-07-16');
});

test('seed: three visits today, three yesterday, Omar and Ana on site', () => {
  const db = fresh();
  const today = localDate(now(), tz);
  const day = (iso) => localDate(iso, tz);
  const visits = db.prepare('SELECT * FROM visit').all();
  assert.equal(visits.filter((v) => day(v.signed_in_at) === today).length, 3);
  assert.equal(visits.filter((v) => day(v.signed_in_at) === addDaysToDate(today, -1)).length, 3);
  assert.deepEqual(visits.filter((v) => !v.signed_out_at).map((v) => v.visitor_name).sort(), ['Ana Ruiz', 'Omar Haddad']);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notification WHERE kind = 'invite'").get().n, 3);
});

test('R1: name, type and host are required; email must be valid', () => {
  const db = fresh();
  const raj = person(db, 'Raj Patel');
  assert.throws(() => createVisit(db, guest({ visitor_name: 'L', host_id: raj.id }), 't'), RuleError);
  assert.throws(() => createVisit(db, guest({ host_id: '' }), 't'), /choose who you are here to see/);
  assert.throws(() => createVisit(db, guest({ host_id: raj.id, visitor_email: 'not-an-email' }), 't'), /valid email/);
  assert.throws(() => createVisit(db, { visitor_name: 'Lucy Chen' }, 't'), /visit type/);
  assert.doesNotThrow(() => createVisit(db, { visit_type_id: 'vt_delivery', visitor_name: 'Dan Walsh', company: 'Metro Paper' }, 't'));
});

test('R3: Ana signed NDA v2 today so she is not asked; no email always signs', () => {
  const db = fresh();
  assert.equal(documentNeeded(db, 'vt_guest', 'ana@bluebird.example'), null);
  assert.equal(documentNeeded(db, 'vt_guest', '').version, 2);
  assert.equal(documentNeeded(db, 'vt_guest', 'new@x.example').title, 'Mutual NDA');
  assert.equal(documentNeeded(db, 'vt_interview', ''), null);
});

test('R3: a new active version must be signed again', () => {
  const db = fresh();
  db.prepare("INSERT INTO document_version VALUES ('doc_nda', 3, 'v3', ?)").run(now().toISOString());
  db.prepare("UPDATE document SET active_version = 3 WHERE id = 'doc_nda'").run();
  assert.equal(documentNeeded(db, 'vt_guest', 'ana@bluebird.example').version, 3);
});

test('signing requires the typed full name to match', () => {
  const db = fresh();
  const raj = person(db, 'Raj Patel');
  assert.throws(() => createVisit(db, guest({ host_id: raj.id, typed_name: '' }), 't'), /type your full name/);
  assert.throws(() => createVisit(db, guest({ host_id: raj.id, typed_name: 'Someone Else' }), 't'), /exactly/);
  const r = createVisit(db, guest({ host_id: raj.id, typed_name: 'lucy  chen' }), 't');
  const sig = db.prepare('SELECT * FROM signature WHERE visit_id = ?').get(r.visit_id);
  assert.equal(sig.version, 2);
});

test('R4: one email to the host, reception for types without a host', () => {
  const db = fresh();
  const raj = person(db, 'Raj Patel');
  createVisit(db, guest({ host_id: raj.id }), 't');
  createVisit(db, { visit_type_id: 'vt_delivery', visitor_name: 'Dan Walsh', company: 'Metro Paper' }, 't');
  const mails = db.prepare("SELECT * FROM notification WHERE kind = 'arrival'").all();
  assert.deepEqual(mails.map((m) => [m.to_email, m.subject, m.status]), [
    ['raj@harborpine.example', 'Lucy Chen from Northwind is here to see you', 'logged'],
    ['reception@harborpine.example', 'Dan Walsh from Metro Paper is here to see you', 'logged']]);
  assert.equal(hostSubject('Jo Park', null), 'Jo Park is here to see you');
});

test('returning visitor lookup by exact email, and signing in twice signs the earlier visit out', () => {
  const db = fresh();
  assert.deepEqual(lookupReturning(db, 'ANA@bluebird.example'), { name: 'Ana Ruiz', company: 'Bluebird' });
  assert.equal(lookupReturning(db, 'ana@bluebird'), null);
  const raj = person(db, 'Raj Patel');
  const earlier = visitByName(db, 'Ana Ruiz');
  createVisit(db, { visit_type_id: 'vt_guest', visitor_name: 'Ana Ruiz', visitor_email: 'ana@bluebird.example', company: 'Bluebird', host_id: raj.id }, 't');
  const old = db.prepare('SELECT * FROM visit WHERE id = ?').get(earlier.id);
  assert.equal(old.sign_out_method, 'kiosk');
});

test('R5: invites work once, on the expected date only', () => {
  const db = fresh();
  const mark = db.prepare("SELECT * FROM invite WHERE visitor_name = 'Mark Bell'").get();
  const sara = db.prepare("SELECT * FROM invite WHERE visitor_name = 'Sara Kim'").get();
  assert.equal(checkInvite(db, mark.code.toLowerCase()).id, mark.id);
  assert.throws(() => checkInvite(db, sara.code), new RegExp(`This invite is for ${dayLabel(addDaysToDate(localDate(now(), tz), 1))}\\.`));
  db.prepare("UPDATE invite SET status = 'arrived' WHERE id = ?").run(mark.id);
  assert.throws(() => checkInvite(db, mark.code), /This invite has already been used\./);
  assert.throws(() => checkInvite(db, 'NOPE'), /couldn't find/);
});

test('invites need a valid email and write an email with a QR code', () => {
  const db = fresh();
  const lena = person(db, 'Lena Fox');
  assert.throws(() => createInvite(db, { visitor_name: 'Al Ng', visitor_email: '', visit_type_id: 'vt_guest', date: localDate(now(), tz), time: '15:00' }, 't', lena), /valid visitor email/);
  const inv = createInvite(db, { visitor_name: 'Al Ng', visitor_email: 'al@ng.example', visit_type_id: 'vt_guest', date: localDate(now(), tz), time: '15:00' }, 't', lena);
  const mail = db.prepare('SELECT * FROM notification WHERE to_email = ?').get('al@ng.example');
  assert.match(mail.subject, /^Your visit to Harbor & Pine Architects on \w{3} \w{3} \d+ at 15:00$/);
  assert.match(mail.body, new RegExp(`data-qr="${inv.code}"`));
});

test('R6: a visit signs out once', () => {
  const db = fresh();
  const omar = visitByName(db, 'Omar Haddad');
  signOut(db, omar.id, 'badge', 't');
  assert.throws(() => signOut(db, omar.id, 'host', 't'), /already signed out/);
  assert.equal(db.prepare('SELECT sign_out_method AS m FROM visit WHERE id = ?').get(omar.id).m, 'badge');
});

test('automatic sign-out waits for 19:00, then signs out and marks no-shows, once', () => {
  const db = fresh();
  setClockTo(db, '18:59');
  assert.deepEqual(runAutoSignOut(db), { signedOut: 0, noShows: 0 });
  setClockTo(db, '19:00');
  assert.deepEqual(runAutoSignOut(db), { signedOut: 2, noShows: 2 });
  assert.deepEqual(runAutoSignOut(db), { signedOut: 0, noShows: 0 });
  const omar = visitByName(db, 'Omar Haddad');
  assert.equal(omar.sign_out_method, 'auto');
  assert.equal(localTime(omar.signed_out_at, tz), '19:00');
  assert.equal(db.prepare("SELECT status FROM invite WHERE visitor_name = 'Sara Kim'").get().status, 'expected');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notification WHERE kind = 'auto_sign_out'").get().n, 2);
});

test('R7: retention anonymises 91 days ago, keeps 89, and is idempotent', () => {
  const db = fresh();
  const r1 = runRetention(db);
  assert.equal(r1.visitsAnonymised, 1);
  assert.equal(visitByName(db, 'Sam Ortiz'), undefined);
  assert.ok(visitByName(db, 'Priya Shah'));
  const anon = db.prepare("SELECT * FROM visit WHERE visitor_name = 'Visitor'").get();
  assert.equal(anon.visitor_email, null); assert.equal(anon.company, null);
  assert.equal(db.prepare('SELECT typed_name FROM signature WHERE visit_id = ?').get(anon.id).typed_name, null);
  assert.deepEqual(runRetention(db), { visitsAnonymised: 0, signaturesCleared: 0, invitesAnonymised: 0 });
});

test('R7: delete on request clears every visit and signature of one email', () => {
  const db = fresh();
  const r = deleteVisitorByEmail(db, 'Ana@Bluebird.example', 'person:Kim Olsen');
  assert.equal(r.visits, 1);
  assert.equal(visitByName(db, 'Ana Ruiz'), undefined);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM signature WHERE typed_name = 'Ana Ruiz'").get().n, 0);
  const ev = db.prepare("SELECT * FROM event WHERE type = 'visitor.deleted_on_request'").get();
  assert.equal(ev.actor, 'person:Kim Olsen'); assert.doesNotMatch(ev.data, /bluebird/i);
});

test('R10: events are append-only; document versions and signatures cannot be changed away', () => {
  const db = fresh();
  assert.throws(() => db.prepare('DELETE FROM event').run(), /append-only/);
  assert.throws(() => db.prepare("UPDATE event SET type = 'x'").run(), /append-only/);
  assert.throws(() => db.prepare("UPDATE document_version SET body = 'x'").run(), /never edited/);
  assert.throws(() => db.prepare('DELETE FROM signature').run(), /never deleted/);
});

test('CSV export: one row per visit with the document version, anonymised as Visitor', () => {
  const db = fresh();
  deleteVisitorByEmail(db, 'ana@bluebird.example', 't');
  const today = localDate(now(), tz);
  const lines = exportCsv(db, today, today).trim().split('\r\n');
  assert.equal(lines.length, 4);
  assert.ok(lines.some((l) => l.includes('Omar Haddad') && l.endsWith('Site safety rules v1')));
  assert.ok(lines.some((l) => /,Visitor,,,Guest,Raj Patel,Mutual NDA v2$/.test(l)));
  assert.equal(settings(db).retention_days, 90);
});
