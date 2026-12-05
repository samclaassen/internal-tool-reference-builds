'use strict';
// Section 13: the scheduled job. Five steps in order, each in its own
// transaction (step 5 sends after the others have committed):
//   1. Close    open check-ins with closes_at <= now become missed
//   2. Create   check-ins by the section 6 rule, queueing prompts
//   3. Remind   one reminder per open check-in, when it is time
//   4. Summaries one SummaryRun and summary per standup and report date
//   5. Retry    send queued/failed notifications with fewer than 5 attempts
// Every step is safe to repeat: the unique keys on CheckIn and SummaryRun and
// the guarded reminded_at update make a second run create nothing.

const { tx, newId } = require('./db');
const { toIso, fromIso, dateInZone, isoWeekday, localToUtcMs, addDays } = require('./tz');
const { planCheckIns } = require('./schedule');
const notify = require('./notify');

const MIN = 60 * 1000;

function loadStandup(row) { return { ...row, days: JSON.parse(row.days) }; }

function stepClose(db, now) {
  return tx(db, () => db.prepare("UPDATE check_in SET status = 'missed' WHERE status = 'open' AND closes_at <= ?").run(toIso(now)).changes);
}

function stepCreate(db, now) {
  return tx(db, () => {
    const standups = db.prepare("SELECT * FROM standup WHERE status = 'active'").all().map(loadStandup);
    if (!standups.length) return { open: 0, away: 0, prompts: [] };
    const members = db.prepare(`SELECT m.* FROM member m JOIN standup s ON s.id = m.standup_id
      WHERE s.status = 'active' AND m.reports = 1 AND m.removed_at IS NULL`).all();
    const people = {};
    for (const p of db.prepare('SELECT * FROM person').all()) people[p.id] = { ...p, active: !!p.active };
    // Today in any zone is within a day of today in UTC.
    const utcToday = dateInZone(now, 'UTC');
    const from = addDays(utcToday, -1); const to = addDays(utcToday, 1);
    const existing = new Set(db.prepare('SELECT standup_id, person_id, report_date FROM check_in WHERE report_date BETWEEN ? AND ?')
      .all(from, to).map((c) => `${c.standup_id}|${c.person_id}|${c.report_date}`));
    const outOfOffice = db.prepare('SELECT person_id, start_date, end_date FROM out_of_office WHERE end_date >= ? AND start_date <= ?').all(from, to);
    const plan = planCheckIns({ standups, members, people, existing, outOfOffice, now });

    const nowIso = toIso(now);
    const ins = db.prepare(`INSERT INTO check_in (id, standup_id, person_id, report_date, schedule_zone, prompt_at, due_at, closes_at,
      status, prompted_at, reminded_at, nudged_at, nudged_by, submitted_at, edited_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?)
      ON CONFLICT (standup_id, person_id, report_date) DO NOTHING`);
    const byId = new Map(standups.map((s) => [s.id, s]));
    const result = { open: 0, away: 0, prompts: [] };
    for (const p of plan) {
      const id = newId();
      const open = p.status === 'open';
      const r = ins.run(id, p.standup_id, p.person_id, p.report_date, p.schedule_zone, p.prompt_at, p.due_at, p.closes_at,
        p.status, open ? nowIso : null, nowIso);
      if (r.changes !== 1) continue; // created by a concurrent run
      if (!open) { result.away++; continue; }
      result.open++;
      const checkIn = db.prepare('SELECT * FROM check_in WHERE id = ?').get(id);
      result.prompts.push(notify.queuePrompt(db, { standup: byId.get(p.standup_id), person: people[p.person_id], checkIn, now }));
    }
    return result;
  });
}

function stepRemind(db, now) {
  return tx(db, () => {
    const nowIso = toIso(now);
    const rows = db.prepare(`SELECT c.*, s.reminder_minutes FROM check_in c JOIN standup s ON s.id = c.standup_id
      WHERE c.status = 'open' AND s.status = 'active' AND s.reminder_minutes IS NOT NULL
        AND c.reminded_at IS NULL AND c.prompted_at IS NOT NULL AND c.due_at > ?`).all(nowIso);
    const ids = [];
    for (const c of rows) {
      if (fromIso(c.prompted_at) + c.reminder_minutes * MIN > now) continue;
      const upd = db.prepare("UPDATE check_in SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL AND status = 'open'").run(nowIso, c.id);
      if (upd.changes !== 1) continue;
      const standup = loadStandup(db.prepare('SELECT * FROM standup WHERE id = ?').get(c.standup_id));
      const person = db.prepare('SELECT * FROM person WHERE id = ?').get(c.person_id);
      const { reminder_minutes: _r, ...checkIn } = c;
      ids.push(notify.queueReminder(db, { standup, person, checkIn: { ...checkIn, reminded_at: nowIso }, now }));
    }
    return ids;
  });
}

function stepSummaries(db, now) {
  return tx(db, () => {
    const nowIso = toIso(now);
    const out = { runs: 0, ids: [] };
    const standups = db.prepare("SELECT * FROM standup WHERE status = 'active' AND summary_time IS NOT NULL").all().map(loadStandup);
    for (const s of standups) {
      const d = dateInZone(now, s.time_zone);
      if (!s.days.includes(isoWeekday(d))) continue;
      if (now < localToUtcMs(d, s.summary_time, s.time_zone)) continue;
      const r = db.prepare(`INSERT INTO summary_run (id, standup_id, report_date, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (standup_id, report_date) DO NOTHING`).run(newId(), s.id, d, nowIso);
      if (r.changes !== 1) continue;
      out.runs++;
      out.ids.push(...notify.queueSummary(db, { standup: s, reportDate: d, now }).ids);
    }
    return out;
  });
}

// Runs the five steps with the server clock (the development clock in
// development). Returns counts for each step.
async function runJob({ db, clock, outbox }) {
  const closed = stepClose(db, clock.now());
  const created = stepCreate(db, clock.now());
  const reminders = stepRemind(db, clock.now());
  const summaries = stepSummaries(db, clock.now());
  const sent = await outbox.retryAll();
  return {
    ran_at: toIso(clock.now()),
    closed,
    created_open: created.open,
    created_away: created.away,
    prompts: created.prompts.length,
    reminders: reminders.length,
    summaries: summaries.runs,
    summary_notifications: summaries.ids.length,
    sending: sent,
  };
}

function describeRun(r) {
  return `Scheduled job ran: ${r.closed} closed as missed, ${r.created_open} check-ins opened, ${r.created_away} away, `
    + `${r.reminders} reminders, ${r.summaries} summaries; ${r.sending.attempted} notifications processed `
    + `(${r.sending.sent} sent, ${r.sending.logged} logged, ${r.sending.failed} failed).`;
}

module.exports = { runJob, describeRun, stepClose, stepCreate, stepRemind, stepSummaries };
