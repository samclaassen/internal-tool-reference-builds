'use strict';
// Section 15 seed data. loadSeed() deletes every row, loads the seed and sets
// the development clock to Wed 14 Oct 2026, 14:00 UTC. The "Reset to seed
// data" button and the `node seed.js` script both call it.

const crypto = require('node:crypto');
const { tx, DOMAIN_TABLES, setSetting } = require('./db');
const { CLOCK_KEY } = require('./clock');
const { computeCheckInTimes, scheduleZoneFor } = require('./schedule');
const { toIso, fromIso, localToUtcMs } = require('./tz');

const SEED_CLOCK = '2026-10-14T14:00:00Z';
const JOINED_AT = '2026-10-01T12:00:00Z';

// Stable UUID-shaped ids, so the seed has the same ids after every reset.
function seedId(key) {
  const h = crypto.createHash('sha1').update(`async-standups:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const PEOPLE = [
  { key: 'dana', name: 'Dana Ruiz', email: 'dana@tidewater.example', tz: 'America/New_York', admin: 1 },
  { key: 'ana', name: 'Ana Lima', email: 'ana@tidewater.example', tz: 'America/New_York', admin: 1 },
  { key: 'sam', name: 'Sam Okafor', email: 'sam@tidewater.example', tz: 'America/New_York', admin: 0 },
  { key: 'ben', name: 'Ben Cho', email: 'ben@tidewater.example', tz: 'America/New_York', admin: 0 },
  { key: 'lee', name: 'Lee Park', email: 'lee@tidewater.example', tz: 'America/Los_Angeles', admin: 0 },
  { key: 'maya', name: 'Maya Chen', email: 'maya@tidewater.example', tz: 'Europe/London', admin: 0 },
  { key: 'jo', name: 'Jo Park', email: 'jo@tidewater.example', tz: 'Europe/London', admin: 0 },
  { key: 'tom', name: 'Tom Bennett', email: 'tom@tidewater.example', tz: 'Europe/London', admin: 0 },
  { key: 'priya', name: 'Priya Nair', email: 'priya@tidewater.example', tz: 'Asia/Kolkata', admin: 0 },
];

const STANDUPS = [
  {
    key: 'pd', name: 'Product daily', visibility: 'team', timing: 'local', tz: 'America/New_York',
    days: [1, 2, 3, 4, 5], prompt: '09:30', due: '12:00', reminder: 90, summary: '13:00',
    questions: [
      { text: 'What did you get done since your last update?', kind: 'text', required: 1 },
      { text: 'What will you do today?', kind: 'text', required: 1 },
      { text: 'Anything blocking you?', kind: 'blocker', required: 1 },
      { text: "How's your workload?", kind: 'choice', required: 0, options: ['Light', 'About right', 'Heavy'] },
    ],
    members: [
      { who: 'dana', reports: 0, manager: 1, summary: 1 },
      { who: 'sam', reports: 1, manager: 1, summary: 0 },
      { who: 'tom', reports: 1, manager: 0, summary: 1 },
      { who: 'ben', reports: 1, manager: 0, summary: 0 },
      { who: 'lee', reports: 1, manager: 0, summary: 0 },
      { who: 'maya', reports: 1, manager: 0, summary: 0 },
      { who: 'jo', reports: 1, manager: 0, summary: 0 },
      { who: 'priya', reports: 1, manager: 0, summary: 0 },
    ],
  },
  {
    key: 'lw', name: 'Leadership weekly', visibility: 'members', timing: 'fixed', tz: 'America/New_York',
    days: [1], prompt: '08:00', due: '10:00', reminder: null, summary: '10:30',
    questions: [
      { text: 'Top priority this week?', kind: 'text', required: 1 },
      { text: 'Anything blocking you?', kind: 'blocker', required: 1 },
      { text: "Confidence in this month's plan?", kind: 'choice', required: 1, options: ['High', 'Medium', 'Low'] },
    ],
    members: [
      { who: 'dana', reports: 1, manager: 1, summary: 1 },
      { who: 'sam', reports: 1, manager: 0, summary: 0 },
      { who: 'maya', reports: 1, manager: 0, summary: 0 },
    ],
  },
];

// O = on time, L = late, M = missed, A = away
const PD_DATES = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-12', '2026-10-13'];
const PD_GRID = {
  sam: 'OOOOOOO',
  ben: 'OLOOMOO',
  lee: 'OOOLOLO',
  maya: 'OOOOLOO',
  jo: 'OMOLMMO',
  priya: 'OOLOOOO',
  tom: 'OOMOOAA',
};
const LW_GRID = {
  '2026-10-05': { dana: 'O', sam: 'O', maya: 'O' },
  '2026-10-12': { dana: 'O', sam: 'L', maya: 'M' },
};

const PD_DEFAULT = ['Worked on the 4.2 release.', 'Continue the 4.2 release.', { action: 'none' }, 'About right'];
const LW_DEFAULT = ['Ship the 4.2 release.', { action: 'none' }, 'High'];

// Answers that differ from the defaults, by "standup:person:date".
const SPECIAL_ANSWERS = {
  'pd:ben:2026-10-08': [null, null, { action: 'blocked', text: 'Flaky checkout test on CI' }, null],
  'pd:ben:2026-10-12': [null, null, { action: 'unblocked' }, null],
  'pd:priya:2026-10-12': [null, null, { action: 'blocked', text: 'API rate limit on the maps provider' }, null],
  'pd:priya:2026-10-13': [null, null, { action: 'still_blocked' }, null],
  'pd:jo:2026-10-13': ['Fixed the login crash on Android 15', 'Start the offline sync spike', { action: 'blocked', text: 'Need staging database access from Ana' }, 'Heavy'],
  'lw:dana:2026-10-12': [null, { action: 'blocked', text: 'Waiting on the board to approve the 2027 hiring plan' }, null],
  'pd:priya:2026-10-14': ['Shipped the map clustering fix', 'Profile the map screen on low-end phones', { action: 'none' }, 'About right'],
  'pd:maya:2026-10-14': ['Finished the onboarding screens', 'Review the settings redesign with Sam', { action: 'none' }, 'About right'],
  'pd:sam:2026-10-14': ['Cut the 4.2 release candidate', 'Submit 4.2 to the App Store', { action: 'blocked', text: 'Waiting on Apple review for the 4.2 build' }, 'Heavy'],
};

const MIN = 60 * 1000;

function loadSeed(db) {
  tx(db, () => {
    for (const t of DOMAIN_TABLES) db.prepare(`DELETE FROM ${t}`).run();

    const people = {};
    const insPerson = db.prepare('INSERT INTO person (id, name, email, time_zone, is_admin, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)');
    for (const p of PEOPLE) {
      const id = seedId(`person:${p.key}`);
      insPerson.run(id, p.name, p.email, p.tz, p.admin, JOINED_AT);
      people[p.key] = { id, name: p.name, time_zone: p.tz };
    }

    const standups = {};
    const insStandup = db.prepare(`INSERT INTO standup (id, name, status, paused_at, visibility, timing, time_zone, days, prompt_time, due_time,
      reminder_minutes, summary_time, slack_webhook_url, created_by, created_at) VALUES (?, ?, 'active', NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`);
    const insQuestion = db.prepare('INSERT INTO question (id, standup_id, position, text, kind, required, options, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)');
    const insMember = db.prepare('INSERT INTO member (id, standup_id, person_id, reports, is_manager, email_summary, joined_at, removed_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)');
    for (const s of STANDUPS) {
      const id = seedId(`standup:${s.key}`);
      insStandup.run(id, s.name, s.visibility, s.timing, s.tz, JSON.stringify(s.days), s.prompt, s.due, s.reminder, s.summary, people.dana.id, JOINED_AT);
      const questions = s.questions.map((q, i) => {
        const qid = seedId(`question:${s.key}:${i + 1}`);
        insQuestion.run(qid, id, i + 1, q.text, q.kind, q.required, q.options ? JSON.stringify(q.options) : null);
        return { id: qid, ...q };
      });
      for (const m of s.members) {
        insMember.run(seedId(`member:${s.key}:${m.who}`), id, people[m.who].id, m.reports, m.manager, m.summary, JOINED_AT);
      }
      standups[s.key] = {
        id, questions, timing: s.timing, time_zone: s.tz, prompt_time: s.prompt, due_time: s.due,
      };
    }

    const insCheckIn = db.prepare(`INSERT INTO check_in (id, standup_id, person_id, report_date, schedule_zone, prompt_at, due_at, closes_at,
      status, prompted_at, reminded_at, nudged_at, nudged_by, submitted_at, edited_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?)`);
    const insAnswer = db.prepare(`INSERT INTO answer (id, check_in_id, question_id, question_text, kind, text, choice, blocker_action, blocker_text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insBlocker = db.prepare(`INSERT INTO blocker (id, standup_id, person_id, text, opened_check_in_id, opened_on, opened_at, last_reported_on,
      status, resolved_at, resolved_by, resolved_check_in_id, resolution_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, NULL, NULL)`);

    const openBlockers = {}; // "sk:who" -> { id, text }

    // Writes one check-in (and, when submitted, its answers and blocker changes).
    // opts: { status, submittedAt, promptedAt, remindedAt, createdAt }
    function addCheckIn(sk, who, date, opts) {
      const s = standups[sk];
      const person = people[who];
      const zone = scheduleZoneFor(s, person);
      const t = computeCheckInTimes(s, zone, date);
      const id = seedId(`checkin:${sk}:${who}:${date}`);
      let submittedAt = opts.submittedAt || null;
      if (!submittedAt && opts.status === 'on_time') submittedAt = toIso(fromIso(t.prompt_at) + 45 * MIN);
      if (!submittedAt && opts.status === 'late') {
        submittedAt = sk === 'pd'
          ? toIso(localToUtcMs(date, '14:00', zone))
          : toIso(localToUtcMs(date, '11:00', 'America/New_York'));
      }
      const promptedAt = opts.status === 'away' ? null : (opts.promptedAt || t.prompt_at);
      const remindedAt = opts.remindedAt !== undefined ? opts.remindedAt
        : (sk === 'pd' && (opts.status === 'late' || opts.status === 'missed') ? toIso(fromIso(t.prompt_at) + 90 * MIN) : null);
      const createdAt = opts.createdAt || t.prompt_at;
      insCheckIn.run(id, s.id, person.id, date, zone, t.prompt_at, t.due_at, t.closes_at, opts.status,
        promptedAt, remindedAt, submittedAt, createdAt);

      if (opts.status !== 'on_time' && opts.status !== 'late') return;
      const defaults = sk === 'pd' ? PD_DEFAULT : LW_DEFAULT;
      const special = SPECIAL_ANSWERS[`${sk}:${who}:${date}`] || [];
      s.questions.forEach((q, i) => {
        const value = special[i] != null ? special[i] : defaults[i];
        let text = null; let choice = null; let action = null; let blockerText = null;
        if (q.kind === 'text') text = value;
        else if (q.kind === 'choice') choice = value;
        else {
          action = value.action;
          const bkey = `${sk}:${who}`;
          const open = openBlockers[bkey];
          if (action === 'none') text = 'No blockers';
          else if (action === 'blocked') {
            blockerText = value.text;
            text = `Blocked: ${value.text}`;
            const bid = seedId(`blocker:${sk}:${who}:${date}`);
            insBlocker.run(bid, s.id, person.id, value.text, id, date, submittedAt, date);
            openBlockers[bkey] = { id: bid, text: value.text };
          } else if (action === 'still_blocked') {
            text = `Still blocked: ${open.text}`;
            db.prepare('UPDATE blocker SET last_reported_on = ? WHERE id = ?').run(date, open.id);
          } else if (action === 'unblocked') {
            text = `Unblocked: ${open.text}`;
            db.prepare(`UPDATE blocker SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolved_check_in_id = ? WHERE id = ?`)
              .run(submittedAt, person.id, id, open.id);
            delete openBlockers[bkey];
          }
        }
        insAnswer.run(seedId(`answer:${id}:${q.id}`), id, q.id, q.text, q.kind, text, choice, action, blockerText);
      });
    }

    // Check-ins in report-date order, so blocker effects apply in sequence.
    const STATUS = { O: 'on_time', L: 'late', M: 'missed', A: 'away' };
    for (const date of PD_DATES) {
      for (const [who, row] of Object.entries(PD_GRID)) {
        addCheckIn('pd', who, date, { status: STATUS[row[PD_DATES.indexOf(date)]] });
      }
      if (LW_GRID[date]) {
        for (const [who, code] of Object.entries(LW_GRID[date])) addCheckIn('lw', who, date, { status: STATUS[code] });
      }
      if (date === '2026-10-13') {
        // Sam resolved Priya's blocker on Tue 13 Oct at 15:00 UTC.
        const b = openBlockers['pd:priya'];
        db.prepare(`UPDATE blocker SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution_note = ? WHERE id = ?`)
          .run('2026-10-13T15:00:00Z', people.sam.id, 'Raised the plan limit', b.id);
        delete openBlockers['pd:priya'];
      }
    }

    // Today, Wed 14 Oct (Product daily).
    const today = '2026-10-14';
    addCheckIn('pd', 'priya', today, { status: 'on_time', submittedAt: '2026-10-14T05:10:00Z' });
    addCheckIn('pd', 'maya', today, { status: 'on_time', submittedAt: '2026-10-14T09:05:00Z' });
    addCheckIn('pd', 'sam', today, { status: 'on_time', submittedAt: '2026-10-14T13:50:00Z' });
    addCheckIn('pd', 'jo', today, { status: 'open', promptedAt: '2026-10-14T08:30:00Z', remindedAt: '2026-10-14T10:00:00Z', createdAt: '2026-10-14T08:30:00Z' });
    addCheckIn('pd', 'ben', today, { status: 'open', promptedAt: '2026-10-14T13:30:00Z', remindedAt: null, createdAt: '2026-10-14T13:30:00Z' });
    addCheckIn('pd', 'tom', today, { status: 'away', createdAt: '2026-10-14T08:30:00Z' });
    // Lee Park: no check-in yet (his prompt is at 16:30 UTC).

    db.prepare('INSERT INTO out_of_office (id, person_id, start_date, end_date, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(seedId('ooo:tom:1'), people.tom.id, '2026-10-12', '2026-10-16', 'Family visit', '2026-10-09T16:00:00Z');

    setSetting(db, CLOCK_KEY, SEED_CLOCK);
  });
}

module.exports = { loadSeed, seedId, SEED_CLOCK };
