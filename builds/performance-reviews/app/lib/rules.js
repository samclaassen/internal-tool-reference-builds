'use strict';
// Pure business rules: ratings, R1 launch eligibility, R2 visibility, R3 submissions.
const { isDateStr, isPast, fmtDate, fmtShort, localDate } = require('./time');

const COMPETENCY_LABELS = { 1: 'Needs improvement', 2: 'Developing', 3: 'Solid', 4: 'Strong', 5: 'Exceptional' };
const OVERALL_LABELS = {
  1: 'Does not meet expectations', 2: 'Partially meets expectations', 3: 'Meets expectations',
  4: 'Exceeds expectations', 5: 'Far exceeds expectations',
};
const OVERALL_QUESTION_ID = 'overall';
const TEXT_MIN = 20;
const TEXT_MAX = 4000;

function isOverallQuestion(q) { return q && q.id === OVERALL_QUESTION_ID; }
function ratingLabels(q) { return isOverallQuestion(q) ? OVERALL_LABELS : COMPETENCY_LABELS; }
function ratingText(q, n) { return n ? `${n}, ${ratingLabels(q)[n]}` : ''; }
function finalRating(review) {
  return review.calibrated_rating != null ? review.calibrated_rating : (review.overall_rating != null ? review.overall_rating : null);
}

const SECTION_AUDIENCES = { self: ['self', 'both'], manager: ['manager', 'both'], peer: ['peer'] };
function questionsFor(questions, section) {
  const aud = SECTION_AUDIENCES[section] || [];
  return questions.filter((q) => aud.includes(q.audience));
}

function firstName(name) { return String(name || '').trim().split(/\s+/)[0] || ''; }
function possessive(pronouns) { return pronouns === 'he' ? 'his' : pronouns === 'she' ? 'her' : 'their'; }
function peerQuestionText(text, employeeName) { return String(text).replace(/\{name\}/g, firstName(employeeName)); }

function selfNotSubmittedMessage(employee) {
  return `${firstName(employee.name)} hasn't submitted ${possessive(employee.pronouns)} self review yet.`;
}
function refusalMessage(employee) {
  return `You can't open this review: you are neither ${employee.name}'s manager nor an admin.`;
}

// R3: validate answers for one section. input maps question id -> raw string.
// When submit is false (a draft) required answers may be missing and short
// texts are allowed, but nothing may exceed the limits.
function validateAnswers(questions, input, { submit }) {
  const values = {};
  const errors = [];
  for (const q of questions) {
    const raw = input[q.id] == null ? '' : String(input[q.id]);
    if (q.kind === 'rating') {
      const s = raw.trim();
      if (s === '') {
        values[q.id] = { rating: null, text: null };
        if (submit && q.required) errors.push({ questionId: q.id, message: `"${q.text}" needs a rating from 1 to 5.` });
        continue;
      }
      const n = Number(s);
      if (!Number.isInteger(n) || n < 1 || n > 5) {
        values[q.id] = { rating: null, text: null };
        errors.push({ questionId: q.id, message: `"${q.text}" must be a whole number from 1 to 5.` });
        continue;
      }
      values[q.id] = { rating: n, text: null };
    } else {
      const t = raw.replace(/\r\n/g, '\n').trim();
      values[q.id] = { rating: null, text: t === '' ? null : t };
      if (t.length > TEXT_MAX) {
        errors.push({ questionId: q.id, message: `"${q.text}" can be at most ${TEXT_MAX.toLocaleString('en-US')} characters (it has ${t.length.toLocaleString('en-US')}).` });
      } else if (submit && q.required && t.length === 0) {
        errors.push({ questionId: q.id, message: `"${q.text}" is required.` });
      } else if (submit && q.required && t.length < TEXT_MIN) {
        errors.push({ questionId: q.id, message: `"${q.text}" needs at least ${TEXT_MIN} characters (it has ${t.length}).` });
      }
    }
  }
  return { values, errors };
}

