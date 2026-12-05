'use strict';
// Section 12: writing notifications to the outbox. Every function here only
// INSERTs rows (status queued) and is called inside the transaction of the
// action or job step that causes it (R17). Sending happens after the commit
// (src/outbox.js).

const { newId } = require('./db');
const { toIso, fromIso, dateInZone, timeInZone } = require('./tz');
const { fmtDate } = require('./format');
const { loadDayStatus } = require('./daystatus');

function appUrl() {
  return (process.env.APP_URL || `http://localhost:${process.env.PORT || 3101}`).replace(/\/+$/, '');
}
const yearIn = (now, zone) => Number(dateInZone(now, zone).slice(0, 4));
const slackTo = (standup) => `Slack: ${standup.name}`;

function insertNotification(db, now, n) {
  const id = newId();
  db.prepare(`INSERT INTO notification (id, channel, kind, standup_id, person_id, "to", check_in_id, subject, body,
    status, attempts, last_error, created_at, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, NULL, ?, NULL)`)
    .run(id, n.channel, n.kind, n.standup_id || null, n.person_id || null, n.to, n.check_in_id || null, n.subject, n.body, toIso(now));
  return id;
}

function openBlocker(db, standupId, personId) {
  return db.prepare("SELECT * FROM blocker WHERE standup_id = ? AND person_id = ? AND status = 'open'").get(standupId, personId) || null;
}

// ---------- prompt, reminder, nudge (email to the check-in's person) ----------
function checkInLink(checkIn) { return `${appUrl()}/checkins/${checkIn.id}`; }
function dueText(checkIn) {
  const zone = checkIn.schedule_zone;
  return `${timeInZone(fromIso(checkIn.due_at), zone)} (${zone})`;
}

function queuePrompt(db, { standup, person, checkIn, now }) {
  const zone = checkIn.schedule_zone;
  const date = fmtDate(checkIn.report_date, yearIn(now, zone));
  const subject = `${standup.name} for ${date}: post your update by ${dueText(checkIn)}`;
  const lines = [`Hi ${person.name},`, '', `Your ${standup.name} check-in for ${date} is open. Post your update by ${dueText(checkIn)}.`];
  const b = openBlocker(db, standup.id, person.id);
  if (b) lines.push('', `Still blocked? ${b.text}`);
  lines.push('', `Post your update: ${checkInLink(checkIn)}`);
  return insertNotification(db, now, {
    channel: 'email', kind: 'prompt', standup_id: standup.id, person_id: person.id, to: person.email,
    check_in_id: checkIn.id, subject, body: lines.join('\n'),
  });
}

function queueReminder(db, { standup, person, checkIn, now }) {
  const zone = checkIn.schedule_zone;
  const date = fmtDate(checkIn.report_date, yearIn(now, zone));
  const subject = `Reminder: ${standup.name} for ${date} is due at ${dueText(checkIn)}`;
  const body = [`Hi ${person.name},`, '', `Your ${standup.name} update for ${date} is due at ${dueText(checkIn)}.`,
    '', `Post your update: ${checkInLink(checkIn)}`].join('\n');
  return insertNotification(db, now, {
    channel: 'email', kind: 'reminder', standup_id: standup.id, person_id: person.id, to: person.email,
    check_in_id: checkIn.id, subject, body,
  });
}

function queueNudge(db, { standup, person, checkIn, actor, now }) {
  const date = fmtDate(checkIn.report_date, yearIn(now, checkIn.schedule_zone));
  const subject = `${actor.name} is waiting for your ${standup.name} update for ${date}`;
  const body = [`Hi ${person.name},`, '', `${actor.name} is waiting for your ${standup.name} update for ${date}. It is due at ${dueText(checkIn)}.`,
    '', `Post your update: ${checkInLink(checkIn)}`].join('\n');
  return insertNotification(db, now, {
    channel: 'email', kind: 'nudge', standup_id: standup.id, person_id: person.id, to: person.email,
    check_in_id: checkIn.id, subject, body,
  });
}

// ---------- report post (Slack) ----------
// answers: [{ question, answer }] in position order; empty optional answers
// are skipped.
function answerLines(answers) {
  const out = [];
  for (const a of answers) {
    if (!a.answer) continue;
    out.push(a.question, ...String(a.answer).split('\n').map((l) => `  ${l}`));
  }
  return out;
}

function queueReportPost(db, { standup, person, checkIn, status, answers, now }) {
  if (!standup.slack_webhook_url) return null;
  const date = fmtDate(checkIn.report_date, yearIn(now, standup.time_zone));
  const subject = `${person.name} posted ${standup.name} for ${date}${status === 'late' ? ' (late)' : ''}`;
  const body = [subject, ...answerLines(answers)].join('\n');
  return insertNotification(db, now, {
    channel: 'slack', kind: 'report_post', standup_id: standup.id, person_id: null, to: slackTo(standup),
    check_in_id: checkIn.id, subject, body,
  });
}

// ---------- blockers (email) ----------
// The standup's active managers (not removed, person active), except the reporter.
function activeManagers(db, standupId) {
  return db.prepare(`SELECT p.* FROM member m JOIN person p ON p.id = m.person_id
    WHERE m.standup_id = ? AND m.is_manager = 1 AND m.removed_at IS NULL AND p.active = 1 ORDER BY p.name COLLATE NOCASE`).all(standupId);
}

