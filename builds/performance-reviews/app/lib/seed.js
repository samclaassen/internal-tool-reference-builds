'use strict';
// Section 14 seed data. Every date is relative to the dev clock's "today" (T).
// With the default anchor, T is Thursday Oct 15 2026, so: launched Mon Oct 12,
// cutoff Sep 30, self due Thu Oct 22, peer due Thu Oct 29, manager due Thu Nov 5,
// release on Thu Nov 12, Nate Bell started Oct 1.
const { addDays, parseDateStr, zonedToUtc, fmtDate } = require('./time');
const { newId } = require('./db');

const DOMAIN = 'pinecrest.example';

const TEMPLATE_QUESTIONS = [
  { id: 'went_well', text: 'What went well this half?', kind: 'text', audience: 'both', required: true },
  { id: 'do_better', text: 'What would you like to do better next half?', kind: 'text', audience: 'both', required: true },
  { id: 'quality', text: 'Quality of work', kind: 'rating', audience: 'both', required: true },
  { id: 'collaboration', text: 'Collaboration', kind: 'rating', audience: 'both', required: true },
  { id: 'ownership', text: 'Ownership', kind: 'rating', audience: 'both', required: true },
  { id: 'overall', text: 'Overall rating', kind: 'rating', audience: 'manager', required: true },
  { id: 'peer_keep', text: 'What should {name} keep doing?', kind: 'text', audience: 'peer', required: true },
  { id: 'peer_differently', text: 'What could {name} do differently?', kind: 'text', audience: 'peer', required: true },
];

// [key, name, title, team, manager key, role, pronouns, start offset in days from T]
const PEOPLE = [
  ['dan', 'Dan Price', 'CEO', 'Leadership', null, 'member', 'he', -2400],
  ['hannah', 'Hannah Cole', 'Head of People', 'People', 'dan', 'admin', 'she', -1500],
  ['marcus', 'Marcus Webb', 'Engineering lead', 'Engineering', 'dan', 'member', 'he', -1400],
  ['sofia', 'Sofia Ruiz', 'Design lead', 'Design', 'dan', 'member', 'she', -1300],
  ['ivy', 'Ivy Tan', 'Engineer', 'Engineering', 'marcus', 'member', 'she', -700],
  ['leo', 'Leo Grant', 'Engineer', 'Engineering', 'marcus', 'member', 'he', -520],
  ['kai', 'Kai Moore', 'Designer', 'Design', 'sofia', 'member', 'he', -610],
  ['ella', 'Ella Ford', 'Designer', 'Design', 'sofia', 'member', 'she', -430],
  ['nate', 'Nate Bell', 'Designer', 'Design', 'sofia', 'member', 'he', -14], // started Oct 1
];

const SELF_ANSWERS = {
  ivy: {
    went_well: 'I shipped the new billing export end to end, wrote the migration plan, and cut the nightly job time from 40 minutes to 6.',
    do_better: 'I want to write design docs earlier, before I start building, so reviewers can push back while changes are still cheap.',
    quality: 4, collaboration: 4, ownership: 5,
  },
  kai: {
    went_well: 'I redesigned the onboarding flow with research from twelve customer interviews, and activation went up in the first month.',
    do_better: 'I would like to share work in progress more often instead of waiting until a design feels finished.',
    quality: 4, collaboration: 3, ownership: 4,
  },
  sofia: {
    went_well: 'The design team moved to a shared component library, and we hired Nate after a hiring process I rebuilt from scratch.',
    do_better: 'I want to give my designers clearer written feedback and protect more of my own time for hands-on design.',
    quality: 4, collaboration: 4, ownership: 4,
  },
};
// Leo's draft: partly answered, so submitting it as-is is refused.
const LEO_DRAFT = {
  went_well: 'I took over the search indexing service and fixed the flaky deploys that had been failing about once a week.',
  quality: 4,
};