// R2: what a viewer may see of a review (section 6 table).
// ctx: { reviewIsReleased, peerSubmittedCount, cycle, isPeer }
function visibility(review, viewer, cycle, { peerSubmittedCount = 0, isPeer = false } = {}) {
  const v = {
    canOpen: false, role: 'none', selfSection: false, selfForm: false,
    peerAllNamed: false, peerOwn: false, peerSharedAnonymous: false,
    managerSection: false, calibration: false, finalRating: false, peerRequestList: false,
  };
  if (!viewer || !review) return v;
  const released = !!review.released_at;
  if (viewer.id === review.employee_id) {
    // An employee viewing their own review always gets the employee column,
    // even if they are also an admin.
    v.canOpen = true; v.role = 'employee';
    v.selfSection = true; v.selfForm = true;
    v.peerSharedAnonymous = released && !!cycle && !!cycle.share_peer_feedback
      && peerSubmittedCount >= Math.max(1, Number(cycle.peer_min_for_sharing || 2));
    v.managerSection = released;
    v.calibration = false;
    v.finalRating = released;
    return v;
  }
  const isManager = viewer.id === review.manager_id;
  const isAdmin = viewer.role === 'admin' && !!viewer.active;
  if (isManager || isAdmin) {
    v.canOpen = true; v.role = isManager ? 'manager' : 'admin';
    v.selfSection = review.self_status === 'submitted';
    v.peerAllNamed = true; // only submitted peer answers are ever listed
    v.managerSection = isManager ? true : review.manager_status === 'submitted';
    v.calibration = true;
    v.finalRating = true;
    v.peerRequestList = true;
    return v;
  }
  if (isPeer) {
    // A peer sees only their own peer feedback, on the separate peer feedback
    // page (/reviews/<id>/peer). The review page itself stays closed to peers
    // (section 6 worked example: "Kai opens Ivy's review: Refused").
    v.role = 'peer';
    v.peerOwn = true;
  }
  return v;
}

// R1: who gets a review at launch.
function eligibleForLaunch(people, cutoff) {
  return people.filter((p) => p.active && p.manager_id && p.start_date && p.start_date <= cutoff);
}

function validateCycleFields(c) {
  const errors = [];
  if (!String(c.name || '').trim()) errors.push('Name is required.');
  if (!c.template_id) errors.push('Choose a template.');
  const dateFields = [
    ['start_date_cutoff', 'Start date cutoff'], ['self_due', 'Self review due'], ['peer_due', 'Peer feedback due'],
    ['manager_due', 'Manager review due'], ['release_on', 'Release on'],
  ];
  for (const [k, label] of dateFields) if (!isDateStr(c[k])) errors.push(`${label} must be a date (YYYY-MM-DD).`);
  const n = Number(c.peer_min_for_sharing);
  if (!Number.isInteger(n) || n < 1 || n > 10) errors.push('Minimum peers for sharing must be a whole number from 1 to 10.');
  return errors;
}

// Section 7: self_due before peer_due, peer_due no later than manager_due, manager_due before release_on.
function validateCycleDateOrder(c) {
  const errors = [];
  if (!(c.self_due < c.peer_due)) errors.push('Self review due must be before peer feedback due.');
  if (!(c.peer_due <= c.manager_due)) errors.push('Peer feedback due must be no later than manager review due.');
  if (!(c.manager_due < c.release_on)) errors.push('Manager review due must be before release on.');
  return errors;
}

// R3 + section 7: can this viewer save or submit the self section right now?
function selfEditState(review, cycle, viewer) {
  if (!viewer || viewer.id !== review.employee_id) {
    return { ok: false, reason: 'Only the employee can write their self review.' };
  }
  if (!cycle || cycle.status !== 'active') return { ok: false, reason: 'This review cycle is not open.' };
  if (review.released_at) return { ok: false, reason: 'This review has been released and is read-only.' };
  if (review.acknowledged_at) return { ok: false, reason: 'This review has been acknowledged and is read-only.' };
  if (review.self_status === 'submitted') return { ok: false, reason: 'Your self review is submitted and read-only. Only people operations can reopen it.' };
  return { ok: true };
}