function queueBlockerOpened(db, { standup, reporter, text, reportDate, checkInId, now }) {
  const ids = [];
  for (const m of activeManagers(db, standup.id)) {
    if (m.id === reporter.id) continue;
    const date = fmtDate(reportDate, yearIn(now, m.time_zone));
    const subject = `New blocker in ${standup.name}: ${reporter.name}`;
    const body = [`${reporter.name} reported a new blocker in ${standup.name} on ${date}:`, '', text,
      '', `See the open blockers: ${appUrl()}/blockers`].join('\n');
    ids.push(insertNotification(db, now, {
      channel: 'email', kind: 'blocker_opened', standup_id: standup.id, person_id: m.id, to: m.email,
      check_in_id: checkInId, subject, body,
    }));
  }
  return ids;
}

function queueBlockerResolved(db, { standup, blocker, person, resolver, note, now }) {
  if (!person.active) return null;
  const year = yearIn(now, person.time_zone);
  const subject = `${resolver.name} resolved your blocker in ${standup.name}`;
  const lines = [`${resolver.name} resolved your blocker in ${standup.name}:`, '',
    `${blocker.text} (since ${fmtDate(blocker.opened_on, year)})`];
  if (note) lines.push('', `Note: ${note}`);
  lines.push('', `See your blockers: ${appUrl()}/blockers?tab=resolved`);
  return insertNotification(db, now, {
    channel: 'email', kind: 'blocker_resolved', standup_id: standup.id, person_id: person.id, to: person.email,
    check_in_id: null, subject, body: lines.join('\n'),
  });
}

// ---------- daily summary (email + Slack) ----------
// The summary text for one report date, built with the section 7 day status
// at the moment of building. zone: the zone for submission times in the
// reports (the recipient's, or the standup's for Slack).
function summaryText(db, standup, reportDate, status, zone, now) {
  const year = yearIn(now, zone);
  const subject = `${standup.name}, ${fmtDate(reportDate, year)}: ${status.line}`;
  const lines = [subject];
  const names = (list) => list.map((e) => e.name).join(', ');
  if (status.reported.length) lines.push(`Reported: ${names(status.reported)}`);
  if (status.waiting.length) lines.push(`Waiting: ${names(status.waiting)}`);
  if (status.missed.length) lines.push(`Missed: ${names(status.missed)}`);
  if (status.away.length) lines.push(`Away: ${names(status.away)}`);
  const blockers = db.prepare(`SELECT b.*, p.name AS person_name FROM blocker b JOIN person p ON p.id = b.person_id
    WHERE b.standup_id = ? AND b.status = 'open' ORDER BY b.opened_on, b.opened_at, p.name COLLATE NOCASE`).all(standup.id);
  if (blockers.length) {
    lines.push('Open blockers:');
    for (const b of blockers) lines.push(`- ${b.person_name} (since ${fmtDate(b.opened_on, year)}): ${b.text}`);
  }
  // Then each report, as in the feed.
  const positions = {};
  for (const q of db.prepare('SELECT id, position FROM question WHERE standup_id = ?').all(standup.id)) positions[q.id] = q.position;
  for (const e of status.reported) {
    const c = e.check_in;
    const ms = fromIso(c.submitted_at);
    const localDate = dateInZone(ms, zone);
    let head = `${e.name} · ${localDate === reportDate ? '' : `${fmtDate(localDate, year)} `}${timeInZone(ms, zone)}`;
    if (c.status === 'late') head += ' · Late';
    if (c.edited_at) head += ' · edited';
    const answers = db.prepare('SELECT * FROM answer WHERE check_in_id = ?').all(c.id)
      .sort((a, b) => (positions[a.question_id] || 0) - (positions[b.question_id] || 0))
      .map((a) => ({ question: a.question_text, answer: a.kind === 'choice' ? (a.choice || '') : (a.text || '') }));
    lines.push('', head, ...answerLines(answers));
  }
  return { subject, body: lines.join('\n') };
}

// Recipients: active members with email_summary ticked who are not out of
// office on the report date; plus the Slack channel when a webhook is saved.
function queueSummary(db, { standup, reportDate, now }) {
  const status = loadDayStatus(db, standup, reportDate, now);
  const recipients = db.prepare(`SELECT p.* FROM member m JOIN person p ON p.id = m.person_id
    WHERE m.standup_id = ? AND m.email_summary = 1 AND m.removed_at IS NULL AND p.active = 1
      AND NOT EXISTS (SELECT 1 FROM out_of_office o WHERE o.person_id = p.id AND o.start_date <= ? AND o.end_date >= ?)
    ORDER BY p.name COLLATE NOCASE`).all(standup.id, reportDate, reportDate);
  const ids = [];
  for (const p of recipients) {
    const { subject, body } = summaryText(db, standup, reportDate, status, p.time_zone, now);
    ids.push(insertNotification(db, now, {
      channel: 'email', kind: 'summary', standup_id: standup.id, person_id: p.id, to: p.email, subject, body,
    }));
  }
  if (standup.slack_webhook_url) {
    const { subject, body } = summaryText(db, standup, reportDate, status, standup.time_zone, now);
    ids.push(insertNotification(db, now, {
      channel: 'slack', kind: 'summary', standup_id: standup.id, person_id: null, to: slackTo(standup), subject, body,
    }));
  }
  return { ids, status };
}

module.exports = {
  insertNotification, queuePrompt, queueReminder, queueNudge, queueReportPost, queueBlockerOpened,
  queueBlockerResolved, queueSummary, summaryText, activeManagers, appUrl,
};
