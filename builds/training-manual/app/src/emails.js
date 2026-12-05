'use strict';
// Section 10 email texts: assignment and policy re-signing (Phase 2); due soon, overdue,
// verification due and the Monday digest (Phase 3). Pure functions.
const { fmtDate, daysBetween } = require('./dates');

function firstName(name) {
  return String(name || '').split(' ')[0] || 'there';
}

function link(baseUrl, subjectId) {
  return `${String(baseUrl || '').replace(/\/+$/, '')}/subjects/${encodeURIComponent(subjectId)}`;
}

// "New training: Espresso basics (due Oct 26)"
function assigned({ person, subject, dueOn, today, company, baseUrl }) {
  const due = fmtDate(dueOn, today);
  const what = subject.kind === 'policy' ? `a policy to read and sign (version ${subject.version || 1})` : 'a process to learn';
  return {
    subject: `New training: ${subject.title} (due ${due})`,
    body: [
      `Hi ${firstName(person.name)},`,
      '',
      `You have new training at ${company}: ${subject.title}, ${what}.`,
      `Please complete it by ${due}.`,
      '',
      `Open it here: ${link(baseUrl, subject.id)}`,
    ].join('\n'),
  };
}

// "Please read and sign: Cash handling policy, version 3"
function resign({ person, subject, version, changeNote, dueOn, today, company, baseUrl }) {
  const due = fmtDate(dueOn, today);
  return {
    subject: `Please read and sign: ${subject.title}, version ${version}`,
    body: [
      `Hi ${firstName(person.name)},`,
      '',
      `${company} has published version ${version} of the ${subject.title}. Everyone assigned to it must read and sign this version.`,
      changeNote ? `What changed: ${changeNote}` : null,
      '',
      dueOn < today ? `Your training on this policy is overdue (it was due ${due}).` : `Please sign it by ${due}.`,
      '',
      `Open it here: ${link(baseUrl, subject.id)}`,
    ].filter((l) => l !== null).join('\n'),
  };
}

function root(baseUrl) {
  return String(baseUrl || '').replace(/\/+$/, '');
}

// "Due in 2 days: Espresso basics" ("Due tomorrow", "Due today" when the job runs later in the window).
function dueSoon({ person, subject, dueOn, today, company, baseUrl }) {
  const days = daysBetween(today, dueOn);
  const when = days <= 0 ? 'Due today' : days === 1 ? 'Due tomorrow' : `Due in ${days} days`;
  const what = subject.kind === 'policy' ? 'read and sign' : 'complete';
  return {
    subject: `${when}: ${subject.title}`,
    body: [
      `Hi ${firstName(person.name)},`,
      '',
      `A reminder from ${company}: please ${what} ${subject.title} by ${fmtDate(dueOn, today)}.`,
      '',
      `Open it here: ${link(baseUrl, subject.id)}`,
    ].join('\n'),
  };
}

// "Overdue: Food safety policy"
function overdue({ person, subject, dueOn, today, company, baseUrl }) {
  const what = subject.kind === 'policy' ? 'read and sign it' : 'complete it';
  return {
    subject: `Overdue: ${subject.title}`,
    body: [
      `Hi ${firstName(person.name)},`,
      '',
      `Your ${company} training ${subject.title} was due ${fmtDate(dueOn, today)} and is now overdue.`,
      `Please ${what} as soon as you can.`,
      '',
      `Open it here: ${link(baseUrl, subject.id)}`,
    ].join('\n'),
  };
}

// "Time to review: Opening checklist (last verified Apr 10)"
function verificationDue({ owner, subject, verifiedOn, dueOn, today, baseUrl, reminder }) {
  const ago = daysBetween(verifiedOn, today);
  return {
    subject: `Time to review: ${subject.title} (last verified ${fmtDate(verifiedOn, today)})`,
    body: [
      `Hi ${firstName(owner.name)},`,
      '',
      `${subject.title} was last verified ${ago} day${ago === 1 ? '' : 's'} ago (${fmtDate(verifiedOn, today)}). It is reviewed every ${subject.verify_every_days} days, so it was due for review on ${fmtDate(dueOn, today)}.`,
      'Please check that it still matches how the work is done, update it if needed, and mark it as verified.',
      reminder ? 'You will get this reminder every week until it is verified.' : 'If it is not verified, you will be reminded every week.',
      '',
      `Review it here: ${root(baseUrl)}/editor/${encodeURIComponent(subject.id)}`,
    ].join('\n'),
  };
}

// "Team training: 2 overdue, 1 needs signature"
function digest({ manager, overdueItems, signatureItems, today, baseUrl }) {
  const parts = [`${overdueItems.length} overdue`];
  if (signatureItems.length) parts.push(`${signatureItems.length} needs signature`);
  const line = (it) => `- ${it.person.name}: ${it.subject.title} (due ${fmtDate(it.dueOn, today)}${it.dueOn < today ? `, ${daysBetween(it.dueOn, today)} days overdue` : ''})`;
  return {
    subject: `Team training: ${parts.join(', ')}`,
    body: [
      `Hi ${firstName(manager.name)},`,
      '',
      `Your team's training this week (${fmtDate(today, today)}):`,
      '',
      'Overdue:',
      ...overdueItems.map(line),
      ...(signatureItems.length ? ['', 'Needs signature:', ...signatureItems.map(line)] : []),
      '',
      `Team progress: ${root(baseUrl)}/team`,
    ].join('\n'),
  };
}

module.exports = { assigned, resign, dueSoon, overdue, verificationDue, digest };
