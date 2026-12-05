'use strict';
// Section 7 / R4: policy versions and signatures.
const clock = require('./clock');
const m = require('./model');
const outbox = require('./outbox');
const emails = require('./emails');
const { tx } = require('./db');
const { HttpError } = require('./http');
const { addDays, maxYmd } = require('./dates');

const WRONG_NAME = (name) => `Type your full name as it appears in the app: ${name}.`;

// Names match ignoring case and extra spaces.
function namesMatch(typed, name) {
  return m.normalizeName(typed).toLowerCase() === m.normalizeName(name).toLowerCase();
}

function workingSteps(ctx, subjectId) {
  return m.stepsOf(ctx, subjectId).map((st) => ({ id: st.id, position: st.position, title: st.title, body: st.body }));
}

// True when the editor's steps differ from the text of the current published version.
function hasUnpublishedChanges(ctx, subject) {
  if (subject.kind !== 'policy' || !subject.version) return false;
  const snap = m.policySnapshot(ctx, subject.id, subject.version);
  if (!snap) return true;
  const strip = (steps) => JSON.stringify(steps.map((st) => [st.id, st.title, st.body]));
  return strip(snap.steps) !== strip(workingSteps(ctx, subject.id));
}

/**
 * Publish the next version of a policy from the steps in the editor.
 * Version 1 (the first publish of a draft) always requires a signature.
 * requires_resign: everyone assigned must sign again within due_days of publishing and is emailed.
 * Without it (typo fixes): the version number goes up and existing signatures still count.
 * Returns { version, emailed }. Call outbox.flush(ctx) afterwards.
 */
function publishVersion(ctx, actorId, subjectId, { changeNote, requiresResign }) {
  const s = m.getSubject(ctx, subjectId);
  if (!s || s.kind !== 'policy') throw new HttpError(400, 'Only policies have versions.');
  if (s.status === 'archived') throw new HttpError(400, 'Restore the policy before publishing a new version.');
  const steps = workingSteps(ctx, s.id);
  if (!steps.length) throw new HttpError(400, 'Add at least one step before publishing.');
  const first = s.status === 'draft';
  const version = first ? 1 : (s.version || 0) + 1;
  const resign = first || requiresResign ? 1 : 0;
  const note = String(changeNote || '').trim();
  const now = clock.nowIso(ctx);
  const today = clock.today(ctx);
  let emailed = 0;

  tx(ctx.db, () => {
    // Who holds a signature that counts right now (before this version)?
    const assignees = first ? [] : m.subjectAssignees(ctx, s);
    if (first) {
      ctx.db.prepare(`UPDATE subject SET status = 'published', version = 1, verified_at = COALESCE(verified_at, ?),
        verified_by = COALESCE(verified_by, ?) WHERE id = ?`).run(now, actorId, s.id);
    } else {
      ctx.db.prepare('UPDATE subject SET version = ? WHERE id = ?').run(version, s.id);
    }
    ctx.db.prepare('INSERT INTO policy_version (subject_id, version, published_at, change_note, requires_resign) VALUES (?, ?, ?, ?, ?)')
      .run(s.id, version, now, note, resign);
    m.logEvent(ctx, actorId, m.SNAPSHOT_EVENT, {
      subject_id: s.id, version, title: s.title, change_note: note, requires_resign: resign, steps,
    });

    if (first) {
      m.logEvent(ctx, actorId, 'subject.published', { subject_id: s.id, change_note: note });
      const count = () => ctx.db.prepare("SELECT COUNT(*) AS n FROM notification WHERE status = 'queued'").get().n;
      const before = count();
      m.onFirstPublish(ctx, actorId, m.getSubject(ctx, s.id));
      m.syncSubjectAssignments(ctx, s.id, actorId);
      emailed = count() - before;
      return;
    }
    if (!resign) return;

    const fresh = m.getSubject(ctx, s.id);
    const company = m.getSettings(ctx).company_name;
    const newDue = addDays(today, s.due_days);
    for (const a of assignees) {
      let dueOn = a.due_on;
      // People whose signature counted until now must sign again within due_days of publishing.
      if (a.progress.signed) {
        dueOn = maxYmd(a.due_on, newDue);
        if (dueOn !== a.due_on) {
          ctx.db.prepare('UPDATE person_assignment SET due_on = ? WHERE subject_id = ? AND person_id = ?').run(dueOn, s.id, a.id);
          m.logEvent(ctx, actorId, 'assignment.due_changed', { subject_id: s.id, person_id: a.id, from: a.due_on, to: dueOn, reason: `version ${version} requires re-signing` });
        }
      }
      if (!a.active) continue; // deactivated people drop out of emails (section 13)
      const msg = emails.resign({ person: a, subject: fresh, version, changeNote: note, dueOn, today, company, baseUrl: ctx.baseUrl });
      outbox.queue(ctx, actorId, { kind: 'resign', to: a.email, subject: msg.subject, body: msg.body, data: { subject_id: s.id, person_id: a.id, version } });
      emailed++;
    }
  });
  return { version, emailed };
}

// R4: sign the current version by typing your full name. Signatures are append-only.
function sign(ctx, person, subjectId, typedName) {
  const s = m.getSubject(ctx, subjectId);
  if (!s || s.kind !== 'policy') throw new HttpError(400, 'Only policies are signed.');
  if (s.status !== 'published' || !s.version) throw new HttpError(400, 'Only published policies can be signed.');
  const pa = m.personAssignment(ctx, s.id, person.id);
  const p = m.progressFor(ctx, person.id, s, pa ? pa.due_on : null);
  if (p.signed) throw new HttpError(400, `Your signature on version ${p.signedVersion} still counts; there is nothing to sign.`);
  if (!p.allRead) throw new HttpError(400, 'Read every step of the policy before you sign it.');
  if (!p.quizPassed) throw new HttpError(400, 'Pass the quiz before you sign the policy.');
  const typed = m.normalizeName(typedName);
  if (!typed || !namesMatch(typed, person.name)) throw new HttpError(400, WRONG_NAME(person.name));
  const id = m.newId('sig');
  tx(ctx.db, () => {
    ctx.db.prepare('INSERT INTO signature (id, person_id, subject_id, version, typed_name, signed_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, person.id, s.id, s.version, typed, clock.nowIso(ctx));
    m.logEvent(ctx, person.id, 'policy.signed', { signature_id: id, subject_id: s.id, version: s.version, typed_name: typed });
  });
  return { id, version: s.version };
}

function getSignature(ctx, id) {
  return ctx.db.prepare('SELECT * FROM signature WHERE id = ?').get(id);
}

module.exports = { publishVersion, sign, getSignature, hasUnpublishedChanges, namesMatch, WRONG_NAME, workingSteps };