function validateQuestions(questions) {
  const errors = [];
  const ids = new Set();
  for (const q of questions) {
    if (!q.id || !/^[a-z0-9_]{1,40}$/.test(q.id)) errors.push(`Question id "${q.id}" must be lowercase letters, digits or underscores.`);
    if (ids.has(q.id)) errors.push(`Question id "${q.id}" is used twice.`);
    ids.add(q.id);
    if (!String(q.text || '').trim()) errors.push('Every question needs text.');
    if (!['text', 'rating'].includes(q.kind)) errors.push(`Question "${q.text}" has an unknown kind.`);
    if (!['self', 'manager', 'both', 'peer'].includes(q.audience)) errors.push(`Question "${q.text}" has an unknown audience.`);
    if (q.audience === 'peer' && q.kind !== 'text') errors.push(`Peer question "${q.text}" must be a text question.`);
  }
  const overall = questions.find(isOverallQuestion);
  if (!overall) errors.push('A template needs the Overall rating question.');
  else if (overall.kind !== 'rating' || overall.audience !== 'manager' || !overall.required) errors.push('The Overall rating question must be a required manager rating.');
  return errors;
}

// ---------- Phase 2: peers (R5) ----------
const PEER_MAX = 3;
const REASON_MAX = 500;
// Requests that use one of the employee's three peer slots. A request the
// manager declined frees its slot; one the peer declined does not (so the
// employee cannot tell from the form who declined).
const PEER_SLOT_STATUSES = ['proposed', 'approved', 'submitted', 'peer_declined'];

// Is the peer window open? Peers can be proposed, approved and answered only
// while the cycle is active, the review is not released, and peer_due has not ended.
function peerWindowState(review, cycle, now) {
  if (!cycle || cycle.status !== 'active') return { ok: false, reason: 'This review cycle is not open.' };
  if (review && review.released_at) return { ok: false, reason: 'This review has been released and is read-only.' };
  if (isPast(cycle.peer_due, now)) return { ok: false, closed: true, reason: `Peer feedback closed at the end of ${fmtDate(cycle.peer_due)}.` };
  return { ok: true };
}

// Section 7 "Propose peers": 1 to 3 active people, not themselves and not their manager.
// candidates: Person rows for the chosen ids (undefined for unknown ids).
function validateProposal({ review, chosenIds, candidates, existing }) {
  const errors = [];
  const ids = chosenIds.filter(Boolean);
  if (ids.length === 0) errors.push('Choose at least one peer.');
  if (new Set(ids).size !== ids.length) errors.push('Choose each peer only once.');
  const used = existing.filter((r) => PEER_SLOT_STATUSES.includes(r.status)).length;
  if (used + new Set(ids).size > PEER_MAX) {
    const left = Math.max(0, PEER_MAX - used);
    errors.push(`You can have at most ${PEER_MAX} peers. You can propose ${left} more.`);
  }
  for (const id of new Set(ids)) {
    const p = candidates.find((c) => c && c.id === id);
    if (!p) { errors.push('One of the chosen people does not exist.'); continue; }
    if (p.id === review.employee_id) errors.push('You cannot propose yourself as a peer.');
    else if (p.id === review.manager_id) errors.push(`${p.name} is your manager, so they cannot be a peer.`);
    else if (!p.active) errors.push(`${p.name} is not active.`);
    else {
      const prior = existing.find((r) => r.peer_id === p.id);
      if (prior && prior.status === 'declined') errors.push(`${p.name} was declined by your manager.`);
      else if (prior) errors.push(`${p.name} is already one of your peers.`);
    }
  }
  return errors;
}

// A reason (manager declining a peer, or a peer declining to answer).
function validateReason(reason) {
  const r = String(reason == null ? '' : reason).replace(/\r\n/g, '\n').trim();
  if (!r) return { reason: r, error: 'Give a reason.' };
  if (r.length > REASON_MAX) return { reason: r, error: `The reason can be at most ${REASON_MAX} characters (it has ${r.length}).` };
  return { reason: r, error: null };
}

