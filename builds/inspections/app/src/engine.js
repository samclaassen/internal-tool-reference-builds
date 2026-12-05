'use strict';
// Scoring, failure and completion rules (section 6, R2, R3) and template
// validation (R1), and the action rules (section 6, R4, R7). Pure functions:
// no database, no clock.
const { addDays } = require('./clock');

const KINDS = ['yes_no', 'rating', 'number', 'text', 'photo', 'signature'];
const KIND_LABELS = {
  yes_no: 'Yes / No', rating: 'Rating 1–5', number: 'Number', text: 'Text', photo: 'Photo', signature: 'Signature',
};
const SCORABLE = new Set(['yes_no', 'rating', 'number']);

function isScorable(q) { return SCORABLE.has(q.kind); }
function naAllowed(q) { return q.kind !== 'signature'; }

function weightOf(q) {
  if (q.weight === null || q.weight === undefined || q.weight === '') return 1;
  const w = Number(q.weight);
  return Number.isFinite(w) && w >= 0 ? w : 1;
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function questionsOf(sections) {
  const out = [];
  (sections || []).forEach((s, si) => {
    (s.questions || []).forEach((q, qi) => out.push({ ...q, sectionIndex: si, questionIndex: qi, sectionTitle: s.title }));
  });
  return out;
}

function findQuestion(sections, qid) {
  return questionsOf(sections).find((q) => q.id === qid) || null;
}

// Validate and normalise a submitted answer value for a question.
function parseValue(q, rawValue) {
  const v = rawValue === undefined || rawValue === null ? '' : String(rawValue).trim();
  switch (q.kind) {
    case 'yes_no':
      if (v === 'yes' || v === 'no') return { ok: true, value: v };
      return { ok: false, error: 'Answer Yes or No.' };
    case 'rating': {
      if (/^[1-5]$/.test(v)) return { ok: true, value: v };
      return { ok: false, error: 'Choose a rating from 1 to 5.' };
    }
    case 'number': {
      if (v === '') return { ok: false, error: 'Enter a number.' };
      const n = Number(v.replace(',', '.'));
      if (!Number.isFinite(n)) return { ok: false, error: 'Enter a number.' };
      return { ok: true, value: String(n) };
    }
    case 'text':
      if (!v) return { ok: false, error: 'Enter some text.' };
      if (v.length > 5000) return { ok: false, error: 'Text can be up to 5,000 characters.' };
      return { ok: true, value: v };
    case 'photo':
      return { ok: false, error: 'Add a photo to answer this question.' };
    case 'signature':
      return { ok: false, error: 'Sign in the signature box.' };
    default:
      return { ok: false, error: 'Unknown question type.' };
  }
}

// Section 6 failure rules.
function isFailedValue(q, value) {
  if (value === null || value === undefined || value === '') return false;
  switch (q.kind) {
    case 'yes_no': return value === 'no';
    case 'rating': return Number(value) <= 2;
    case 'number': {
      const n = Number(value);
      const min = numOrNull(q.min);
      const max = numOrNull(q.max);
      return (min !== null && n < min) || (max !== null && n > max);
    }
    default: return false;
  }
}

function evaluateAnswer(q, a, { signature } = {}) {
  const scorable = isScorable(q);
  const none = { answered: false, na: false, failed: false, scorable, possible: 0, earned: 0 };
  if (q.kind === 'signature') {
    const signed = Boolean(signature) || (a && a.value === 'signed');
    return { ...none, answered: signed };
  }
  if (!a) return none;
  if (a.not_applicable) return { ...none, answered: true, na: true };
  let answered;
  if (q.kind === 'photo') answered = (a.photos || []).length > 0;
  else answered = a.value !== null && a.value !== undefined && a.value !== '';
  if (!answered) return none;
  if (!scorable) return { ...none, answered: true };
  const w = weightOf(q);
  const failed = isFailedValue(q, a.value);
  let earned = 0;
  if (!failed) earned = q.kind === 'rating' ? (w * (Number(a.value) - 1)) / 4 : w;
  return { answered: true, na: false, failed, scorable: true, possible: w, earned };
}

function roundPercent(earned, possible) {
  if (!(possible > 0)) return null;
  return Math.round((earned * 100) / possible + 1e-9);
}

// answers: { [question_id]: answer }
function scoreInspection(sections, answers, opts = {}) {
  let earned = 0;
  let possible = 0;
  let answered = 0;
  let total = 0;
  const failed = [];
  for (const q of questionsOf(sections)) {
    total++;
    const e = evaluateAnswer(q, answers[q.id], opts);
    if (e.answered) answered++;
    possible += e.possible;
    earned += e.earned;
    if (e.failed) failed.push(q.id);
  }
  return { earned, possible, percent: roundPercent(earned, possible), failed, failedCount: failed.length, answered, total };
}

// R2: what stops an inspection from being completed.
function completionErrors(sections, answers, { signature } = {}) {
  const errors = [];
  for (const q of questionsOf(sections)) {
    const a = answers[q.id];
    if (q.kind === 'signature') {
      if (!signature) errors.push({ question_id: q.id, sectionIndex: q.sectionIndex, message: `Signature needed: “${q.text}”.` });
      continue;
    }
    const e = evaluateAnswer(q, a);
    if (!e.answered) {
      errors.push({ question_id: q.id, sectionIndex: q.sectionIndex, message: `Not answered: “${q.text}”. Answer it or mark it not applicable.` });
    } else if (e.failed && q.photo_required_on_fail && !((a && a.photos) || []).length) {
      errors.push({ question_id: q.id, sectionIndex: q.sectionIndex, message: `Photo required: “${q.text}” failed, so it needs a photo.` });
    }
  }
  return errors;
}

// Failed answers ordered for reports: high priority first, then template order.
function orderFailed(sections, failedIds) {
  const qs = questionsOf(sections).filter((q) => failedIds.includes(q.id));
  return qs.sort((a, b) => (Number(Boolean(b.high_priority)) - Number(Boolean(a.high_priority))) || 0);
}

// Blank weight means the default of 1; anything unreadable is kept as text so
// publishing reports it instead of silently scoring it as 0.
function weightInput(w) {
  if (w === '' || w === null || w === undefined) return 1;
  const n = Number(w);
  return Number.isFinite(n) ? n : String(w);
}

function normalizeQuestion(q) {
  const kind = KINDS.includes(q.kind) ? q.kind : 'yes_no';
  const failable = SCORABLE.has(kind);
  return {
    id: q.id,
    text: String(q.text || '').trim(),
    kind,
    weight: weightInput(q.weight),
    min: kind === 'number' ? numOrNull(q.min) : null,
    max: kind === 'number' ? numOrNull(q.max) : null,
    photo_required_on_fail: failable ? Boolean(q.photo_required_on_fail) : false,
    high_priority: failable ? Boolean(q.high_priority) : false,
  };
}

// R1: checks before a draft can be published.
function templateErrors(name, sections) {
  const errors = [];
  if (!String(name || '').trim()) errors.push('Give the template a name.');
  if (!sections || !sections.length) errors.push('Add at least one section.');
  let count = 0;
  let signatures = 0;
  (sections || []).forEach((s, si) => {
    const label = `Section ${si + 1}`;
    if (!String(s.title || '').trim()) errors.push(`${label} needs a title.`);
    if (!(s.questions || []).length) errors.push(`${label} (${s.title || 'untitled'}) has no questions.`);
    (s.questions || []).forEach((q, qi) => {
      count++;
      const ql = `${label}, question ${qi + 1}`;
      if (!String(q.text || '').trim()) errors.push(`${ql} needs text.`);
      if (!KINDS.includes(q.kind)) errors.push(`${ql} has an unknown type.`);
      const w = Number(q.weight);
      if (!Number.isFinite(w) || w < 0 || w > 1000) errors.push(`${ql}: weight must be a number from 0 to 1000.`);
      if (q.kind === 'number') {
        if (q.min === null && q.max === null) errors.push(`${ql}: a number question needs a minimum, a maximum or both.`);
        if (q.min !== null && q.max !== null && q.min > q.max) errors.push(`${ql}: minimum is above maximum.`);
      }
      if (q.kind === 'signature') signatures++;
    });
  });
  if (sections && sections.length && count === 0) errors.push('Add at least one question.');
  if (signatures > 1) errors.push('A template can ask for one signature only.');
  return errors;
}

// ---- Actions (section 6, R4, R7) -------------------------------------------

// Section 6: every failed answer creates one action, titled with the question,
// due action_due_days_high days after completion for high-priority questions
// and action_due_days_normal otherwise. completedOn is the completion date in
// the company time zone (YYYY-MM-DD). Template order is kept, so the same
// question text in two sections gives two actions, one per answer.
function actionsForFailures(sections, failedIds, { completedOn, dueDaysHigh, dueDaysNormal }) {
  const failed = new Set(failedIds);
  return questionsOf(sections).filter((q) => failed.has(q.id)).map((q) => {
    const priority = q.high_priority ? 'high' : 'normal';
    const days = Number(priority === 'high' ? dueDaysHigh : dueDaysNormal) || 0;
    return { question_id: q.id, title: q.text, priority, due_on: addDays(completedOn, days) };
  });
}

// R7: a repeat failure is a question that failed now and also failed in the
// previous completed inspection from the same template at the same site.
function repeatFailureIds(currentFailedIds, previousFailedIds) {
  const prev = new Set(previousFailedIds || []);
  return (currentFailedIds || []).filter((id) => prev.has(id));
}

// R4: open actions past due_on are overdue (today is the company-time date).
function isOverdue(action, today) {
  return Boolean(action && action.status === 'open' && action.due_on && action.due_on < today);
}
function isDueToday(action, today) {
  return Boolean(action && action.status === 'open' && action.due_on === today);
}

// R4: closing needs a note, and a photo for high-priority actions.
function closeErrors(action, { note, photoCount }) {
  const errors = [];
  if (!String(note || '').trim()) errors.push('Add a note saying what was done to fix it.');
  if (action.priority === 'high' && !(photoCount > 0)) errors.push('Add a photo of the fix. High-priority actions need one to close.');
  return errors;
}

// Order for the Actions screen: overdue first, then open, then done; then by
// site name, then due date (done: most recently closed first).
function actionStateRank(action, today) {
  if (isOverdue(action, today)) return 0;
  return action.status === 'open' ? 1 : 2;
}
function sortActions(list, today, siteNameOf) {
  const num = (a) => Number(String(a.number).slice(2)) || 0;
  return [...list].sort((a, b) => {
    const r = actionStateRank(a, today) - actionStateRank(b, today);
    if (r) return r;
    const s = String(siteNameOf(a.site_id)).localeCompare(String(siteNameOf(b.site_id)));
    if (s) return s;
    if (a.status === 'done' && b.status === 'done') return String(b.done_at || '').localeCompare(String(a.done_at || '')) || num(b) - num(a);
    return String(a.due_on).localeCompare(String(b.due_on)) || num(a) - num(b);
  });
}

module.exports = {
  actionsForFailures, repeatFailureIds, isOverdue, isDueToday, closeErrors, actionStateRank, sortActions,
  KINDS, KIND_LABELS, SCORABLE, isScorable, naAllowed, weightOf, questionsOf, findQuestion, parseValue,
  isFailedValue, evaluateAnswer, scoreInspection, roundPercent, completionErrors, orderFailed,
  normalizeQuestion, templateErrors, numOrNull,
};
