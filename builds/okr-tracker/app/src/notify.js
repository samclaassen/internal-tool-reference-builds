'use strict';
// Email composition (section 10) and the outbox mailer. Every email is
// written to the notification table first, then handed to the mailer. With
// no provider configured the status becomes "logged" and nothing is sent.

const { formatValue } = require('./engine');
const { dateInTz, formatDateStr } = require('./time');

const FIELD_LABELS = { start: 'Start', target: 'Target' };

function endSentence(s) {
  const t = String(s).trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/**
 * R5 sentence shown on the key result and in the email:
 * "Target changed from 12% to 11% on Oct 20 by Priya Rao: price change made 12% unrealistic."
 */
function changeSentence(tc, kr, byName, tz) {
  const fmt = (x) => formatValue(x, kr.metric, kr.unit);
  const day = formatDateStr(dateInTz(new Date(tc.at), tz), false);
  return endSentence(`${FIELD_LABELS[tc.field]} changed from ${fmt(tc.old_x100)} to ${fmt(tc.new_x100)} on ${day} by ${byName}: ${tc.reason}`);
}

/**
 * The target-changed email for one recipient.
 * changes: TargetChange rows written by one save (start and/or target).
 * progress: { pct, paceLabel } after the change (R3, from the shared engine).
 */
function targetChangedEmail({ recipient, actorName, kr, objective, cycle, changes, progress, tz, appUrl }) {
  const fmt = (x) => formatValue(x, kr.metric, kr.unit);
  const main = changes.find((c) => c.field === 'target') || changes[0];
  const subject = `${FIELD_LABELS[main.field]} changed: ${kr.title} (${fmt(main.old_x100)} to ${fmt(main.new_x100)})`;
  const lines = [
    `Hi ${recipient.name.split(' ')[0]},`,
    '',
    `${actorName} changed a key result in ${cycle.name}.`,
    '',
    `Key result: ${kr.title}`,
    `Objective: ${objective.title}`,
    '',
    ...changes.map((c) => changeSentence(c, kr, actorName, tz)),
    '',
    `Start ${fmt(kr.start_x100)}, target ${fmt(kr.target_x100)}, current ${fmt(kr.current_x100)}.`,
    `Progress is now ${progress.pct}% (${progress.paceLabel}).`,
    '',
    `Open the key result: ${appUrl || ''}/key-results/${kr.id}`,
  ];
  return { subject, body: lines.join('\n') };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const firstName = (p) => p.name.split(' ')[0];
const daysText = (it) => (it.neverCheckedIn || !it.kr.last_check_in_at ? `never checked in (${plural(it.days, 'day', 'days')} since the cycle started)` : `last check-in ${plural(it.days, 'day', 'days')} ago`);

/** R8 reminder for one person: "2 key results need a check-in". */
function reminderEmail({ recipient, cycle, items, appUrl }) {
  const n = items.length;
  const subject = `${plural(n, 'key result', 'key results')} ${n === 1 ? 'needs' : 'need'} a check-in`;
  const lines = [
    `Hi ${firstName(recipient)},`,
    '',
    `${n === 1 ? 'This key result' : 'These key results'} in ${cycle.name} ${n === 1 ? 'has' : 'have'} had no check-in for 7 days or more:`,
    '',
  ];
  for (const it of items) {
    lines.push(`- ${it.kr.title} (${it.objective.title}): ${daysText(it)}.`);
    if (it.standIn) lines.push(`  ${it.ownerName} owns it but is inactive, so you get this reminder as the ${it.standIn} until it is reassigned.`);
    lines.push(`  Check in: ${appUrl || ''}/key-results/${it.kr.id}/check-in`);
  }
  lines.push('', `All your check-ins: ${appUrl || ''}/check-ins`);
  return { subject, body: lines.join('\n') };
}

/** R9 summary subject: "Q4 2026, day 16 of 92: 1 key result behind pace, 2 at risk". */
function summarySubject(cycle, facts) {
  let s = `${cycle.name}, day ${facts.elapsed.day} of ${facts.elapsed.total}: ${plural(facts.behind.length, 'key result', 'key results')} behind pace, ${facts.atRisk.length} at risk`;
  if (facts.offTrack.length) s += `, ${facts.offTrack.length} off track`;
  return s;
}

function summaryEmail({ recipient, cycle, facts, appUrl }) {
  const fmt = (kr) => formatValue(kr.current_x100, kr.metric, kr.unit);
  const krLine = (x, extra) => `- ${x.kr.title} (${x.objective.title}, owner ${x.ownerName}): ${x.pct}%${extra ? `, ${extra}` : ''}`;
  const CONF = { at_risk: 'At risk', off_track: 'Off track' };
  const lines = [
    `Hi ${firstName(recipient)},`,
    '',
    `Here is the ${cycle.name} summary for day ${facts.elapsed.day} of ${facts.elapsed.total} (about ${facts.expectedPct}% of the cycle has passed).`,
    '',
    `Overall progress: ${facts.overallPct}% (the average of ${plural(facts.objectiveRows.length, 'objective', 'objectives')}).`,
    ...facts.objectiveRows.map((r) => `- ${r.objective.title}: ${r.pct}%`),
    '',
    `Behind pace (${facts.behind.length}):`,
    ...(facts.behind.length ? facts.behind.map((x) => krLine(x, `now ${fmt(x.kr)}, expected about ${facts.expectedPct}% by now`)) : ['- None']),
    '',
    `At risk or off track (${facts.atRisk.length + facts.offTrack.length}):`,
    ...([...facts.atRisk, ...facts.offTrack].length
      ? [...facts.atRisk, ...facts.offTrack].map((x) => krLine(x, CONF[x.kr.confidence]))
      : ['- None']),
    '',
    `Not checked in for 7 days (${facts.stale.length}):`,
    ...(facts.stale.length ? facts.stale.map((x) => krLine(x, daysText(x))) : ['- None']),
    '',
    `Open the OKRs: ${appUrl || ''}/?cycle=${cycle.id}`,
  ];
  return { subject: summarySubject(cycle, facts), body: lines.join('\n') };
}

/** "Q4 2026 closed: final scores" to everyone active. scores from cycles.closingScores. */
function cycleClosedEmail({ recipient, cycle, scores, carried, nextCycle, actorName, formatScore, appUrl }) {
  const lines = [
    `Hi ${firstName(recipient)},`,
    '',
    `${actorName} closed ${cycle.name}. Final scores (0.0 to 1.0):`,
    '',
  ];
  for (const s of scores) {
    lines.push(`- ${s.objective.title}: ${s.finalScoreBp === null ? 'no score' : formatScore(s.finalScoreBp)}`);
    for (const k of s.krs) lines.push(`    ${k.kr.title}: ${Math.floor((k.finalBp + 50) / 100)}%`);
  }
  if (carried.length) {
    lines.push('', `Carried forward to ${nextCycle.name} (${plural(carried.length, 'key result', 'key results')}):`);
    for (const c of carried) {
      lines.push(`- ${c.title}: start ${formatValue(c.start_x100, c.metric, c.unit)}, target ${formatValue(c.target_x100, c.metric, c.unit)}`);
    }
  }
  lines.push('', `See the final scores: ${appUrl || ''}/?cycle=${cycle.id}`);
  return { subject: `${cycle.name} closed: final scores`, body: lines.join('\n') };
}

/**
 * Mailer. Provider, in order: an injected sendEmail function (tests), or
 * EMAIL_WEBHOOK_URL (POSTs JSON { to, subject, body }). Otherwise none.
 */
function createMailer({ sendEmail, webhookUrl, log = console.log } = {}) {
  let send = null;
  if (typeof sendEmail === 'function') send = sendEmail;
  else if (webhookUrl) {
    send = async (msg) => {
      const res = await fetch(webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg) });
      if (!res.ok) throw new Error(`Email provider answered HTTP ${res.status}`);
    };
  }
  return { configured: !!send, send, log };
}

module.exports = {
  changeSentence, targetChangedEmail, createMailer, FIELD_LABELS,
  reminderEmail, summaryEmail, summarySubject, cycleClosedEmail,
};