// R5: can this person write peer feedback on this review right now?
// request: the viewer's PeerRequest on the review (or undefined).
function peerEditState(request, review, cycle, now) {
  if (!request || !['approved', 'submitted', 'peer_declined'].includes(request.status)) {
    return { ok: false, reason: 'Only approved peers can give feedback on this review.' };
  }
  if (request.status === 'submitted') return { ok: false, reason: 'Your peer feedback is submitted and read-only.' };
  if (request.status === 'peer_declined') return { ok: false, reason: 'You declined to give feedback on this review.' };
  return peerWindowState(review, cycle, now);
}

// ---------- Phase 3: manager reviews (R4), calibration (R6), release (R7), acknowledgement (R8) ----------
const CALIBRATION_REASON_MIN = 10;
const CALIBRATION_REASON_MAX = 500;
const ACK_COMMENT_MAX = 1000;

// The R4 refusal: "Leo hasn't submitted his self review. You can submit after Oct 22."
function managerOrderMessage(employee, cycle) {
  return `${firstName(employee.name)} hasn't submitted ${possessive(employee.pronouns)} self review. You can submit after ${fmtShort(cycle.self_due)}.`;
}

// Can this viewer save or submit the manager section right now? Only the
// manager fixed on the review, while the cycle is open and the review is not
// released or acknowledged, until the section is submitted.
function managerEditState(review, cycle, viewer) {
  if (!viewer || viewer.id !== review.manager_id) return { ok: false, reason: 'Only the manager on this review can write the manager review.' };
  if (!cycle || cycle.status !== 'active') return { ok: false, reason: 'This review cycle is not open.' };
  if (review.acknowledged_at) return { ok: false, reason: 'This review has been acknowledged and is read-only.' };
  if (review.released_at) return { ok: false, reason: 'This review has been released and is read-only.' };
  if (review.manager_status === 'submitted') return { ok: false, reason: 'Your manager review is submitted and read-only. Only people operations can reopen it.' };
  return { ok: true };
}

// R4: a manager can submit only after the self review is submitted or self_due has passed.
function managerOrderState(review, cycle, employee, now) {
  if (review.self_status === 'submitted') return { ok: true };
  if (isPast(cycle.self_due, now)) return { ok: true };
  return { ok: false, reason: managerOrderMessage(employee, cycle) };
}

// Before release, in an open cycle, and nothing after acknowledgement (R8).
function beforeReleaseState(review, cycle) {
  if (!cycle || cycle.status !== 'active') return { ok: false, reason: 'This review cycle is not open.' };
  if (review.acknowledged_at) return { ok: false, reason: 'This review has been acknowledged and is read-only.' };
  if (review.released_at) return { ok: false, reason: 'This review has been released and is read-only.' };
  return { ok: true };
}

// R6: calibration needs a submitted overall rating, before release.
function calibrationState(review, cycle, employee) {
  const st = beforeReleaseState(review, cycle);
  if (!st.ok) return st;
  if (review.manager_status !== 'submitted' || review.overall_rating == null) {
    return { ok: false, reason: `${employee.name}'s manager review isn't submitted yet, so there is no overall rating to calibrate.` };
  }
  return { ok: true };
}

