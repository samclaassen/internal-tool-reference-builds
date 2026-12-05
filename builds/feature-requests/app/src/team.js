import { AppError, newId, normalizeEmail, isValidEmail, emailDomain, STATUSES, STATUS_LABELS, CLOSED_STATUSES } from './util.js';
import { nowIso } from './clock.js';
import { getSettings, tx } from './db.js';
import { logEvent, actorOf } from './events.js';
import { queueEmail, deliverAll } from './outbox.js';
import { findOrCreateCustomer } from './auth.js';
import { resolvePost, isTeam, authorName, voteCount, MSG as POST_MSG } from './posts.js';
import { REVENUE_SQL } from './accounts.js';

// Phase 2 team actions: status changes (section 7), merging (section 6), votes on
// behalf (R7), internal comments and hiding (R8), with the section 10 emails.

export const MSG = {
  statusTeamOnly: 'Only the team can change statuses.',
  mergeTeamOnly: 'Only the team can merge ideas.',
  behalfTeamOnly: "Only the team can add votes on a customer's behalf.",
  internalWriteTeamOnly: 'Only the team can write internal comments.',
  hideAdminOnly: 'Only admins can hide or unhide posts and comments.',
  adminTeamOnly: 'The admin area is for the team only.',
  outboxAdminOnly: 'Only admins can see the outbox.',
  badStatus: 'Choose a valid status.',
  sameStatus: (label) => `This idea is already ${label}.`,
  declineNeedsNote: 'Declining an idea requires a public note explaining why.',
  longNote: 'Notes can be at most 2,000 characters.',
  chooseTarget: 'Choose the idea to merge into.',
  targetNotFound: 'The idea to merge into was not found.',
  mergeSelf: "An idea can't be merged into itself.",
  alreadyMerged: (n, title) => `This idea is already merged into #${n} ${title}.`,
  mergeIntoHidden: "You can't merge into a hidden idea.",
  behalfEmail: "Enter the customer's email address.",
  behalfTeamEmail: "That's a team email. Votes on behalf are for customers.",
  behalfNote: 'Add a note about where this request came from.',
  alreadyVotedFor: (name) => `${name} already voted for this idea.`,
  commentNotFound: 'Comment not found.',
  alreadyHidden: 'This is already hidden.',
  notHidden: "This isn't hidden.",
};

const NOTE_MAX = 2000;

function requireTeam(viewer, message) {
  if (!isTeam(viewer)) throw new AppError(viewer?.type === 'visitor' || !viewer ? 401 : 403, message);
}

function requireAdmin(viewer, message) {
  if (!isTeam(viewer) || viewer.role !== 'admin') throw new AppError(viewer?.type === 'visitor' || !viewer ? 401 : 403, message);
}

function cleanNote(raw) {
  const note = String(raw ?? '').trim();
  if (note.length > NOTE_MAX) throw new AppError(400, MSG.longNote);
  return note;
}

// Customers who get notification emails: each once, never unsubscribed ones (R9).
function emailableCustomers(db, customerIds) {
  const seen = new Set();
  const out = [];
  const get = db.prepare('SELECT id, email, name, unsubscribed_at FROM Customer WHERE id = ?');
  for (const id of customerIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const c = get.get(id);
    if (c && !c.unsubscribed_at) out.push(c);
  }
  return out;
}

function voterIds(db, postId) {
  return db.prepare('SELECT customer_id FROM Vote WHERE post_id = ? ORDER BY created_at, customer_id').all(postId).map((r) => r.customer_id);
}

function followerIds(db, postId) {
  return db.prepare('SELECT customer_id FROM Follow WHERE post_id = ? ORDER BY created_at, customer_id').all(postId).map((r) => r.customer_id);
}

// ---------- Section 7: statuses ----------