function seed(db, clock) {
  const T = clock.today();
  const day = (n) => addDays(T, n);
  const at = (n, hh = 9, mm = 0) => {
    const p = parseDateStr(day(n));
    return zonedToUtc(p.y, p.mo, p.d, hh, mm).toISOString();
  };
  const ins = (sql, ...args) => db.prepare(sql).run(...args);
  const pid = (k) => `p_${k}`;
  const email = (k) => `${k}@${DOMAIN}`;
  const event = (when, actor, type, data) => ins('INSERT INTO events (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)', newId('evt'), when, actor, type, JSON.stringify(data));
  const mail = (kind, to, subject, body) => ins("INSERT INTO notifications (id, kind, to_email, subject, body, status) VALUES (?, ?, ?, ?, ?, 'logged')", newId('ntf'), kind, to, subject, body);
  const answer = (reviewId, author, section, qid, text, rating, when) => ins(
    'INSERT INTO answers (id, review_id, author_id, section, question_id, text, rating, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    newId('ans'), reviewId, author, section, qid, text, rating, when);
  const writeAnswers = (reviewId, author, section, obj, when) => {
    for (const [qid, v] of Object.entries(obj)) {
      if (typeof v === 'number') answer(reviewId, author, section, qid, null, v, when);
      else answer(reviewId, author, section, qid, v, null, when);
    }
  };

  db.exec('BEGIN');
  try {
    // People (managers first so the foreign key resolves).
    for (const [k, name, title, team, mgr, role, pronouns, startOff] of PEOPLE) {
      ins(`INSERT INTO persons (id, name, email, title, team, role, manager_id, start_date, active, pronouns) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        pid(k), name, email(k), title, team, role, mgr ? pid(mgr) : null, day(startOff), pronouns);
    }
    ins('INSERT INTO templates (id, name, questions) VALUES (?, ?, ?)', 't_half_year', 'Half-year review', JSON.stringify(TEMPLATE_QUESTIONS));

    // ----- H1 2026: closed. Same schedule shape, 26 weeks earlier. -----
    const H1 = -182;
    ins(`INSERT INTO cycles (id, name, template_id, status, start_date_cutoff, self_due, peer_due, manager_due, release_on, share_peer_feedback, peer_min_for_sharing, launched_at, closed_at)
         VALUES ('c_h1_2026', 'H1 2026', 't_half_year', 'closed', ?, ?, ?, ?, ?, 1, 2, ?, ?)`,
      day(H1 - 15), day(H1 + 7), day(H1 + 14), day(H1 + 21), day(H1 + 28), at(H1 - 3, 9), at(H1 + 35, 9));
    ins(`INSERT INTO reviews (id, cycle_id, employee_id, manager_id, self_status, manager_status, self_submitted_at, manager_submitted_at, overall_rating, released_at, acknowledged_at, acknowledgement_comment)
         VALUES ('r_h1_ivy', 'c_h1_2026', 'p_ivy', 'p_marcus', 'submitted', 'submitted', ?, ?, 4, ?, ?, ?)`,
      at(H1 + 5, 15), at(H1 + 19, 11), at(H1 + 28, 10), at(H1 + 30, 13),
      'Thanks, Marcus. I agree on the design-doc point and will bring a draft to our next one-on-one.');
    writeAnswers('r_h1_ivy', 'p_ivy', 'self', {
      went_well: 'I owned the reporting rewrite and paired with Leo on the API pagination work, which unblocked two customer launches.',
      do_better: 'I want to ask for help sooner when I am stuck, rather than spending a full day on a problem alone.',
      quality: 4, collaboration: 4, ownership: 4,
    }, at(H1 + 5, 15));
    writeAnswers('r_h1_ivy', 'p_marcus', 'manager', {
      went_well: 'Ivy delivered the reporting rewrite on time with almost no production issues and raised the bar for code review on the team.',
      do_better: 'Write short design docs before larger changes so the team can weigh in earlier and decisions are recorded.',
      quality: 4, collaboration: 4, ownership: 5, overall: 4,
    }, at(H1 + 19, 11));
    event(at(H1 - 3, 9), 'p_hannah', 'cycle.launched', { cycle_id: 'c_h1_2026', review_count: 1 });
    event(at(H1 + 28, 10), 'p_hannah', 'review.released', { review_id: 'r_h1_ivy' });
    event(at(H1 + 30, 13), 'p_ivy', 'review.acknowledged', { review_id: 'r_h1_ivy' });
    event(at(H1 + 35, 9), 'p_hannah', 'cycle.closed', { cycle_id: 'c_h1_2026' });

    // ----- H2 2026: active, launched three days ago. -----
    const h2 = {
      cutoff: day(-15), self_due: day(7), peer_due: day(14), manager_due: day(21), release_on: day(28),
    };
    const launchedAt = at(-3, 9);
    ins(`INSERT INTO cycles (id, name, template_id, status, start_date_cutoff, self_due, peer_due, manager_due, release_on, share_peer_feedback, peer_min_for_sharing, launched_at, closed_at)
         VALUES ('c_h2_2026', 'H2 2026', 't_half_year', 'active', ?, ?, ?, ?, ?, 1, 2, ?, NULL)`,
      h2.cutoff, h2.self_due, h2.peer_due, h2.manager_due, h2.release_on, launchedAt);
    event(launchedAt, 'p_hannah', 'cycle.launched', { cycle_id: 'c_h2_2026', review_count: 7 });

    const h2People = ['hannah', 'marcus', 'sofia', 'ivy', 'leo', 'kai', 'ella'];
    const mgrOf = Object.fromEntries(PEOPLE.map((p) => [p[0], p[4]]));
    const nameOf = Object.fromEntries(PEOPLE.map((p) => [p[0], p[1]]));
    const submittedAt = { ivy: at(-2, 14, 10), kai: at(-1, 11, 5), sofia: at(-1, 16, 30) };
    for (const k of h2People) {
      const rid = `r_h2_${k}`;
      const submitted = submittedAt[k];
      const selfStatus = submitted ? 'submitted' : (k === 'leo' ? 'draft' : 'not_started');
      ins(`INSERT INTO reviews (id, cycle_id, employee_id, manager_id, self_status, manager_status, self_submitted_at) VALUES (?, 'c_h2_2026', ?, ?, ?, 'not_started', ?)`,
        rid, pid(k), pid(mgrOf[k]), selfStatus, submitted || null);
      event(launchedAt, 'p_hannah', 'review.created', { review_id: rid, cycle_id: 'c_h2_2026', employee_id: pid(k), manager_id: pid(mgrOf[k]) });
      mail('cycle_launched', email(k), `H2 2026 review: your self review is due ${fmtDate(h2.self_due)}`,
        `Hi ${nameOf[k].split(' ')[0]},\n\nThe H2 2026 review cycle has started. Your self review is due ${fmtDate(h2.self_due)}.\n\nOpen your review: /reviews/${rid}\n`);
      if (submitted) {
        writeAnswers(rid, pid(k), 'self', SELF_ANSWERS[k], submitted);
        event(submitted, pid(k), 'self_review.submitted', { review_id: rid });
      }
    }
    writeAnswers('r_h2_leo', 'p_leo', 'self', LEO_DRAFT, at(-1, 17, 20));
    event(at(-1, 17, 20), 'p_leo', 'self_review.draft_saved', { review_id: 'r_h2_leo' });

    // Peers: Ivy proposed Kai and Leo, Marcus approved both; Kai proposed Ivy and Ella, waiting for Sofia.
    const peer = (id, rid, peerKey, status, decidedBy, when, proposer) => {
      ins('INSERT INTO peer_requests (id, review_id, peer_id, status, decided_by, reason, submitted_at) VALUES (?, ?, ?, ?, ?, NULL, NULL)',
        id, rid, pid(peerKey), status, decidedBy ? pid(decidedBy) : null);
      event(when.proposed, pid(proposer), 'peer.proposed', { peer_request_id: id, review_id: rid, peer_id: pid(peerKey) });
      if (status === 'approved') {
        event(when.decided, pid(decidedBy), 'peer.approved', { peer_request_id: id, review_id: rid, peer_id: pid(peerKey) });
        mail('peer_approved', email(peerKey), `${nameOf[proposer]} asked for your feedback (due ${fmtDate(h2.peer_due)})`,
          `Hi ${nameOf[peerKey].split(' ')[0]},\n\n${nameOf[proposer]} asked for your feedback in the H2 2026 review. It is due ${fmtDate(h2.peer_due)}.\n\nGive your feedback: /reviews/${rid}/peer\n`);
      }
    };
    peer('pr_ivy_kai', 'r_h2_ivy', 'kai', 'approved', 'marcus', { proposed: at(-2, 14, 20), decided: at(-1, 10, 0) }, 'ivy');
    peer('pr_ivy_leo', 'r_h2_ivy', 'leo', 'approved', 'marcus', { proposed: at(-2, 14, 21), decided: at(-1, 10, 1) }, 'ivy');
    peer('pr_kai_ivy', 'r_h2_kai', 'ivy', 'proposed', null, { proposed: at(-1, 11, 10) }, 'kai');
    peer('pr_kai_ella', 'r_h2_kai', 'ella', 'proposed', null, { proposed: at(-1, 11, 11) }, 'kai');

    event(clock.nowIso(), null, 'seed.loaded', { today: T });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { seed, TEMPLATE_QUESTIONS, DOMAIN };