function validateCalibration(review, employee, { rating, reason }) {
  const errors = [];
  const s = String(rating == null ? '' : rating).trim();
  const n = Number(s);
  let value = null;
  if (s === '') errors.push({ field: 'calibrated_rating', message: 'Choose a calibrated rating from 1 to 5.' });
  else if (!Number.isInteger(n) || n < 1 || n > 5) errors.push({ field: 'calibrated_rating', message: 'The calibrated rating must be a whole number from 1 to 5.' });
  else {
    value = n;
    const current = finalRating(review);
    if (current === n) errors.push({ field: 'calibrated_rating', message: `${employee.name}'s rating is already ${ratingText({ id: OVERALL_QUESTION_ID }, n)}. Choose a different rating.` });
  }
  const r = String(reason == null ? '' : reason).replace(/\r\n/g, '\n').trim();
  if (r.length < CALIBRATION_REASON_MIN) errors.push({ field: 'reason', message: `Give a reason of at least ${CALIBRATION_REASON_MIN} characters (it has ${r.length}).` });
  else if (r.length > CALIBRATION_REASON_MAX) errors.push({ field: 'reason', message: `The reason can be at most ${CALIBRATION_REASON_MAX} characters (it has ${r.length}).` });
  return { rating: value, reason: r, errors };
}

// Reopening a submitted section (self or manager), before release.
const REOPEN_SECTIONS = ['self', 'manager'];
function reopenState(review, cycle, section) {
  if (!REOPEN_SECTIONS.includes(section)) return { ok: false, reason: 'Only the self review or the manager review can be reopened.' };
  const st = beforeReleaseState(review, cycle);
  if (!st.ok) return st;
  const status = section === 'self' ? review.self_status : review.manager_status;
  if (status !== 'submitted') return { ok: false, reason: `The ${section} review isn't submitted, so there is nothing to reopen.` };
  return { ok: true };
}

// R7: on or after release_on, for reviews whose manager section is submitted.
function releaseState(review, cycle, employee, now) {
  if (!cycle || cycle.status !== 'active') return { ok: false, reason: 'This review cycle is not open.' };
  if (review.released_at) return { ok: false, reason: `${employee.name}'s review has already been released.` };
  if (review.manager_status !== 'submitted') return { ok: false, reason: `${employee.name}'s manager review isn't submitted, so it can't be released.` };
  const cycleState = releaseDateState(cycle, now);
  if (!cycleState.ok) return cycleState;
  return { ok: true };
}
function releaseDateState(cycle, now) {
  if (localDate(now) < cycle.release_on) return { ok: false, reason: `Reviews can be released on or after ${fmtDate(cycle.release_on)}.` };
  return { ok: true };
}

// R8: the employee acknowledges once, after release, with an optional comment.
function acknowledgeState(review, viewer, employee) {
  if (!viewer || viewer.id !== review.employee_id) return { ok: false, reason: `Only ${employee.name} can acknowledge this review.` };
  if (!review.released_at) return { ok: false, reason: 'You can acknowledge your review once it is released.' };
  if (review.acknowledged_at) return { ok: false, reason: 'You have already acknowledged this review. It can no longer be changed.' };
  return { ok: true };
}
function validateAckComment(comment) {
  const c = String(comment == null ? '' : comment).replace(/\r\n/g, '\n').trim();
  if (c.length > ACK_COMMENT_MAX) return { comment: c, error: `The comment can be at most ${ACK_COMMENT_MAX.toLocaleString('en-US')} characters (it has ${c.length.toLocaleString('en-US')}).` };
  return { comment: c === '' ? null : c, error: null };
}

module.exports = {
  CALIBRATION_REASON_MIN, CALIBRATION_REASON_MAX, ACK_COMMENT_MAX, REOPEN_SECTIONS,
  managerOrderMessage, managerEditState, managerOrderState, beforeReleaseState, calibrationState, validateCalibration,
  reopenState, releaseState, releaseDateState, acknowledgeState, validateAckComment,
  PEER_MAX, REASON_MAX, PEER_SLOT_STATUSES, peerWindowState, validateProposal, validateReason, peerEditState,
  COMPETENCY_LABELS, OVERALL_LABELS, OVERALL_QUESTION_ID, TEXT_MIN, TEXT_MAX,
  isOverallQuestion, ratingLabels, ratingText, finalRating, questionsFor, firstName, possessive,
  peerQuestionText, selfNotSubmittedMessage, refusalMessage, validateAnswers, visibility,
  eligibleForLaunch, validateCycleFields, validateCycleDateOrder, selfEditState, validateQuestions,
};