// Any status can move to any other. Every change writes a StatusChange, sets the
// post's public note, and emails every voter and follower once (with the note).
export function changeStatus(db, number, viewer, { status, note } = {}, { baseUrl = '' } = {}) {
  requireTeam(viewer, MSG.statusTeamOnly);
  const to = String(status ?? '').trim();
  if (!STATUSES.includes(to)) throw new AppError(400, MSG.badStatus);
  const n = cleanNote(note);
  if (to === 'declined' && !n) throw new AppError(400, MSG.declineNeedsNote);
  const result = tx(db, () => {
    const { post } = resolvePost(db, number, viewer);
    if (post.status === to) throw new AppError(409, MSG.sameStatus(STATUS_LABELS[to]));
    const at = nowIso();
    const by = actorOf(viewer);
    db.prepare('UPDATE Post SET status = ?, status_note = ? WHERE id = ?').run(to, n || null, post.id);
    db.prepare('INSERT INTO StatusChange (post_id, "from", "to", note, "by", at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(post.id, post.status, to, n || null, by, at);
    const settings = getSettings(db);
    const recipients = emailableCustomers(db, [...voterIds(db, post.id), ...followerIds(db, post.id)]);
    const label = STATUS_LABELS[to];
    const emails = recipients.map((c) => queueEmail(db, {
      kind: 'status_changed',
      to: c.email,
      subject: `${label}: ${post.title}`,
      body:
        `Hi,\n\n"${post.title}", an idea you voted for or follow on ${settings.board_title}, is now ${label}.` +
        (n ? `\n\nNote from the ${settings.company_name} team:\n${n}` : '') +
        `\n\nSee the idea: ${baseUrl}/ideas/${post.number}`,
      baseUrl,
    }));
    logEvent(db, by, 'status_changed', {
      post_id: post.id, number: post.number, from: post.status, to, note: n || null, emails: emails.length,
    });
    return { number: post.number, title: post.title, from: post.status, status: to, status_note: n || null, emails };
  });
  deliverAll(db, result.emails);
  return { ...result, emails: result.emails.length };
}

// ---------- Section 6: merging ----------

function parseTargetNumber(raw) {
  const s = String(raw ?? '').trim().replace(/^#/, '');
  if (!s) throw new AppError(400, MSG.chooseTarget);
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) throw new AppError(404, MSG.targetNotFound);
  return n;
}

// Moves the duplicate's votes and comments (and follows) to the final target, counting
// each customer once, marks the duplicate merged (its links redirect), and emails the
// duplicate's voters that their vote moved.
export function mergePost(db, number, viewer, { target } = {}, { baseUrl = '' } = {}) {
  requireTeam(viewer, MSG.mergeTeamOnly);
  const targetNumber = parseTargetNumber(target);
  const result = tx(db, () => {
    const n = Number(number);
    const source = Number.isInteger(n) ? db.prepare('SELECT * FROM Post WHERE number = ?').get(n) : null;
    if (!source) throw new AppError(404, POST_MSG.notFound);
    if (source.merged_into_id) {
      const { post: final } = resolvePost(db, source.number, viewer);
      throw new AppError(409, MSG.alreadyMerged(final.number, final.title));
    }
    let dest;
    try {
      dest = resolvePost(db, targetNumber, viewer).post; // follows merges to the final target (section 13)
    } catch {
      throw new AppError(404, MSG.targetNotFound);
    }
    if (dest.id === source.id) throw new AppError(409, MSG.mergeSelf);
    if (dest.hidden) throw new AppError(409, MSG.mergeIntoHidden);

    const sourceVoters = voterIds(db, source.id);
    let moved = 0;
    let alreadyCounted = 0;
    for (const cid of sourceVoters) {
      const dup = db.prepare('SELECT 1 FROM Vote WHERE post_id = ? AND customer_id = ?').get(dest.id, cid);
      if (dup) {
        db.prepare('DELETE FROM Vote WHERE post_id = ? AND customer_id = ?').run(source.id, cid);
        alreadyCounted++;
      } else {
        db.prepare('UPDATE Vote SET post_id = ? WHERE post_id = ? AND customer_id = ?').run(dest.id, source.id, cid);
        moved++;
      }
    }
    const commentsMoved = db.prepare('UPDATE Comment SET post_id = ? WHERE post_id = ?').run(dest.id, source.id).changes;
    db.prepare(
      `INSERT OR IGNORE INTO Follow (post_id, customer_id, created_at)
       SELECT ?, customer_id, created_at FROM Follow WHERE post_id = ?`
    ).run(dest.id, source.id);
    db.prepare('DELETE FROM Follow WHERE post_id = ?').run(source.id);
    db.prepare('UPDATE Post SET merged_into_id = ? WHERE id = ?').run(dest.id, source.id);

    const settings = getSettings(db);
    const emails = emailableCustomers(db, sourceVoters).map((c) => queueEmail(db, {
      kind: 'merged',
      to: c.email,
      subject: `Your vote moved to ${dest.title}`,
      body:
        `Hi,\n\nYou voted for "${source.title}" on ${settings.board_title}. It asks for the same thing as ` +
        `"${dest.title}", so we merged the two. Your vote now counts for "${dest.title}" ` +
        `(once, even if you had voted for both).\n\nSee the idea: ${baseUrl}/ideas/${dest.number}`,
      baseUrl,
    }));
    const votes = voteCount(db, dest.id);
    logEvent(db, actorOf(viewer), 'post_merged', {
      post_id: source.id, number: source.number, into_post_id: dest.id, into_number: dest.number,
      votes_moved: moved, votes_already_counted: alreadyCounted, comments_moved: commentsMoved, emails: emails.length,
    });
    return {
      merged: source.number, number: dest.number, title: dest.title, votes,
      votes_moved: moved, votes_already_counted: alreadyCounted, comments_moved: commentsMoved, emails,
    };
  });
  deliverAll(db, result.emails);
  return { ...result, emails: result.emails.length };
}

// ---------- R7: votes on behalf ----------

function displayName(c) {
  const first = String(c.name || '').trim().split(/\s+/)[0];
  return first || c.email;
}

export function addVoteOnBehalf(db, number, viewer, { email, note, name } = {}) {
  requireTeam(viewer, MSG.behalfTeamOnly);
  const e = normalizeEmail(email);
  if (!isValidEmail(e)) throw new AppError(400, MSG.behalfEmail);
  const n = cleanNote(note);
  if (!n) throw new AppError(400, MSG.behalfNote);
  const nm = String(name ?? '').trim().slice(0, 200);
  return tx(db, () => {
    if (emailDomain(e) === getSettings(db).company_domain) throw new AppError(400, MSG.behalfTeamEmail);
    const { post } = resolvePost(db, number, viewer);
    if (CLOSED_STATUSES.has(post.status)) throw new AppError(409, POST_MSG.closed);
    let customer = findOrCreateCustomer(db, e, nm || null);
    if (nm && !customer.name) {
      db.prepare('UPDATE Customer SET name = ? WHERE id = ?').run(nm, customer.id);
      customer = { ...customer, name: nm };
    }
    if (db.prepare('SELECT 1 FROM Vote WHERE post_id = ? AND customer_id = ?').get(post.id, customer.id)) {
      throw new AppError(409, MSG.alreadyVotedFor(displayName(customer)));
    }
    db.prepare('INSERT INTO Vote (post_id, customer_id, created_at, added_by_team_id, note) VALUES (?, ?, ?, ?, ?)')
      .run(post.id, customer.id, nowIso(), viewer.id, n);
    logEvent(db, actorOf(viewer), 'vote_added_on_behalf', {
      post_id: post.id, number: post.number, customer_id: customer.id, email: e, note: n,
    });
    return { number: post.number, votes: voteCount(db, post.id), email: e, added_by: viewer.name, note: n };
  });
}

// ---------- R8: internal comments ----------

export function addInternalComment(db, number, viewer, body) {
  requireTeam(viewer, MSG.internalWriteTeamOnly);
  const b = String(body ?? '').trim();
  if (!b) throw new AppError(400, POST_MSG.emptyComment);
  if (b.length > 5000) throw new AppError(400, POST_MSG.longComment);
  return tx(db, () => {
    const { post } = resolvePost(db, number, viewer);
    const id = newId('com');
    db.prepare('INSERT INTO Comment (id, post_id, author, body, internal, created_at, hidden) VALUES (?, ?, ?, ?, 1, ?, 0)')
      .run(id, post.id, actorOf(viewer), b, nowIso());
    logEvent(db, actorOf(viewer), 'comment_added', { post_id: post.id, number: post.number, comment_id: id, internal: true });
    return { id, number: post.number, internal: true };
  });
}

// ---------- R8: hiding ----------

export function setPostHidden(db, number, viewer, hidden) {
  requireAdmin(viewer, MSG.hideAdminOnly);
  return tx(db, () => {
    const { post } = resolvePost(db, number, viewer);
    if (!!post.hidden === !!hidden) throw new AppError(409, hidden ? MSG.alreadyHidden : MSG.notHidden);
    db.prepare('UPDATE Post SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, post.id);
    logEvent(db, actorOf(viewer), hidden ? 'post_hidden' : 'post_unhidden', { post_id: post.id, number: post.number });
    return { number: post.number, hidden: !!hidden };
  });
}

export function setCommentHidden(db, commentId, viewer, hidden) {
  requireAdmin(viewer, MSG.hideAdminOnly);
  return tx(db, () => {
    const c = db.prepare('SELECT c.*, p.number FROM Comment c JOIN Post p ON p.id = c.post_id WHERE c.id = ?').get(String(commentId ?? ''));
    if (!c) throw new AppError(404, MSG.commentNotFound);
    if (!!c.hidden === !!hidden) throw new AppError(409, hidden ? MSG.alreadyHidden : MSG.notHidden);
    db.prepare('UPDATE Comment SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, c.id);
    logEvent(db, actorOf(viewer), hidden ? 'comment_hidden' : 'comment_unhidden', { comment_id: c.id, post_id: c.post_id, number: c.number });
    return { id: c.id, number: c.number, hidden: !!hidden };
  });
}

// ---------- Admin screen data ----------

const ADMIN_SORTS = {
  votes: 'votes DESC, p.number',
  newest: 'p.created_at DESC, p.number DESC',
  status: "CASE p.status WHEN 'under_review' THEN 0 WHEN 'planned' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'shipped' THEN 3 ELSE 4 END, votes DESC",
  title: 'lower(p.title), p.number',
  last_change: 'last_status_change DESC NULLS LAST, p.number',
  revenue: 'revenue_cents DESC, votes DESC, p.number', // Phase 3 (R4)
};
export const ADMIN_SORT_KEYS = Object.keys(ADMIN_SORTS);

export function adminPosts(db, viewer, { sort = 'votes' } = {}) {
  requireTeam(viewer, MSG.adminTeamOnly);
  const order = ADMIN_SORTS[sort] || ADMIN_SORTS.votes;
  return db.prepare(
    `SELECT p.number, p.title, p.status, p.hidden, p.created_at,
            (SELECT COUNT(*) FROM Vote v WHERE v.post_id = p.id) AS votes,
            (SELECT COUNT(*) FROM Comment c WHERE c.post_id = p.id AND c.internal = 0) AS comments,
            (SELECT COUNT(*) FROM Comment c WHERE c.post_id = p.id AND c.internal = 1) AS internal_comments,
            (SELECT MAX(at) FROM StatusChange s WHERE s.post_id = p.id) AS last_status_change,
            ${REVENUE_SQL} AS revenue_cents
     FROM Post p WHERE p.merged_into_id IS NULL ORDER BY ${order}`
  ).all().map((r) => ({ ...r, hidden: !!r.hidden }));
}

export function mergedPosts(db, viewer) {
  requireTeam(viewer, MSG.adminTeamOnly);
  return db.prepare('SELECT number, title FROM Post WHERE merged_into_id IS NOT NULL ORDER BY number').all()
    .map((r) => {
      const { post } = resolvePost(db, r.number, viewer);
      return { number: r.number, title: r.title, into_number: post.number, into_title: post.title };
    });
}

export function hiddenItems(db, viewer) {
  requireTeam(viewer, MSG.adminTeamOnly);
  const posts = db.prepare('SELECT number, title, created_at FROM Post WHERE hidden = 1 ORDER BY number').all().map((r) => ({ ...r }));
  const comments = db.prepare(
    `SELECT c.id, c.author, c.body, c.internal, c.created_at, p.number, p.title
     FROM Comment c JOIN Post p ON p.id = c.post_id WHERE c.hidden = 1 ORDER BY c.created_at, c.rowid`
  ).all().map((r) => ({
    id: r.id, number: r.number, post_title: r.title, body: r.body, internal: !!r.internal,
    created_at: r.created_at, author_name: authorName(db, r.author).name,
  }));
  return { posts, comments };
}
