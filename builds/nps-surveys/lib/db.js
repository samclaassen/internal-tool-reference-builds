'use strict';
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const L = require('./logic');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_name TEXT NOT NULL, from_name TEXT NOT NULL, from_email TEXT NOT NULL,
  question TEXT NOT NULL, follow_up_question TEXT NOT NULL,
  send_time TEXT NOT NULL DEFAULT '10:00', daily_send_limit INTEGER NOT NULL DEFAULT 100,
  throttle_days INTEGER NOT NULL DEFAULT 90, company_domain TEXT NOT NULL,
  sending_enabled INTEGER NOT NULL DEFAULT 0, time_zone TEXT NOT NULL, product_name TEXT NOT NULL DEFAULT 'Tally'
);
CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('admin','member')), active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS contact (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, company TEXT, plan TEXT,
  account_owner_id TEXT REFERENCES person(id), created_at TEXT NOT NULL,
  unsubscribed_at TEXT, unsubscribe_reason TEXT, last_surveyed_at TEXT
);
CREATE TABLE IF NOT EXISTS survey_send (
  id TEXT PRIMARY KEY, contact_id TEXT NOT NULL REFERENCES contact(id), token TEXT NOT NULL UNIQUE,
  sent_on TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','held'))
);
CREATE TABLE IF NOT EXISTS response (
  id TEXT PRIMARY KEY, send_id TEXT NOT NULL UNIQUE REFERENCES survey_send(id), contact_id TEXT NOT NULL REFERENCES contact(id),
  plan TEXT, account_owner_id TEXT, score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 10),
  category TEXT NOT NULL CHECK (category IN ('promoter','passive','detractor')), comment TEXT,
  first_clicked_at TEXT NOT NULL, last_changed_at TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS follow_up (
  id TEXT PRIMARY KEY, response_id TEXT NOT NULL UNIQUE REFERENCES response(id), owner_id TEXT NOT NULL REFERENCES person(id),
  status TEXT NOT NULL CHECK (status IN ('open','contacted','resolved','no_reply','cancelled')),
  due_on TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS tag (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS event (id TEXT PRIMARY KEY, at TEXT NOT NULL, actor TEXT, type TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, to_email TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  headers TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','logged','held')), error TEXT
);
CREATE TABLE IF NOT EXISTS dev_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event WHEN (SELECT value FROM dev_state WHERE key='resetting') IS NULL BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
`;

function id(prefix) { return prefix + '_' + crypto.randomBytes(6).toString('hex'); }
function token() { return crypto.randomBytes(18).toString('base64url'); }

function open(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

const FIRST = ['Mia', 'Leo', 'Zoe', 'Sam', 'Ivy', 'Max', 'Eli', 'Ada', 'Kai', 'Noa', 'Rae', 'Tom', 'Uma', 'Vic', 'Wes', 'Yara', 'Gus', 'Hal', 'Isla', 'Jude'];
const LAST = ['Reed', 'Park', 'Shaw', 'Moss', 'Lane', 'Hart', 'Wood', 'Ford', 'Cruz', 'Bell', 'Nash', 'Rowe', 'Vale', 'Pike', 'Hale'];
const CO = ['Ledger', 'Abacus', 'Fern', 'Summit', 'Cedar', 'Orbit', 'Maple', 'Quartz', 'Willow', 'Beacon', 'Harbor', 'Granite'];
const COMMENTS = {
  promoter: ['Saves me hours at month end.', 'Bank reconciliation is so quick now.', 'Support answered within the hour.', 'Love the invoice templates.', 'Simple and reliable.'],
  passive: ['Good, but the export options are limited.', 'Does the job. Reports could be faster.', 'Fine overall, a bit pricey for us.', 'Works, though setup took a while.'],
  detractor: ['Exports to Excel keep breaking the date columns.', 'The price went up again without warning.', 'Bank feeds disconnect every week.', 'Too hard to find anything in reports.'],
};

// Seed data from section 14. Dates are relative to today; the example calendar assumes today is Thu 2026-10-15.
function seed(db, now) {
  const tz = 'America/New_York';
  const today = L.localDate(now, tz);
  const EX_TODAY = '2026-10-15';
  // Place an example-calendar date/time relative to the real today.
  const at = (exYmd, hhmm) => L.zonedToUtc(L.addDays(today, L.daysBetween(EX_TODAY, exYmd)), hhmm, tz).toISOString();
  const day = (exYmd) => L.addDays(today, L.daysBetween(EX_TODAY, exYmd));
  const nowIso = now.toISOString();

  db.exec('INSERT OR REPLACE INTO dev_state(key,value) VALUES (\'resetting\',\'1\')');
  for (const t of ['notification', 'event', 'follow_up', 'response', 'survey_send', 'contact', 'tag', 'person', 'settings']) db.exec(`DELETE FROM ${t}`);
  db.exec("DELETE FROM dev_state WHERE key='resetting'");

  db.prepare(`INSERT INTO settings (id, company_name, from_name, from_email, question, follow_up_question, send_time, daily_send_limit, throttle_days, company_domain, sending_enabled, time_zone, product_name)
    VALUES (1, 'Tally & Co', 'Grace at Tally', 'grace@tallyco.example', 'How likely are you to recommend Tally to a friend or colleague?', 'What''s the main reason for your score?', '10:00', 100, 90, 'tallyco.example', 0, ?, 'Tally')`).run(tz);

  const people = [
    ['p_grace', 'Grace Kim', 'grace@tallyco.example', 'admin'],
    ['p_omar', 'Omar Ali', 'omar@tallyco.example', 'member'],
    ['p_priya', 'Priya Nair', 'priya@tallyco.example', 'member'],
  ];
  const insP = db.prepare('INSERT INTO person (id,name,email,role,active) VALUES (?,?,?,?,1)');
  for (const p of people) insP.run(...p);

  const tags = { Export: 't_export', Pricing: 't_pricing', 'Bank feeds': 't_bankfeeds', Onboarding: 't_onboarding' };
  const insT = db.prepare('INSERT INTO tag (id,name) VALUES (?,?)');
  for (const [n, i] of Object.entries(tags)) insT.run(i, n);

  const created = at('2025-06-02', '09:00');
  const insC = db.prepare('INSERT INTO contact (id,email,name,company,plan,account_owner_id,created_at,unsubscribed_at,unsubscribe_reason,last_surveyed_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
  const contacts = [];
  const named = [
    ['c_ana', 'ana@acmebooks.example', 'Ana Lopez', 'Acme Books', 'Pro', 'p_omar', null, null],
    ['c_ben', 'ben@bluebird.example', 'Ben Cole', 'Bluebird Ltd', 'Starter', 'p_priya', null, null],
    ['c_cara', 'cara@pinelabs.example', 'Cara Diaz', 'Pine Labs', 'Pro', 'p_omar', at('2026-08-03', '12:00'), 'Unsubscribed by the customer'],
    ['c_dev', 'dev@tallyco.example', 'Dev Shah', 'Tally & Co', 'Pro', 'p_omar', null, null],
  ];
  for (const n of named) { const c = { id: n[0], email: n[1], name: n[2], company: n[3], plan: n[4], owner: n[5], unsub: n[6], reason: n[7], last: null }; contacts.push(c); }
  for (let i = 4; i < 300; i++) {
    const f = FIRST[i % FIRST.length], l = LAST[Math.floor(i / FIRST.length) % LAST.length];
    const co = `${CO[i % CO.length]} ${['Accounting', 'Studio', 'Supply', 'Partners', 'Group'][i % 5]} ${i}`;
    contacts.push({ id: 'c_' + String(i).padStart(3, '0'), email: `${f}.${l}${i}@customer${i % 37}.example`.toLowerCase(), name: `${f} ${l}`, company: co, plan: i % 2 === 0 ? 'Pro' : 'Starter', owner: i % 4 < 2 ? 'p_omar' : 'p_priya', unsub: null, reason: null, last: null });
  }
  const byId = Object.fromEntries(contacts.map((c) => [c.id, c]));

  const sends = []; const responses = []; const followups = [];
  const addSend = (c, sentAt) => { const s = { id: id('snd'), contact_id: c.id, token: token(), sent_on: sentAt, status: 'sent' }; sends.push(s); if (!c.last || c.last < sentAt) c.last = sentAt; return s; };

  // Ana: last surveyed 95 days ago, Ben: 60 days ago (no answers).
  addSend(byId.c_ana, at(L.addDays(EX_TODAY, -95), '10:00'));
  addSend(byId.c_ben, at(L.addDays(EX_TODAY, -60), '10:00'));

  // September: 100 surveys sent (Sept 1-25 weekdays), 40 answered.
  const sepDays = []; for (let d = 1; d <= 25; d++) { const y = `2026-09-${String(d).padStart(2, '0')}`; if (L.isWeekday(y)) sepDays.push(y); }
  const sepContacts = contacts.slice(4, 104);
  const pro = sepContacts.filter((c) => c.plan === 'Pro'), starter = sepContacts.filter((c) => c.plan === 'Starter');
  const plan = [];
  const mix = (arr, p, pa, d) => { const scores = [...Array(p)].map((_, i) => (i % 2 ? 9 : 10)).concat([...Array(pa)].map((_, i) => (i % 2 ? 7 : 8)), [...Array(d)].map((_, i) => [3, 5, 6, 2, 4][i % 5])); return arr.slice(0, scores.length).map((c, i) => [c, scores[i]]); };
  const sepAnswers = new Map([...mix(pro, 13, 4, 3), ...mix(starter, 9, 6, 5)].map(([c, s]) => [c.id, s]));
  // Tags: Export 5, Pricing 4, Bank feeds 3 on September comments.
  const sepTagQueue = [...Array(5).fill('t_export'), ...Array(4).fill('t_pricing'), ...Array(3).fill('t_bankfeeds')];
  sepContacts.forEach((c, i) => {
    const dayEx = sepDays[i % sepDays.length];
    const s = addSend(c, at(dayEx, '10:00'));
    if (sepAnswers.has(c.id)) {
      const score = sepAnswers.get(c.id); const cat = L.category(score);
      const clicked = at(dayEx, '14:30');
      const r = { id: id('rsp'), send_id: s.id, contact_id: c.id, plan: c.plan, account_owner_id: c.owner, score, category: cat, comment: COMMENTS[cat][responses.length % COMMENTS[cat].length], first_clicked_at: clicked, last_changed_at: clicked, tags: [] };
      responses.push(r);
      if (cat === 'detractor') followups.push({ id: id('fu'), response_id: r.id, owner_id: c.owner, status: 'resolved', due_on: L.addBusinessDays(day(dayEx), 2), notes: [{ at: at(L.addBusinessDays(dayEx, 1), '11:00'), by: c.owner, text: 'Called and walked through the fix.' }] });
    }
  });
  const sepResp = responses.slice();
  sepResp.forEach((r, i) => { if (i < sepTagQueue.length) r.tags = [sepTagQueue[i]]; });

  // October so far: 30 surveys sent (Oct 1-14 weekdays), 12 answered: 6 promoters, 3 passives, 3 detractors.
  const octDays = []; for (let d = 1; d <= 14; d++) { const y = `2026-10-${String(d).padStart(2, '0')}`; if (L.isWeekday(y)) octDays.push(y); }
  const octContacts = contacts.slice(104, 134);
  const octScores = [10, 9, 10, 9, 10, 9, 8, 7, 8, 4, 2, 5];
  octContacts.forEach((c, i) => {
    let dayEx = octDays[i % octDays.length];
    if (i === 9) dayEx = '2026-10-07';
    if (i === 10 || i === 11) dayEx = '2026-10-14';
    const s = addSend(c, at(dayEx, '10:00'));
    if (i < 12) {
      const score = octScores[i]; const cat = L.category(score);
      let clickDay = dayEx, clickTime = '15:00';
      if (i === 9) clickDay = '2026-10-08';           // detractor, due Mon Oct 12: overdue today
      if (i === 10 || i === 11) { clickDay = '2026-10-15'; clickTime = '08:15'; } // detractors from this morning, due Mon Oct 19
      const clicked = at(clickDay, clickTime);
      const owner = i === 9 ? 'p_priya' : i === 10 ? 'p_omar' : i === 11 ? 'p_priya' : c.owner;
      c.owner = owner;
      const r = { id: id('rsp'), send_id: s.id, contact_id: c.id, plan: c.plan, account_owner_id: owner, score, category: cat, comment: COMMENTS[cat][i % COMMENTS[cat].length], first_clicked_at: clicked, last_changed_at: clicked, tags: [] };
      if (i === 7) r.tags = ['t_pricing'];
      responses.push(r);
      if (cat === 'detractor') followups.push({ id: id('fu'), response_id: r.id, owner_id: owner, status: 'open', due_on: L.addBusinessDays(day(clickDay), 2), notes: [] });
    }
  });

  // Older history: half of the remaining customers were last surveyed 120-200 days ago; the rest never.
  // Of the other 166: 60 never surveyed, 30 last surveyed 120-200 days ago, 76 last surveyed 91-94 days ago.
  // That makes 167 due today (with Ana, 95 days), and Ana is within the first 100 of the next send.
  contacts.slice(134).forEach((c, i) => {
    if (i < 60) return;
    if (i < 90) addSend(c, at(L.addDays(EX_TODAY, -(120 + (i % 80))), '10:00'));
    else addSend(c, at(L.addDays(EX_TODAY, -(91 + (i % 4))), '10:00'));
  });

  for (const c of contacts) insC.run(c.id, c.email, c.name, c.company, c.plan, c.owner, created, c.unsub, c.reason, c.last);
  const insS = db.prepare('INSERT INTO survey_send (id,contact_id,token,sent_on,status) VALUES (?,?,?,?,?)');
  for (const s of sends) insS.run(s.id, s.contact_id, s.token, s.sent_on, s.status);
  const insR = db.prepare('INSERT INTO response (id,send_id,contact_id,plan,account_owner_id,score,category,comment,first_clicked_at,last_changed_at,tags) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  for (const r of responses) insR.run(r.id, r.send_id, r.contact_id, r.plan, r.account_owner_id, r.score, r.category, r.comment, r.first_clicked_at, r.last_changed_at, JSON.stringify(r.tags));
  const insF = db.prepare('INSERT INTO follow_up (id,response_id,owner_id,status,due_on,notes) VALUES (?,?,?,?,?,?)');
  for (const f of followups) insF.run(f.id, f.response_id, f.owner_id, f.status, f.due_on, JSON.stringify(f.notes));
  db.prepare('INSERT INTO event (id,at,actor,type,data) VALUES (?,?,?,?,?)').run(id('ev'), nowIso, 'system', 'seed.loaded', JSON.stringify({ contacts: contacts.length, sends: sends.length, responses: responses.length }));
}

module.exports = { open, seed, id, token };
