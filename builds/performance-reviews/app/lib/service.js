'use strict';
// Data access and actions. Every change writes an event (R10).
const { newId, tx } = require('./db');
const rules = require('./rules');
const reminders = require('./reminders');
const { isDateStr, fmtDate, localDate } = require('./time');

class AppError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

const EMAIL_RE = /^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

function createService(db, clock, opts = {}) {
  const companyDomain = (opts.companyDomain || 'pinecrest.example').toLowerCase();
  const appUrl = (opts.appUrl || 'http://localhost:3000').replace(/\/$/, '');
  const mailer = opts.mailer || null; // { send({to, subject, body}) } - none configured => logged

  const q = (sql) => db.prepare(sql);

  // ---------- events and outbox ----------
  function logEvent(actorId, type, data = {}) {
    q('INSERT INTO events (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)')
      .run(newId('evt'), clock.nowIso(), actorId || null, type, JSON.stringify(data));
  }
  function queueEmail({ kind, to, subject, body }) {
    const id = newId('ntf');
    q("INSERT INTO notifications (id, kind, to_email, subject, body, status) VALUES (?, ?, ?, ?, ?, 'queued')")
      .run(id, kind, to, subject, body || '');
    return id;
  }
  // Send queued emails. Never throws: a failed email never blocks the action that caused it.
  function deliverQueued(ids) {
    for (const id of ids) {
      try {
        const n = q('SELECT * FROM notifications WHERE id = ?').get(id);
        if (!n || n.status !== 'queued') continue;
        if (!mailer) {
          q("UPDATE notifications SET status = 'logged' WHERE id = ?").run(id);
          continue;
        }
        try {
          mailer.send({ to: n.to_email, subject: n.subject, body: n.body });
          q("UPDATE notifications SET status = 'sent' WHERE id = ?").run(id);
        } catch (e) {
          q("UPDATE notifications SET status = 'failed', error = ? WHERE id = ?").run(String(e && e.message || e), id);
        }
      } catch { /* ignore */ }
    }
  }

  // ---------- people ----------
  const getPerson = (id) => (id ? q('SELECT * FROM persons WHERE id = ?').get(id) : undefined);
  const getPersonByEmail = (email) => q('SELECT * FROM persons WHERE email = ?').get(String(email || '').trim().toLowerCase());
  const listPeople = () => q('SELECT * FROM persons ORDER BY name').all();
  const directReports = (id) => q('SELECT * FROM persons WHERE manager_id = ? ORDER BY name').all(id);

  function normalizePerson(input) {
    return {
      name: String(input.name || '').trim(),
      email: String(input.email || '').trim().toLowerCase(),
      title: String(input.title || '').trim(),
      team: String(input.team || '').trim(),
      role: input.role === 'admin' ? 'admin' : (input.role === 'member' || !input.role ? 'member' : input.role),
      manager_id: input.manager_id ? String(input.manager_id) : null,
      start_date: String(input.start_date || '').trim(),
      active: input.active === true || input.active === '1' || input.active === 'on' || input.active === 1 ? 1 : 0,
      pronouns: ['he', 'she', 'they'].includes(input.pronouns) ? input.pronouns : 'they',
    };
  }

  function validatePerson(p, existingId) {
    const errors = [];
    if (!p.name) errors.push('Name is required.');
    if (p.name.length > 120) errors.push('Name can be at most 120 characters.');
    if (!EMAIL_RE.test(p.email)) errors.push('Email must be a valid email address.');
    else if (!p.email.endsWith('@' + companyDomain)) errors.push(`Email must be a @${companyDomain} address.`);
    else {
      const other = getPersonByEmail(p.email);
      if (other && other.id !== existingId) errors.push(`${p.email} already belongs to ${other.name}.`);
    }
    if (!['admin', 'member'].includes(p.role)) errors.push('Role must be admin or member.');
    if (!isDateStr(p.start_date)) errors.push('Start date must be a date (YYYY-MM-DD).');
    if (p.manager_id) {
      const m = getPerson(p.manager_id);
      if (!m) errors.push('The chosen manager does not exist.');
      else if (existingId && m.id === existingId) errors.push('A person cannot be their own manager.');
      else if (existingId) {
        // Walk up the chain to make sure the new manager does not report to this person.
        let cur = m; const seen = new Set();
        while (cur && cur.manager_id && !seen.has(cur.id)) {
          seen.add(cur.id);
          if (cur.manager_id === existingId) { errors.push(`${m.name} reports to this person, so they cannot be their manager.`); break; }
          cur = getPerson(cur.manager_id);
        }
      }
    }
    return errors;
  }

  function activeAdminCountExcept(id) {
    return q("SELECT COUNT(*) AS n FROM persons WHERE role = 'admin' AND active = 1 AND id != ?").get(id || '').n;
  }

  function createPerson(actor, input) {
    const p = normalizePerson(input);
    const errors = validatePerson(p, null);
    if (errors.length) throw new AppError(422, errors.join(' '), { errors, values: p });
    const id = newId('per');
    tx(db, () => {
      q(`INSERT INTO persons (id, name, email, title, team, role, manager_id, start_date, active, pronouns)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, p.name, p.email, p.title, p.team, p.role, p.manager_id, p.start_date, p.active, p.pronouns);
      logEvent(actor.id, 'person.created', { person_id: id, ...p });
    });
    return getPerson(id);
  }

  function updatePerson(actor, id, input) {
    const before = getPerson(id);
    if (!before) throw new AppError(404, 'That person does not exist.');
    const p = normalizePerson(input);
    const errors = validatePerson(p, id);
    if (before.role === 'admin' && before.active && (p.role !== 'admin' || !p.active) && activeAdminCountExcept(id) === 0) {
      errors.push('At least one active admin must remain.');
    }
    if (errors.length) throw new AppError(422, errors.join(' '), { errors, values: { ...p, id } });
    let emailIds = [];
    tx(db, () => {
      q(`UPDATE persons SET name = ?, email = ?, title = ?, team = ?, role = ?, manager_id = ?, start_date = ?, active = ?, pronouns = ? WHERE id = ?`)
        .run(p.name, p.email, p.title, p.team, p.role, p.manager_id, p.start_date, p.active, p.pronouns, id);
      const changes = {};
      for (const k of Object.keys(p)) if (String(before[k] ?? '') !== String(p[k] ?? '')) changes[k] = { from: before[k], to: p[k] };
      logEvent(actor.id, 'person.updated', { person_id: id, changes });
      if (before.active && !p.active) emailIds = cancelRequestsForDeactivated(actor, getPerson(id));
    });
    deliverQueued(emailIds);
    return getPerson(id);
  }

  // ---------- templates ----------
  function parseTemplate(row) {
    if (!row) return row;
    let questions = [];
    try { questions = JSON.parse(row.questions); } catch { questions = []; }
    return { ...row, questions };
  }
  const getTemplate = (id) => parseTemplate(q('SELECT * FROM templates WHERE id = ?').get(id));
  const listTemplates = () => q('SELECT * FROM templates ORDER BY name').all().map(parseTemplate);
  const templateInUse = (id) => q("SELECT COUNT(*) AS n FROM cycles WHERE template_id = ? AND status != 'draft'").get(id).n > 0;

  function validateTemplate(name, questions) {
    const errors = [];
    if (!String(name || '').trim()) errors.push('Template name is required.');
    errors.push(...rules.validateQuestions(questions));
    return errors;
  }
  function createTemplate(actor, name, questions) {
    const errors = validateTemplate(name, questions);
    if (errors.length) throw new AppError(422, errors.join(' '), { errors, values: { name, questions } });
    const id = newId('tpl');
    tx(db, () => {
      q('INSERT INTO templates (id, name, questions) VALUES (?, ?, ?)').run(id, String(name).trim(), JSON.stringify(questions));
      logEvent(actor.id, 'template.created', { template_id: id, name, questions });
    });
    return getTemplate(id);
  }
  function updateTemplate(actor, id, name, questions) {
    const t = getTemplate(id);
    if (!t) throw new AppError(404, 'That template does not exist.');
    if (templateInUse(id)) throw new AppError(409, 'This template is used by a launched cycle, so it cannot be changed. Duplicate it to make a new version.');
    const errors = validateTemplate(name, questions);
    if (errors.length) throw new AppError(422, errors.join(' '), { errors, values: { id, name, questions } });
    tx(db, () => {
      q('UPDATE templates SET name = ?, questions = ? WHERE id = ?').run(String(name).trim(), JSON.stringify(questions), id);
      logEvent(actor.id, 'template.updated', { template_id: id, name, questions });
    });
    return getTemplate(id);
  }
  function duplicateTemplate(actor, id) {
    const t = getTemplate(id);
    if (!t) throw new AppError(404, 'That template does not exist.');
    return createTemplate(actor, `${t.name} (copy)`, t.questions);
  }

  // ---------- cycles ----------
  const getCycle = (id) => q('SELECT * FROM cycles WHERE id = ?').get(id);
  const listCycles = () => q("SELECT * FROM cycles ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, self_due DESC").all();
  const activeCycle = () => q("SELECT * FROM cycles WHERE status = 'active' ORDER BY launched_at DESC LIMIT 1").get();

  function normalizeCycle(input) {
    return {
      name: String(input.name || '').trim(),
      template_id: String(input.template_id || ''),
      start_date_cutoff: String(input.start_date_cutoff || '').trim(),
      self_due: String(input.self_due || '').trim(),
      peer_due: String(input.peer_due || '').trim(),
      manager_due: String(input.manager_due || '').trim(),
      release_on: String(input.release_on || '').trim(),
      share_peer_feedback: input.share_peer_feedback === '1' || input.share_peer_feedback === 'on' || input.share_peer_feedback === true || input.share_peer_feedback === 1 ? 1 : 0,
      peer_min_for_sharing: input.peer_min_for_sharing === undefined || input.peer_min_for_sharing === '' ? 2 : Number(input.peer_min_for_sharing),
    };
  }
  function validateCycleInput(c) {
    const errors = rules.validateCycleFields(c);
    if (c.template_id && !getTemplate(c.template_id)) errors.push('The chosen template does not exist.');
    return errors;
  }
  function createCycle(actor, input) {
    const c = normalizeCycle(input);
    const errors = validateCycleInput(c);
    if (errors.length) throw new AppError(422, errors.join(' '), { errors, values: c });
    const id = newId('cyc');
    tx(db, () => {
      q(`INSERT INTO cycles (id, name, template_id, status, start_date_cutoff, self_due, peer_due, manager_due, release_on, share_peer_feedback, peer_min_for_sharing)
         VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, c.name, c.template_id, c.start_date_cutoff, c.self_due, c.peer_due, c.manager_due, c.release_on, c.share_peer_feedback, c.peer_min_for_sharing);
      logEvent(actor.id, 'cycle.created', { cycle_id: id, ...c });
    });
    return getCycle(id);
  }
  function updateCycle(actor, id, input) {
    const before = getCycle(id);
    if (!before) throw new AppError(404, 'That cycle does not exist.');
    if (before.status !== 'draft') throw new AppError(409, 'Only a draft cycle can be edited.');
    const c = normalizeCycle(input);
    const errors = validateCycleInput(c);
    if (errors.length) throw new AppError(422, errors.join(' '), { errors, values: { ...c, id } });
    tx(db, () => {
      q(`UPDATE cycles SET name = ?, template_id = ?, start_date_cutoff = ?, self_due = ?, peer_due = ?, manager_due = ?, release_on = ?, share_peer_feedback = ?, peer_min_for_sharing = ? WHERE id = ?`)
        .run(c.name, c.template_id, c.start_date_cutoff, c.self_due, c.peer_due, c.manager_due, c.release_on, c.share_peer_feedback, c.peer_min_for_sharing, id);
      logEvent(actor.id, 'cycle.updated', { cycle_id: id, ...c });
    });
    return getCycle(id);
  }

  // R1: launch a draft cycle.
  function launchCycle(actor, id) {
    const c = getCycle(id);
    if (!c) throw new AppError(404, 'That cycle does not exist.');
    if (c.status !== 'draft') throw new AppError(409, `${c.name} has already been launched.`);
    const open = activeCycle();
    if (open) throw new AppError(409, `${open.name} is still open. Only one review cycle can be open at a time.`);
    const errors = [...validateCycleInput(c), ...rules.validateCycleDateOrder(c)];
    const eligible = rules.eligibleForLaunch(listPeople(), c.start_date_cutoff);
    if (!errors.length && eligible.length === 0) errors.push('Nobody is eligible: no active person with a manager started on or before the cutoff.');
    for (const p of eligible) {
      const m = getPerson(p.manager_id);
      if (!m || !m.active) errors.push(`${p.name}'s manager is inactive. Assign an active manager before launching.`);
    }
    if (errors.length) throw new AppError(422, errors.join(' '), { errors });
    const now = clock.nowIso();
    const emailIds = [];
    const created = [];
    tx(db, () => {
      q("UPDATE cycles SET status = 'active', launched_at = ? WHERE id = ?").run(now, id);
      for (const p of eligible) {
        const rid = newId('rev');
        q(`INSERT INTO reviews (id, cycle_id, employee_id, manager_id) VALUES (?, ?, ?, ?)`).run(rid, id, p.id, p.manager_id);
        created.push(rid);
        logEvent(actor.id, 'review.created', { review_id: rid, cycle_id: id, employee_id: p.id, manager_id: p.manager_id });
        emailIds.push(queueEmail({
          kind: 'cycle_launched', to: p.email,
          subject: `${c.name} review: your self review is due ${fmtDate(c.self_due)}`,
          body: `Hi ${rules.firstName(p.name)},\n\nThe ${c.name} review cycle has started. Your self review is due ${fmtDate(c.self_due)}.\n\nOpen your review: ${appUrl}/reviews/${rid}\n`,
        }));
      }
      logEvent(actor.id, 'cycle.launched', { cycle_id: id, review_count: eligible.length, excluded_after_cutoff_or_no_manager: listPeople().filter((p) => !eligible.includes(p)).map((p) => p.id) });
    });
    deliverQueued(emailIds);
    return { cycle: getCycle(id), reviewIds: created };
  }

  // ---------- reviews ----------
  const getReview = (id) => q('SELECT * FROM reviews WHERE id = ?').get(id);
  const reviewsForCycle = (cycleId) => q(`SELECT r.*, p.name AS employee_name, p.team AS employee_team, m.name AS manager_name
      FROM reviews r JOIN persons p ON p.id = r.employee_id JOIN persons m ON m.id = r.manager_id
      WHERE r.cycle_id = ? ORDER BY p.name`).all(cycleId);
  const reviewForEmployee = (cycleId, personId) => q('SELECT * FROM reviews WHERE cycle_id = ? AND employee_id = ?').get(cycleId, personId);
  const reviewsManagedBy = (cycleId, managerId) => q(`SELECT r.*, p.name AS employee_name FROM reviews r JOIN persons p ON p.id = r.employee_id
      WHERE r.cycle_id = ? AND r.manager_id = ? ORDER BY p.name`).all(cycleId, managerId);
  const peerRequestsForReview = (reviewId) => q(`SELECT pr.*, p.name AS peer_name FROM peer_requests pr JOIN persons p ON p.id = pr.peer_id
      WHERE pr.review_id = ? ORDER BY p.name`).all(reviewId);
  // Peer requests addressed to me in the open cycle (approved ones are waiting; submitted / declined ones are done).
  const peerRequestsWaitingFor = (personId) => q(`SELECT pr.*, e.name AS employee_name, c.name AS cycle_name, c.peer_due
      FROM peer_requests pr JOIN reviews r ON r.id = pr.review_id JOIN persons e ON e.id = r.employee_id JOIN cycles c ON c.id = r.cycle_id
      WHERE pr.peer_id = ? AND pr.status IN ('approved','submitted','peer_declined') AND c.status = 'active'
      ORDER BY CASE pr.status WHEN 'approved' THEN 0 ELSE 1 END, c.peer_due, e.name`).all(personId);
  const getPeerRequest = (id) => q('SELECT * FROM peer_requests WHERE id = ?').get(id);
  const peerRequestFor = (reviewId, peerId) => q('SELECT * FROM peer_requests WHERE review_id = ? AND peer_id = ?').get(reviewId, peerId);
  const answersFor = (reviewId, section) => q('SELECT * FROM answers WHERE review_id = ? AND section = ? ORDER BY rowid').all(reviewId, section);

  function isPeerOf(reviewId, personId) {
    return !!q("SELECT 1 FROM peer_requests WHERE review_id = ? AND peer_id = ? AND status IN ('approved','submitted','peer_declined')").get(reviewId, personId);
  }
  function peerSubmittedCount(reviewId) {
    return q("SELECT COUNT(*) AS n FROM peer_requests WHERE review_id = ? AND status = 'submitted'").get(reviewId).n;
  }

  // R2: load a review for a viewer, or refuse with 403.
  function openReview(viewer, reviewId) {
    const review = getReview(reviewId);
    if (!review) throw new AppError(404, 'That review does not exist.');
    const cycle = getCycle(review.cycle_id);
    const employee = getPerson(review.employee_id);
    const vis = rules.visibility(review, viewer, cycle, {
      peerSubmittedCount: peerSubmittedCount(reviewId), isPeer: isPeerOf(reviewId, viewer.id),
    });
    if (!vis.canOpen) {
      // A peer is still refused the review itself; point them to their own peer feedback page.
      const links = vis.role === 'peer' ? [{ href: `/reviews/${reviewId}/peer`, text: `Open your peer feedback for ${employee.name}` }] : [];
      throw new AppError(403, rules.refusalMessage(employee), { links });
    }
    return { review, cycle, employee, manager: getPerson(review.manager_id), template: getTemplate(cycle.template_id), vis };
  }

  // R3: save or submit the self section.
  function saveSelf(viewer, reviewId, input, { submit }) {
    const ctx = openReview(viewer, reviewId); // 403 for anyone who cannot see the review at all
    const { review, cycle, template } = ctx;
    const state = rules.selfEditState(review, cycle, viewer);
    if (!state.ok) throw new AppError(403, state.reason);
    const questions = rules.questionsFor(template.questions, 'self');
    const { values, errors } = rules.validateAnswers(questions, input, { submit });
    if (errors.length) {
      const msg = submit ? 'Your self review was not submitted.' : 'Your draft was not saved.';
      throw new AppError(422, msg, { errors, values });
    }
    const now = clock.nowIso();
    tx(db, () => {
      // Re-check inside the transaction so two submissions cannot race.
      const fresh = getReview(reviewId);
      const st = rules.selfEditState(fresh, cycle, viewer);
      if (!st.ok) throw new AppError(403, st.reason);
      for (const qn of questions) {
        const v = values[qn.id];
        if (v.text == null && v.rating == null) {
          q("DELETE FROM answers WHERE review_id = ? AND author_id = ? AND section = 'self' AND question_id = ?").run(reviewId, viewer.id, qn.id);
        } else {
          q(`INSERT INTO answers (id, review_id, author_id, section, question_id, text, rating, updated_at)
             VALUES (?, ?, ?, 'self', ?, ?, ?, ?)
             ON CONFLICT(review_id, author_id, section, question_id) DO UPDATE SET text = excluded.text, rating = excluded.rating, updated_at = excluded.updated_at`)
            .run(newId('ans'), reviewId, viewer.id, qn.id, v.text, v.rating, now);
        }
      }
      if (submit) {
        q("UPDATE reviews SET self_status = 'submitted', self_submitted_at = ? WHERE id = ?").run(now, reviewId);
        logEvent(viewer.id, 'self_review.submitted', { review_id: reviewId });
      } else {
        q("UPDATE reviews SET self_status = 'draft' WHERE id = ?").run(reviewId);
        logEvent(viewer.id, 'self_review.draft_saved', { review_id: reviewId });
      }
    });
    return getReview(reviewId);
  }

  // ---------- peers (Phase 2, R5) ----------
  // Active people the employee may still propose: not themselves, not their
  // manager on the review, and not anyone already on a request for this review.
  function peerCandidates(review) {
    const taken = new Set(peerRequestsForReview(review.id).map((p) => p.peer_id));
    return listPeople().filter((p) => p.active && p.id !== review.employee_id && p.id !== review.manager_id && !taken.has(p.id));
  }
  function peerSlotsLeft(reviewId) {
    const used = peerRequestsForReview(reviewId).filter((p) => rules.PEER_SLOT_STATUSES.includes(p.status)).length;
    return Math.max(0, rules.PEER_MAX - used);
  }

  // Section 7: the employee proposes 1 to 3 peers before peer_due.
  function proposePeers(viewer, reviewId, peerIds) {
    const review = getReview(reviewId);
    if (!review) throw new AppError(404, 'That review does not exist.');
    if (review.employee_id !== viewer.id) throw new AppError(403, 'Only the employee can propose peers for their own review.');
    const cycle = getCycle(review.cycle_id);
    const win = rules.peerWindowState(review, cycle, clock.now());
    if (!win.ok) throw new AppError(403, win.closed ? `You can't propose peers any more. ${win.reason}` : win.reason);
    const ids = [...new Set(peerIds.map((x) => String(x || '').trim()).filter(Boolean))];
    const chosenIds = peerIds.map((x) => String(x || '').trim()).filter(Boolean);
    const errors = rules.validateProposal({ review, chosenIds, candidates: ids.map(getPerson), existing: peerRequestsForReview(reviewId) });
    if (errors.length) throw new AppError(422, 'Your peers were not proposed.', { errors: errors.map((m) => ({ message: m })) });
    const created = [];
    tx(db, () => {
      // Re-check inside the transaction so two proposals cannot exceed the limit.
      const again = rules.validateProposal({ review, chosenIds, candidates: ids.map(getPerson), existing: peerRequestsForReview(reviewId) });
      if (again.length) throw new AppError(422, 'Your peers were not proposed.', { errors: again.map((m) => ({ message: m })) });
      for (const pid of ids) {
        const id = newId('pr');
        q("INSERT INTO peer_requests (id, review_id, peer_id, status) VALUES (?, ?, ?, 'proposed')").run(id, reviewId, pid);
        logEvent(viewer.id, 'peer.proposed', { peer_request_id: id, review_id: reviewId, peer_id: pid });
        created.push(id);
      }
    });
    return created.map(getPeerRequest);
  }

  // Section 7: the manager on the review approves or declines a proposed peer.
  // Approval emails the peer; a decline needs a reason and emails the employee.
  function decidePeer(viewer, requestId, { approve, reason }) {
    const pr = getPeerRequest(requestId);
    if (!pr) throw new AppError(404, 'That peer request does not exist.');
    const review = getReview(pr.review_id);
    const cycle = getCycle(review.cycle_id);
    const employee = getPerson(review.employee_id);
    const peer = getPerson(pr.peer_id);
    if (review.manager_id !== viewer.id) throw new AppError(403, `Only ${employee.name}'s manager can approve or decline ${rules.possessive(employee.pronouns)} peers.`);
    if (pr.status !== 'proposed') throw new AppError(409, `${peer.name} has already been ${pr.status === 'declined' ? 'declined' : 'approved'}.`);
    let why = null;
    if (approve) {
      const win = rules.peerWindowState(review, cycle, clock.now());
      if (!win.ok) throw new AppError(403, win.closed ? `You can't approve peers any more. ${win.reason}` : win.reason);
      if (!peer.active) throw new AppError(422, `${peer.name} is not active, so they cannot be asked for feedback.`, { errors: [{ message: `${peer.name} is not active, so they cannot be asked for feedback.` }] });
    } else {
      if (!cycle || cycle.status !== 'active') throw new AppError(403, 'This review cycle is not open.');
      if (review.released_at) throw new AppError(403, 'This review has been released and is read-only.');
      const v = rules.validateReason(reason);
      if (v.error) throw new AppError(422, `${peer.name} was not declined.`, { errors: [{ message: v.error, requestId }], values: { [requestId]: v.reason } });
      why = v.reason;
    }
    const emailIds = [];
    tx(db, () => {
      const fresh = getPeerRequest(requestId);
      if (fresh.status !== 'proposed') throw new AppError(409, `${peer.name} has already been decided.`);
      if (approve) {
        q("UPDATE peer_requests SET status = 'approved', decided_by = ? WHERE id = ?").run(viewer.id, requestId);
        logEvent(viewer.id, 'peer.approved', { peer_request_id: requestId, review_id: review.id, peer_id: peer.id });
        emailIds.push(queueEmail({
          kind: 'peer_approved', to: peer.email,
          subject: `${employee.name} asked for your feedback (due ${fmtDate(cycle.peer_due)})`,
          body: `Hi ${rules.firstName(peer.name)},\n\n${employee.name} asked for your feedback in the ${cycle.name} review. It is due ${fmtDate(cycle.peer_due)}.\n\nGive your feedback: ${appUrl}/reviews/${review.id}/peer\n`,
        }));
      } else {
        q("UPDATE peer_requests SET status = 'declined', decided_by = ?, reason = ? WHERE id = ?").run(viewer.id, why, requestId);
        logEvent(viewer.id, 'peer.declined', { peer_request_id: requestId, review_id: review.id, peer_id: peer.id, reason: why });
        emailIds.push(queueEmail({
          kind: 'peer_declined', to: employee.email,
          subject: `${peer.name} won't be asked for feedback`,
          body: `Hi ${rules.firstName(employee.name)},\n\n${getPerson(viewer.id).name} declined ${peer.name} as a peer for your ${cycle.name} review.\n\nReason: ${why}\n\nYou can propose someone else before ${fmtDate(cycle.peer_due)}: ${appUrl}/peers\n`,
        }));
      }
    });
    deliverQueued(emailIds);
    return { request: getPeerRequest(requestId), employee, peer };
  }

  // Everything the peer feedback page needs. Refuses (403) anyone who is not an
  // approved (or already answered / declined) peer on this review.
  function openPeerFeedback(viewer, reviewId) {
    const review = getReview(reviewId);
    if (!review) throw new AppError(404, 'That review does not exist.');
    const employee = getPerson(review.employee_id);
    const pr = peerRequestFor(reviewId, viewer.id);
    if (!pr || !['approved', 'submitted', 'peer_declined'].includes(pr.status)) {
      throw new AppError(403, `You can't give feedback on ${employee.name}'s review: only peers approved by ${rules.possessive(employee.pronouns)} manager can.`);
    }
    const cycle = getCycle(review.cycle_id);
    const template = getTemplate(cycle.template_id);
    const answers = q("SELECT * FROM answers WHERE review_id = ? AND author_id = ? AND section = 'peer' ORDER BY rowid").all(reviewId, viewer.id);
    const state = rules.peerEditState(pr, review, cycle, clock.now());
    return { review, cycle, employee, template, request: pr, answers, state, questions: rules.questionsFor(template.questions, 'peer') };
  }

  // R5 + R3: save or submit peer feedback. Only approved peers, only before the
  // end of peer_due, only the peer questions.
  function savePeerFeedback(viewer, reviewId, input, { submit }) {
    const ctx = openPeerFeedback(viewer, reviewId);
    if (!ctx.state.ok) throw new AppError(403, ctx.state.reason);
    const peerIds = new Set(ctx.questions.map((x) => x.id));
    const foreign = Object.keys(input).filter((k) => !peerIds.has(k));
    if (foreign.length) throw new AppError(403, 'Peers answer only the peer questions.');
    const named = ctx.questions.map((x) => ({ ...x, text: rules.peerQuestionText(x.text, ctx.employee.name) }));
    const { values, errors } = rules.validateAnswers(named, input, { submit });
    if (errors.length) throw new AppError(422, submit ? 'Your peer feedback was not submitted.' : 'Your draft was not saved.', { errors, values });
    const now = clock.nowIso();
    tx(db, () => {
      const fresh = peerRequestFor(reviewId, viewer.id);
      const st = rules.peerEditState(fresh, getReview(reviewId), getCycle(ctx.cycle.id), clock.now());
      if (!st.ok) throw new AppError(403, st.reason);
      for (const qn of ctx.questions) {
        const v = values[qn.id];
        if (v.text == null && v.rating == null) {
          q("DELETE FROM answers WHERE review_id = ? AND author_id = ? AND section = 'peer' AND question_id = ?").run(reviewId, viewer.id, qn.id);
        } else {
          q(`INSERT INTO answers (id, review_id, author_id, section, question_id, text, rating, updated_at)
             VALUES (?, ?, ?, 'peer', ?, ?, ?, ?)
             ON CONFLICT(review_id, author_id, section, question_id) DO UPDATE SET text = excluded.text, rating = excluded.rating, updated_at = excluded.updated_at`)
            .run(newId('ans'), reviewId, viewer.id, qn.id, v.text, v.rating, now);
        }
      }
      if (submit) {
        q("UPDATE peer_requests SET status = 'submitted', submitted_at = ? WHERE id = ?").run(now, fresh.id);
        logEvent(viewer.id, 'peer_feedback.submitted', { peer_request_id: fresh.id, review_id: reviewId });
      } else {
        logEvent(viewer.id, 'peer_feedback.draft_saved', { peer_request_id: fresh.id, review_id: reviewId });
      }
    });
    return peerRequestFor(reviewId, viewer.id);
  }

  // Section 7: an approved peer may decline with a reason (before the end of peer_due).
  function peerDecline(viewer, reviewId, reason) {
    const ctx = openPeerFeedback(viewer, reviewId);
    if (!ctx.state.ok) throw new AppError(403, ctx.state.reason);
    const v = rules.validateReason(reason);
    if (v.error) throw new AppError(422, 'You have not declined.', { errors: [{ message: v.error }], declineValue: v.reason });
    tx(db, () => {
      const fresh = peerRequestFor(reviewId, viewer.id);
      const st = rules.peerEditState(fresh, getReview(reviewId), getCycle(ctx.cycle.id), clock.now());
      if (!st.ok) throw new AppError(403, st.reason);
      q("UPDATE peer_requests SET status = 'peer_declined', reason = ? WHERE id = ?").run(v.reason, fresh.id);
      // Draft answers are never shown to anyone; drop them with the request.
      q("DELETE FROM answers WHERE review_id = ? AND author_id = ? AND section = 'peer'").run(reviewId, viewer.id);
      logEvent(viewer.id, 'peer.peer_declined', { peer_request_id: fresh.id, review_id: reviewId, reason: v.reason });
    });
    return peerRequestFor(reviewId, viewer.id);
  }

  // Section 13: a peer deactivated after approval has their open requests
  // cancelled (recorded as declined with a reason) and the employee is told.
  // Runs inside the caller's transaction; returns the queued email ids.
  function cancelRequestsForDeactivated(actor, person) {
    const open = q(`SELECT pr.*, r.employee_id, c.name AS cycle_name, c.peer_due FROM peer_requests pr
       JOIN reviews r ON r.id = pr.review_id JOIN cycles c ON c.id = r.cycle_id
       WHERE pr.peer_id = ? AND pr.status IN ('proposed','approved') AND c.status = 'active' AND r.released_at IS NULL`).all(person.id);
    const ids = [];
    for (const pr of open) {
      const reason = `${person.name} is no longer active.`;
      q("UPDATE peer_requests SET status = 'declined', decided_by = ?, reason = ? WHERE id = ?").run(actor.id || null, reason, pr.id);
      q("DELETE FROM answers WHERE review_id = ? AND author_id = ? AND section = 'peer'").run(pr.review_id, person.id);
      logEvent(actor.id, 'peer.cancelled', { peer_request_id: pr.id, review_id: pr.review_id, peer_id: person.id, reason });
      const emp = getPerson(pr.employee_id);
      if (emp && emp.active) {
        ids.push(queueEmail({
          kind: 'peer_cancelled', to: emp.email,
          subject: `${person.name} won't be asked for feedback`,
          body: `Hi ${rules.firstName(emp.name)},\n\n${reason} Their peer request for your ${pr.cycle_name} review was cancelled.\n\nYou can propose someone else before ${fmtDate(pr.peer_due)}: ${appUrl}/peers\n`,
        }));
      }
    }
    return ids;
  }

  // ---------- Phase 3: manager reviews (R4), calibration (R6), release (R7), acknowledgement (R8) ----------
  const isAdminActor = (p) => !!p && p.role === 'admin' && !!p.active;
  function requireAdminActor(actor, what) {
    if (!isAdminActor(actor)) throw new AppError(403, `Only people operations (admins) can ${what}.`);
  }
  function loadReview(reviewId) {
    const review = getReview(reviewId);
    if (!review) throw new AppError(404, 'That review does not exist.');
    const cycle = getCycle(review.cycle_id);
    return { review, cycle, employee: getPerson(review.employee_id), manager: getPerson(review.manager_id), template: getTemplate(cycle.template_id) };
  }
  const reviewLink = (id) => `${appUrl}/reviews/${id}`;
  const overallText = (n) => rules.ratingText({ id: rules.OVERALL_QUESTION_ID }, n);

  // Section 7 + R3 + R4: save or submit the manager section. Only the manager on the review.
  function saveManager(viewer, reviewId, input, { submit }) {
    const { review, cycle, employee, template } = openReview(viewer, reviewId); // 403 for anyone who cannot see the review
    const state = rules.managerEditState(review, cycle, viewer);
    if (!state.ok) throw new AppError(403, state.reason);
    const questions = rules.questionsFor(template.questions, 'manager');
    const allowed = new Set(questions.map((x) => x.id));
    if (Object.keys(input).some((k) => !allowed.has(k))) throw new AppError(403, 'The manager review answers only the manager questions.');
    const { values, errors } = rules.validateAnswers(questions, input, { submit });
    if (submit) {
      const order = rules.managerOrderState(review, cycle, employee, clock.now());
      if (!order.ok) throw new AppError(403, order.reason, { values });
    }
    if (errors.length) throw new AppError(422, submit ? 'Your manager review was not submitted.' : 'Your draft was not saved.', { errors, values });
    const now = clock.nowIso();
    tx(db, () => {
      const fresh = getReview(reviewId);
      const st = rules.managerEditState(fresh, getCycle(cycle.id), viewer);
      if (!st.ok) throw new AppError(403, st.reason);
      if (submit) {
        const order = rules.managerOrderState(fresh, cycle, employee, clock.now());
        if (!order.ok) throw new AppError(403, order.reason, { values });
      }
      for (const qn of questions) {
        const v = values[qn.id];
        if (v.text == null && v.rating == null) {
          q("DELETE FROM answers WHERE review_id = ? AND author_id = ? AND section = 'manager' AND question_id = ?").run(reviewId, viewer.id, qn.id);
        } else {
          q(`INSERT INTO answers (id, review_id, author_id, section, question_id, text, rating, updated_at)
             VALUES (?, ?, ?, 'manager', ?, ?, ?, ?)
             ON CONFLICT(review_id, author_id, section, question_id) DO UPDATE SET text = excluded.text, rating = excluded.rating, updated_at = excluded.updated_at`)
            .run(newId('ans'), reviewId, viewer.id, qn.id, v.text, v.rating, now);
        }
      }
      if (submit) {
        const overall = values[rules.OVERALL_QUESTION_ID] ? values[rules.OVERALL_QUESTION_ID].rating : null;
        q("UPDATE reviews SET manager_status = 'submitted', manager_submitted_at = ?, overall_rating = ? WHERE id = ?").run(now, overall, reviewId);
        logEvent(viewer.id, 'manager_review.submitted', { review_id: reviewId, overall_rating: overall });
      } else {
        q("UPDATE reviews SET manager_status = 'draft' WHERE id = ?").run(reviewId);
        logEvent(viewer.id, 'manager_review.draft_saved', { review_id: reviewId });
      }
    });
    return getReview(reviewId);
  }

  // Manager answers by the review's manager (the author of the manager section).
  const managerAnswers = (review) => q("SELECT * FROM answers WHERE review_id = ? AND section = 'manager' ORDER BY rowid").all(review.id);

  // R6: an admin sets calibrated_rating with a reason (10 to 500 characters), before release; the manager is emailed.
  function calibrate(actor, reviewId, { rating, reason }) {
    requireAdminActor(actor, 'calibrate ratings');
    const { review, cycle, employee, manager } = loadReview(reviewId);
    if (review.employee_id === actor.id) throw new AppError(403, "You can't calibrate your own review.");
    const st = rules.calibrationState(review, cycle, employee);
    if (!st.ok) throw new AppError(403, st.reason);
    const v = rules.validateCalibration(review, employee, { rating, reason });
    if (v.errors.length) throw new AppError(422, `${employee.name}'s rating was not calibrated.`, { errors: v.errors.map((e) => ({ ...e, reviewId })), values: { [reviewId]: { calibrated_rating: rating, reason: v.reason } } });
    const from = rules.finalRating(review);
    const emailIds = [];
    tx(db, () => {
      const fresh = getReview(reviewId);
      const st2 = rules.calibrationState(fresh, getCycle(cycle.id), employee);
      if (!st2.ok) throw new AppError(403, st2.reason);
      q('UPDATE reviews SET calibrated_rating = ?, calibration_reason = ? WHERE id = ?').run(v.rating, v.reason, reviewId);
      logEvent(actor.id, 'review.calibrated', { review_id: reviewId, overall_rating: fresh.overall_rating, from, to: v.rating, reason: v.reason });
      emailIds.push(queueEmail({
        kind: 'calibration', to: manager.email,
        subject: `${employee.name}'s overall rating was calibrated to ${v.rating}`,
        body: `Hi ${rules.firstName(manager.name)},\n\n${actor.name} calibrated ${employee.name}'s overall rating in the ${cycle.name} review from ${overallText(from)} to ${overallText(v.rating)}.\n\nReason: ${v.reason}\n\n${employee.name} will see the final rating at release, without the reason or the rating before calibration.\n\nOpen the review: ${reviewLink(reviewId)}\n`,
      }));
    });
    deliverQueued(emailIds);
    return { review: getReview(reviewId), employee, manager, from, to: v.rating };
  }

  // Section 7: an admin reopens a submitted section (self or manager) before release, with a reason; the author is emailed.
  function reopenSection(actor, reviewId, section, reason) {
    requireAdminActor(actor, 'reopen a section');
    const { review, cycle, employee, manager } = loadReview(reviewId);
    if (review.employee_id === actor.id) throw new AppError(403, "You can't reopen a section of your own review.");
    const st = rules.reopenState(review, cycle, section);
    if (!st.ok) throw new AppError(403, st.reason);
    const v = rules.validateReason(reason);
    if (v.error) throw new AppError(422, `The ${section} review was not reopened.`, { errors: [{ message: v.error, field: `reopen_${section}` }], values: { [`reopen_${section}`]: v.reason } });
    const author = section === 'self' ? employee : manager;
    const emailIds = [];
    tx(db, () => {
      const fresh = getReview(reviewId);
      const st2 = rules.reopenState(fresh, getCycle(cycle.id), section);
      if (!st2.ok) throw new AppError(403, st2.reason);
      if (section === 'self') {
        q("UPDATE reviews SET self_status = 'draft', self_submitted_at = NULL WHERE id = ?").run(reviewId);
      } else {
        // The overall rating counts again only when the manager resubmits; a calibration of the old rating is cleared.
        q("UPDATE reviews SET manager_status = 'draft', manager_submitted_at = NULL, overall_rating = NULL, calibrated_rating = NULL, calibration_reason = NULL WHERE id = ?").run(reviewId);
      }
      logEvent(actor.id, 'review.section_reopened', {
        review_id: reviewId, section, reason: v.reason, author_id: author.id,
        ...(section === 'manager' ? { cleared: { overall_rating: fresh.overall_rating, calibrated_rating: fresh.calibrated_rating, calibration_reason: fresh.calibration_reason } } : {}),
      });
      emailIds.push(queueEmail({
        kind: 'section_reopened', to: author.email,
        subject: section === 'self' ? 'Your self review was reopened' : `Your manager review of ${employee.name} was reopened`,
        body: `Hi ${rules.firstName(author.name)},\n\n${actor.name} reopened ${section === 'self' ? 'your self review' : `your manager review of ${employee.name}`} in the ${cycle.name} review, so you can change it and submit it again.\n\nReason: ${v.reason}\n\nOpen the review: ${reviewLink(reviewId)}\n`,
      }));
    });
    deliverQueued(emailIds);
    return { review: getReview(reviewId), employee, author };
  }

  function releaseEmail(review, cycle, employee) {
    return queueEmail({
      kind: 'review_released', to: employee.email,
      subject: `Your ${cycle.name} review is ready`,
      body: `Hi ${rules.firstName(employee.name)},\n\nYour ${cycle.name} review is ready. Read it, then acknowledge it (you can add a comment):\n\n${reviewLink(review.id)}\n`,
    });
  }

  // R7: release one review (on or after release_on, manager section submitted). Emails the employee.
  function releaseReview(actor, reviewId) {
    requireAdminActor(actor, 'release reviews');
    const { review, cycle, employee } = loadReview(reviewId);
    const st = rules.releaseState(review, cycle, employee, clock.now());
    if (!st.ok) throw new AppError(403, st.reason);
    const now = clock.nowIso();
    const emailIds = [];
    tx(db, () => {
      const fresh = getReview(reviewId);
      const st2 = rules.releaseState(fresh, getCycle(cycle.id), employee, clock.now());
      if (!st2.ok) throw new AppError(403, st2.reason);
      q('UPDATE reviews SET released_at = ? WHERE id = ?').run(now, reviewId);
      logEvent(actor.id, 'review.released', { review_id: reviewId, final_rating: rules.finalRating(fresh) });
      if (employee.active) emailIds.push(releaseEmail(fresh, cycle, employee));
    });
    deliverQueued(emailIds);
    return { review: getReview(reviewId), employee };
  }

  // R7: release every review in the cycle whose manager section is submitted and that isn't released yet.
  function releaseAll(actor, cycleId) {
    requireAdminActor(actor, 'release reviews');
    const cycle = getCycle(cycleId);
    if (!cycle) throw new AppError(404, 'That cycle does not exist.');
    if (cycle.status !== 'active') throw new AppError(403, 'This review cycle is not open.');
    const date = rules.releaseDateState(cycle, clock.now());
    if (!date.ok) throw new AppError(403, date.reason);
    const now = clock.nowIso();
    const emailIds = [];
    const released = [];
    tx(db, () => {
      const ready = q("SELECT * FROM reviews WHERE cycle_id = ? AND manager_status = 'submitted' AND released_at IS NULL").all(cycleId);
      if (!ready.length) throw new AppError(409, 'No reviews are ready to release: every review with a submitted manager review is already released.');
      for (const r of ready) {
        const employee = getPerson(r.employee_id);
        q('UPDATE reviews SET released_at = ? WHERE id = ?').run(now, r.id);
        logEvent(actor.id, 'review.released', { review_id: r.id, final_rating: rules.finalRating(r), all_at_once: true });
        if (employee.active) emailIds.push(releaseEmail(r, cycle, employee));
        released.push(r.id);
      }
    });
    deliverQueued(emailIds);
    return { released, notReady: q("SELECT COUNT(*) AS n FROM reviews WHERE cycle_id = ? AND released_at IS NULL").get(cycleId).n };
  }

  // R8: the employee acknowledges the released review, with an optional comment (up to 1,000 characters).
  function acknowledge(viewer, reviewId, comment) {
    const { review, employee } = openReview(viewer, reviewId);
    const st = rules.acknowledgeState(review, viewer, employee);
    if (!st.ok) throw new AppError(403, st.reason);
    const v = rules.validateAckComment(comment);
    if (v.error) throw new AppError(422, 'Your review was not acknowledged.', { errors: [{ message: v.error, field: 'comment' }], values: { comment: v.comment } });
    const now = clock.nowIso();
    tx(db, () => {
      const fresh = getReview(reviewId);
      const st2 = rules.acknowledgeState(fresh, viewer, employee);
      if (!st2.ok) throw new AppError(403, st2.reason);
      q('UPDATE reviews SET acknowledged_at = ?, acknowledgement_comment = ? WHERE id = ?').run(now, v.comment, reviewId);
      logEvent(viewer.id, 'review.acknowledged', { review_id: reviewId, comment: v.comment });
    });
    return getReview(reviewId);
  }

  // Cycle dashboard rows: every review with each step's status and peer counts.
  function dashboardRows(cycleId) {
    const counts = Object.fromEntries(q(`SELECT pr.review_id,
        SUM(CASE WHEN pr.status IN ('approved','submitted','peer_declined') THEN 1 ELSE 0 END) AS approved,
        SUM(CASE WHEN pr.status = 'submitted' THEN 1 ELSE 0 END) AS submitted,
        SUM(CASE WHEN pr.status = 'proposed' THEN 1 ELSE 0 END) AS proposed
      FROM peer_requests pr JOIN reviews r ON r.id = pr.review_id WHERE r.cycle_id = ? GROUP BY pr.review_id`).all(cycleId).map((x) => [x.review_id, x]));
    return reviewsForCycle(cycleId).map((r) => ({ ...r, peers: counts[r.id] || { approved: 0, submitted: 0, proposed: 0 } }));
  }

  // ---------- Phase 4: reminders (R9), the overdue list, History (section 9 screen 5), CSV export (section 12) ----------
  const peopleIndex = () => Object.fromEntries(listPeople().map((p) => [p.id, p]));
  const requestsForCycle = (cycleId) => q('SELECT pr.* FROM peer_requests pr JOIN reviews r ON r.id = pr.review_id WHERE r.cycle_id = ? ORDER BY pr.rowid').all(cycleId);
  function cyclePending(cycleId, people) {
    return reminders.pendingItems({ reviews: q('SELECT * FROM reviews WHERE cycle_id = ?').all(cycleId), requests: requestsForCycle(cycleId), peopleById: people });
  }
  const sectionStatusText = (s) => ({ not_started: 'not started', draft: 'draft saved', submitted: 'submitted' }[s] || s);

  // One reminder email for one person and one step, listing every pending item they have for it.
  function reminderEmail(cycle, plan, owner, items, people) {
    const name = (id) => (people[id] ? people[id].name : id);
    const whenText = plan.when === 'due_today' ? 'today' : 'in 3 days';
    const lines = [];
    let subject; let what;
    if (plan.step === 'self') {
      subject = `Your self review is due ${whenText}`;
      what = 'your self review';
      for (const i of items) lines.push(`- Your ${cycle.name} self review (${sectionStatusText(i.status)}): ${reviewLink(i.review_id)}`);
    } else if (plan.step === 'peer') {
      const fb = items.filter((i) => i.kind === 'peer_feedback');
      const ap = items.filter((i) => i.kind === 'peer_approval');
      subject = fb.length ? `Your peer feedback is due ${whenText}` : `Peer approvals are due ${whenText}`;
      what = fb.length && ap.length ? 'peer feedback and peer approvals' : fb.length ? 'peer feedback' : 'approving or declining proposed peers';
      for (const i of fb) lines.push(`- Peer feedback for ${name(i.employee_id)}: ${appUrl}/reviews/${i.review_id}/peer`);
      for (const i of ap) lines.push(`- Approve or decline ${name(i.peer_id)} as a peer for ${name(i.employee_id)}: ${appUrl}/peers`);
    } else {
      subject = items.length === 1 ? `Your manager review of ${name(items[0].employee_id)} is due ${whenText}` : `Your ${items.length} manager reviews are due ${whenText}`;
      what = items.length === 1 ? 'your manager review' : 'your manager reviews';
      for (const i of items) lines.push(`- ${name(i.employee_id)}'s manager review (${sectionStatusText(i.status)}): ${reviewLink(i.review_id)}`);
    }
    const body = `Hi ${rules.firstName(owner.name)},\n\nA reminder that ${what} for the ${cycle.name} review ${plan.when === 'due_today' ? 'is due today' : 'is due in 3 days'}, ${fmtDate(plan.due)} (ends 23:59 America/Chicago).\n\nStill to do:\n${lines.join('\n')}\n`;
    return { subject, body };
  }

  // R9: the daily reminder job. Three days before each due date and on the day, everyone
  // with a pending item for that step gets one email listing them. Safe to run twice:
  // each (cycle, step, due date, reminder, person) is recorded in reminders_sent.
  function runReminderJob(actorId, { source = 'manual' } = {}) {
    const today = clock.today();
    const now = clock.nowIso();
    const emailIds = [];
    const sent = [];
    const plans = [];
    let alreadySent = 0;
    tx(db, () => {
      const people = peopleIndex();
      for (const cycle of q("SELECT * FROM cycles WHERE status = 'active' ORDER BY launched_at").all()) {
        const plan = reminders.reminderPlan(cycle, today);
        if (!plan.length) continue;
        const items = cyclePending(cycle.id, people);
        for (const p of plan) {
          plans.push({ cycle_id: cycle.id, cycle: cycle.name, ...p });
          const recs = reminders.reminderRecipients(items, p.step).sort((a, b) => people[a.owner_id].name.localeCompare(people[b.owner_id].name));
          for (const rec of recs) {
            const owner = people[rec.owner_id];
            const done = q('SELECT 1 FROM reminders_sent WHERE cycle_id = ? AND step = ? AND due_date = ? AND reminder = ? AND person_id = ?')
              .get(cycle.id, p.step, p.due, p.when, owner.id);
            if (done) { alreadySent++; continue; }
            const mail = reminderEmail(cycle, p, owner, rec.items, people);
            const nid = queueEmail({ kind: 'reminder', to: owner.email, subject: mail.subject, body: mail.body });
            q('INSERT INTO reminders_sent (id, cycle_id, step, due_date, reminder, person_id, notification_id, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
              .run(newId('rem'), cycle.id, p.step, p.due, p.when, owner.id, nid, now);
            logEvent(actorId, 'reminder.sent', { cycle_id: cycle.id, step: p.step, reminder: p.when, due_date: p.due, person_id: owner.id, items: rec.items.map((i) => i.key), notification_id: nid });
            emailIds.push(nid);
            sent.push({ to: owner.email, name: owner.name, step: p.step, reminder: p.when, subject: mail.subject, items: rec.items.length });
          }
        }
      }
      logEvent(actorId, 'reminder_job.ran', { date: today, source, sent: sent.length, already_sent: alreadySent });
    });
    deliverQueued(emailIds);
    return { date: today, sent, already_sent: alreadySent, plans };
  }
  function lastReminderRun() {
    const e = q("SELECT * FROM events WHERE type = 'reminder_job.ran' ORDER BY rowid DESC LIMIT 1").get();
    return e ? { at: e.at, actor: e.actor, ...JSON.parse(e.data) } : null;
  }

  // R9: the overdue list for a cycle (admins), from the day after each due date.
  function overdueList(cycleId) {
    const cycle = getCycle(cycleId);
    if (!cycle) throw new AppError(404, 'That cycle does not exist.');
    const people = peopleIndex();
    const name = (id) => (id && people[id] ? people[id].name : '');
    return reminders.overdueItems(cycle, cyclePending(cycleId, people), clock.now()).map((it) => ({
      ...it, label: reminders.ITEM_LABELS[it.kind], owner_name: name(it.owner_id), employee_name: name(it.employee_id), peer_name: name(it.peer_id),
    }));
  }

  // History rows: every review of a person, newest cycle first, with peer counts.
  function historyRows(personId) {
    const rows = q(`SELECT r.*, c.name AS cycle_name, c.status AS cycle_status, c.self_due, c.release_on, m.name AS manager_name
       FROM reviews r JOIN cycles c ON c.id = r.cycle_id JOIN persons m ON m.id = r.manager_id
       WHERE r.employee_id = ? ORDER BY c.self_due DESC, c.launched_at DESC`).all(personId);
    return rows.map((r) => {
      const pc = q(`SELECT SUM(CASE WHEN status IN ('approved','submitted','peer_declined') THEN 1 ELSE 0 END) AS approved,
          SUM(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END) AS submitted FROM peer_requests WHERE review_id = ?`).get(r.id);
      return { ...r, peers: { approved: pc.approved || 0, submitted: pc.submitted || 0 } };
    });
  }

  // Section 9 screen 5 + R2: a person's reviews by cycle.
  //   own     - the person themselves: only their released reviews (plus a pointer to an
  //             in-progress review in the open cycle, which shows them only their self review)
  //   admin   - every review of the person
  //   manager - only the reviews on which the viewer is the manager (R2)
  function historyView(viewer, personId) {
    const person = getPerson(personId);
    if (!person) throw new AppError(404, 'That person does not exist.');
    const all = historyRows(person.id);
    if (viewer.id === person.id) {
      return {
        mode: 'own', person,
        reviews: all.filter((r) => r.released_at).map((r) => ({
          id: r.id, cycle_id: r.cycle_id, cycle_name: r.cycle_name, released_at: r.released_at, final_rating: rules.finalRating(r),
          acknowledged_at: r.acknowledged_at, acknowledgement_comment: r.acknowledgement_comment,
        })),
        inProgress: all.filter((r) => !r.released_at && r.cycle_status === 'active').map((r) => ({
          id: r.id, cycle_id: r.cycle_id, cycle_name: r.cycle_name, self_status: r.self_status, self_submitted_at: r.self_submitted_at, self_due: r.self_due, release_on: r.release_on,
        })),
      };
    }
    if (isAdminActor(viewer)) return { mode: 'admin', person, reviews: all };
    const mine = all.filter((r) => r.manager_id === viewer.id);
    if (!mine.length) throw new AppError(403, `You can't see ${person.name}'s review history: you are neither ${rules.possessive(person.pronouns)} manager on a review nor an admin.`);
    return { mode: 'manager', person, reviews: mine };
  }

  // Section 12: export a cycle as CSV (admins). The exporter's own row holds only what
  // the employee may see of their own review (R2 applies to downloads too).
  function exportCycleCsv(actor, cycleId) {
    requireAdminActor(actor, 'export a cycle');
    const cycle = getCycle(cycleId);
    if (!cycle) throw new AppError(404, 'That cycle does not exist.');
    const day = (iso) => (iso ? localDate(new Date(iso)) : '');
    const data = dashboardRows(cycleId).map((r) => {
      const submitted = r.manager_status === 'submitted';
      if (r.employee_id === actor.id) {
        // Statuses and dates are not review content (section 6), so the admin's own row keeps them;
        // only the ratings follow the employee column of section 6.
        return [r.employee_name, r.employee_team, r.manager_name, r.self_status, day(r.self_submitted_at), r.peers.approved, r.peers.submitted,
          r.manager_status, day(r.manager_submitted_at), '', '', r.released_at && submitted ? rules.finalRating(r) : '', day(r.released_at), day(r.acknowledged_at)];
      }
      return [r.employee_name, r.employee_team, r.manager_name, r.self_status, day(r.self_submitted_at), r.peers.approved, r.peers.submitted,
        r.manager_status, day(r.manager_submitted_at), submitted ? r.overall_rating : '', submitted ? r.calibrated_rating : '',
        submitted ? rules.finalRating(r) : '', day(r.released_at), day(r.acknowledged_at)];
    });
    logEvent(actor.id, 'cycle.exported', { cycle_id: cycleId, rows: data.length });
    const slug = cycle.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'cycle';
    return { cycle, rows: data.length, csv: reminders.toCsv(reminders.CSV_COLUMNS, data), filename: `${slug}-reviews.csv` };
  }

  // ---------- outbox ----------
  function listOutbox({ to, kind } = {}) {
    const where = []; const args = [];
    if (to) { where.push('to_email LIKE ?'); args.push(`%${String(to).trim().toLowerCase()}%`); }
    if (kind) { where.push('kind = ?'); args.push(String(kind)); }
    return q(`SELECT rowid AS seq, * FROM notifications ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY rowid DESC`).all(...args);
  }
  const outboxKinds = () => q('SELECT DISTINCT kind FROM notifications ORDER BY kind').all().map((r) => r.kind);

  // ---------- sessions ----------
  function createSession(personId) {
    const id = require('node:crypto').randomBytes(24).toString('base64url');
    q('INSERT INTO sessions (id, person_id, created_at) VALUES (?, ?, ?)').run(id, personId, new Date().toISOString());
    return id;
  }
  function sessionPerson(sid) {
    if (!sid) return null;
    const row = q('SELECT p.* FROM sessions s JOIN persons p ON p.id = s.person_id WHERE s.id = ?').get(sid);
    if (!row || !row.active) return null;
    return row;
  }
  const deleteSession = (sid) => q('DELETE FROM sessions WHERE id = ?').run(sid || '');

  // A signed-in email must match an active Person in the company domain.
  function signInCheck(email) {
    const e = String(email || '').trim().toLowerCase();
    if (!e.endsWith('@' + companyDomain)) return { ok: false, message: 'Ask people operations to add you.' };
    const p = getPersonByEmail(e);
    if (!p || !p.active) return { ok: false, message: 'Ask people operations to add you.' };
    return { ok: true, person: p };
  }

  const isManager = (personId) => q('SELECT COUNT(*) AS n FROM persons WHERE manager_id = ?').get(personId).n > 0
    || q("SELECT COUNT(*) AS n FROM reviews r JOIN cycles c ON c.id = r.cycle_id WHERE r.manager_id = ? AND c.status = 'active'").get(personId).n > 0;

  return {
    AppError, companyDomain, appUrl, logEvent, queueEmail, deliverQueued,
    getPerson, getPersonByEmail, listPeople, directReports, createPerson, updatePerson,
    getTemplate, listTemplates, templateInUse, createTemplate, updateTemplate, duplicateTemplate,
    getCycle, listCycles, activeCycle, createCycle, updateCycle, launchCycle,
    getReview, reviewsForCycle, reviewForEmployee, reviewsManagedBy, peerRequestsForReview, peerRequestsWaitingFor,
    answersFor, peerSubmittedCount, isPeerOf, openReview, saveSelf,
    getPeerRequest, peerRequestFor, peerCandidates, peerSlotsLeft, proposePeers, decidePeer,
    openPeerFeedback, savePeerFeedback, peerDecline, listOutbox, outboxKinds,
    runReminderJob, lastReminderRun, overdueList, historyRows, historyView, exportCycleCsv,
    saveManager, managerAnswers, calibrate, reopenSection, releaseReview, releaseAll, acknowledge, dashboardRows, loadReview,
    createSession, sessionPerson, deleteSession, signInCheck, isManager,
  };
}

module.exports = { createService, AppError };
