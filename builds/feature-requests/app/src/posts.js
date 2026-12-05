import { AppError, newId, STATUSES, CLOSED_STATUSES } from './util.js';
import { nowIso } from './clock.js';
import { getSettings, tx } from './db.js';
import { logEvent, actorOf } from './events.js';
import { rankSimilar } from './similar.js';
import { queueEmail, deliverAll } from './outbox.js';
import { postRevenue } from './accounts.js';
import { dailyPostAllowance, formatWait } from './limits.js';

export const MSG = {
  notFound: 'Idea not found.',
  closed: 'This idea is closed to new votes.',
  signInToVote: 'Sign in to vote.',
  teamCantVote: "Team members don't vote as themselves. Add a vote on a customer's behalf instead.",
  alreadyVoted: 'You already voted for this idea.',
  notVoted: "You haven't voted for this idea.",
  signInToPost: 'Sign in to post an idea.',
  titleLength: 'Titles must be 8 to 120 characters.',
  bodyLength: 'Descriptions can be at most 10,000 characters.',
  dailyLimit: (n, wait) => `You've reached the daily limit of ${n} new ideas. You can post another in ${wait}.`,
  postingOff: 'Posting new ideas is turned off right now.',
  signInToFollow: 'Sign in to follow ideas.',
  teamCantFollow: 'Only customers can follow ideas.',
  signInToComment: 'Sign in to comment.',
  emptyComment: 'Write a comment first.',
  longComment: 'Comments can be at most 5,000 characters.',
  votersTeamOnly: 'Only the team can see who voted.',
  internalTeamOnly: 'Only the team can see internal comments.',
};

const VOTES_SQL = '(SELECT COUNT(*) FROM Vote v WHERE v.post_id = p.id)';

function isTeam(viewer) {
  return viewer?.type === 'team';
}

// Looks up a post by number, following merges to the final target (section 13).
// Hidden posts are only visible to the team (R8).
export { isTeam, authorName, voteCount };

export function resolvePost(db, number, viewer) {
  const n = Number(number);
  if (!Number.isInteger(n)) throw new AppError(404, MSG.notFound);
  let post = db.prepare('SELECT * FROM Post WHERE number = ?').get(n);
  if (!post) throw new AppError(404, MSG.notFound);
  const requested = post.number;
  const seen = new Set();
  while (post.merged_into_id && !seen.has(post.id)) {
    seen.add(post.id);
    post = db.prepare('SELECT * FROM Post WHERE id = ?').get(post.merged_into_id);
  }
  if (post.hidden && !isTeam(viewer)) throw new AppError(404, MSG.notFound);
  return { post, redirected: post.number !== requested };
}

function voteCount(db, postId) {
  return db.prepare('SELECT COUNT(*) AS n FROM Vote WHERE post_id = ?').get(postId).n;
}

function hasVoted(db, postId, viewer) {
  if (viewer?.type !== 'customer') return false;
  return !!db.prepare('SELECT 1 FROM Vote WHERE post_id = ? AND customer_id = ?').get(postId, viewer.id);
}

// Section 9, screen 1: sorted by votes (or newest), filter by status, search.
export function listPosts(db, { sort = 'votes', status = 'all', q = '', viewer } = {}) {
  const where = ['p.merged_into_id IS NULL', 'p.hidden = 0'];
  const params = [];
  if (STATUSES.includes(status)) {
    where.push('p.status = ?');
    params.push(status);
  }
  for (const word of String(q ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10)) {
    const like = `%${word.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    where.push("(lower(p.title) LIKE ? ESCAPE '\\' OR lower(p.body) LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  const order = sort === 'newest'
    ? 'p.created_at DESC, p.number DESC'
    : 'votes DESC, p.created_at DESC, p.number DESC';
  const rows = db.prepare(
    `SELECT p.id, p.number, p.title, p.status, p.created_at, ${VOTES_SQL} AS votes,
            (SELECT COUNT(*) FROM Comment c WHERE c.post_id = p.id AND c.internal = 0 AND c.hidden = 0) AS comments
     FROM Post p WHERE ${where.join(' AND ')} ORDER BY ${order}`
  ).all(...params);
  const votedIds = viewer?.type === 'customer'
    ? new Set(db.prepare('SELECT post_id FROM Vote WHERE customer_id = ?').all(viewer.id).map((r) => r.post_id))
    : new Set();
  return rows.map((r) => ({
    number: r.number, title: r.title, status: r.status, created_at: r.created_at,
    votes: r.votes, comments: r.comments, voted: votedIds.has(r.id),
  }));
}

export function similarPosts(db, title, limit = 5) {
  const candidates = db.prepare(
    `SELECT p.number, p.title, p.status, ${VOTES_SQL} AS votes
     FROM Post p WHERE p.merged_into_id IS NULL AND p.hidden = 0`
  ).all();
  return rankSimilar(title, candidates, limit).map((c) => ({
    number: c.number, title: c.title, status: c.status, votes: c.votes,
  }));
}

function authorName(db, author) {
  const [kind, id] = String(author).split(':');
  if (kind === 'team') {
    const m = db.prepare('SELECT name FROM TeamMember WHERE id = ?').get(id);
    return { name: m ? m.name : 'Team member', team: true };
  }
  const c = db.prepare('SELECT name FROM Customer WHERE id = ?').get(id);
  return { name: c?.name || 'Customer', team: false };
}

// R8: hidden comments disappear from the board; the team still sees them (flagged).
function comments(db, postId, internal, { includeHidden = false } = {}) {
  return db.prepare(
    `SELECT * FROM Comment WHERE post_id = ? AND internal = ? ${includeHidden ? '' : 'AND hidden = 0'} ORDER BY created_at, rowid`
  ).all(postId, internal ? 1 : 0)
    .map((c) => {
      const a = authorName(db, c.author);
      const out = { id: c.id, author_name: a.name, author_is_team: a.team, body: c.body, created_at: c.created_at };
      if (includeHidden) out.hidden = !!c.hidden;
      return out;
    });
}

// Section 9, screen 2. R9: what a visitor or customer receives never includes voter
// identities, internal comments or revenue; the team view adds voters and internal comments.
export function postView(db, number, viewer) {
  const { post, redirected } = resolvePost(db, number, viewer);
  const last = db.prepare('SELECT at, note, "to" FROM StatusChange WHERE post_id = ? ORDER BY at DESC, rowid DESC LIMIT 1')
    .get(post.id);
  const view = {
    redirected,
    post: {
      number: post.number,
      title: post.title,
      body: post.body,
      status: post.status,
      status_note: post.status_note,
      status_changed_at: last ? last.at : null,
      created_at: post.created_at,
      votes: voteCount(db, post.id),
      closed: CLOSED_STATUSES.has(post.status),
    },
    viewer_state: {
      voted: hasVoted(db, post.id, viewer),
      following: viewer?.type === 'customer'
        ? !!db.prepare('SELECT 1 FROM Follow WHERE post_id = ? AND customer_id = ?').get(post.id, viewer.id)
        : false,
    },
    comments: comments(db, post.id, false, { includeHidden: isTeam(viewer) }),
  };
  if (isTeam(viewer)) {
    view.post.hidden = !!post.hidden;
    view.team = {
      voters: votersOf(db, post.id),
      revenue: postRevenue(db, post.id, viewer), // R4: team only
      internal_comments: comments(db, post.id, true, { includeHidden: true }),
      status_history: db.prepare('SELECT "from", "to", note, "by", at FROM StatusChange WHERE post_id = ? ORDER BY at, rowid')
        .all(post.id).map((r) => ({ from: r.from, to: r.to, note: r.note, by_name: authorName(db, r.by).name, at: r.at })),
      merged_from: db.prepare('SELECT number, title FROM Post WHERE merged_into_id = ? ORDER BY number').all(post.id)
        .map((r) => ({ ...r })),
      merge_targets: db.prepare('SELECT number, title FROM Post WHERE merged_into_id IS NULL AND id <> ? ORDER BY number')
        .all(post.id).map((r) => ({ ...r })),
    };
  }
  return view;
}

function votersOf(db, postId) {
  return db.prepare(
    `SELECT c.name, c.email, a.company, a.mrr_cents, v.created_at AS voted_at, tm.name AS added_by, v.note
     FROM Vote v JOIN Customer c ON c.id = v.customer_id
     LEFT JOIN Account a ON a.id = c.account_id
     LEFT JOIN TeamMember tm ON tm.id = v.added_by_team_id
     WHERE v.post_id = ? ORDER BY v.created_at, c.email`
  ).all(postId).map((r) => ({ ...r }));
}

export function listVoters(db, number, viewer) {
  if (!isTeam(viewer)) throw new AppError(403, MSG.votersTeamOnly);
  const { post } = resolvePost(db, number, viewer);
  return votersOf(db, post.id);
}

export function listInternalComments(db, number, viewer) {
  if (!isTeam(viewer)) throw new AppError(403, MSG.internalTeamOnly);
  const { post } = resolvePost(db, number, viewer);
  return comments(db, post.id, true);
}

// Section 6: one vote per customer per post; shipped and declined take no new votes.
export function vote(db, number, viewer) {
  return tx(db, () => {
    const { post } = resolvePost(db, number, viewer);
    if (CLOSED_STATUSES.has(post.status)) throw new AppError(409, MSG.closed);
    if (!viewer || viewer.type === 'visitor') throw new AppError(401, MSG.signInToVote);
    if (viewer.type === 'team') throw new AppError(403, MSG.teamCantVote);
    if (hasVoted(db, post.id, viewer)) throw new AppError(409, MSG.alreadyVoted);
    db.prepare('INSERT INTO Vote (post_id, customer_id, created_at, added_by_team_id) VALUES (?, ?, ?, NULL)')
      .run(post.id, viewer.id, nowIso());
    logEvent(db, actorOf(viewer), 'vote_added', { post_id: post.id, number: post.number });
    return { number: post.number, votes: voteCount(db, post.id), voted: true };
  });
}

export function unvote(db, number, viewer) {
  return tx(db, () => {
    const { post } = resolvePost(db, number, viewer);
    if (!viewer || viewer.type === 'visitor') throw new AppError(401, MSG.signInToVote);
    if (viewer.type === 'team') throw new AppError(403, MSG.teamCantVote);
    const r = db.prepare('DELETE FROM Vote WHERE post_id = ? AND customer_id = ?').run(post.id, viewer.id);
    if (r.changes === 0) throw new AppError(409, MSG.notVoted);
    logEvent(db, actorOf(viewer), 'vote_removed', { post_id: post.id, number: post.number });
    return { number: post.number, votes: voteCount(db, post.id), voted: false };
  });
}

export function normalizeTitle(raw) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

// R5: titles of 8 to 120 characters; at most posts_per_day_limit new posts per customer
// per day (rolling 24 hours, see limits.js; team posts are not limited); posting votes
// for the idea automatically (section 6).
export function createPost(db, viewer, { title, body } = {}) {
  if (!viewer || viewer.type === 'visitor') throw new AppError(401, MSG.signInToPost);
  const t = normalizeTitle(title);
  const len = [...t].length;
  if (len < 8 || len > 120) throw new AppError(400, MSG.titleLength);
  const b = String(body ?? '').trim();
  if (b.length > 10_000) throw new AppError(400, MSG.bodyLength);
  return tx(db, () => {
    const settings = getSettings(db);
    if (viewer.type === 'customer') {
      const allowance = dailyPostAllowance(db, viewer.id, settings.posts_per_day_limit);
      if (!allowance.allowed) {
        const err = allowance.retryAfterMs === null
          ? new AppError(403, MSG.postingOff)
          : new AppError(429, MSG.dailyLimit(settings.posts_per_day_limit, formatWait(allowance.retryAfterMs)));
        if (allowance.retryAfterMs) err.retryAfterSeconds = Math.ceil(allowance.retryAfterMs / 1000);
        throw err;
      }
    }
    const number = db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM Post').get().n;
    const id = newId('post');
    const at = nowIso();
    db.prepare(
      `INSERT INTO Post (id, number, title, body, author_customer_id, author_team_id, status, status_note,
                         merged_into_id, hidden, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'under_review', NULL, NULL, 0, ?)`
    ).run(id, number, t, b,
      viewer.type === 'customer' ? viewer.id : null,
      viewer.type === 'team' ? viewer.id : null, at);
    logEvent(db, actorOf(viewer), 'post_created', { post_id: id, number, title: t });
    if (viewer.type === 'customer') {
      db.prepare('INSERT INTO Vote (post_id, customer_id, created_at, added_by_team_id) VALUES (?, ?, ?, NULL)')
        .run(id, viewer.id, at);
      logEvent(db, actorOf(viewer), 'vote_added', { post_id: id, number, automatic: true });
    }
    return { number, title: t, votes: viewer.type === 'customer' ? 1 : 0 };
  });
}

export function follow(db, number, viewer, on = true) {
  return tx(db, () => {
    const { post } = resolvePost(db, number, viewer);
    if (!viewer || viewer.type === 'visitor') throw new AppError(401, MSG.signInToFollow);
    if (viewer.type !== 'customer') throw new AppError(403, MSG.teamCantFollow);
    if (on) {
      const r = db.prepare('INSERT OR IGNORE INTO Follow (post_id, customer_id, created_at) VALUES (?, ?, ?)')
        .run(post.id, viewer.id, nowIso());
      if (r.changes) logEvent(db, actorOf(viewer), 'followed', { post_id: post.id, number: post.number });
    } else {
      const r = db.prepare('DELETE FROM Follow WHERE post_id = ? AND customer_id = ?').run(post.id, viewer.id);
      if (r.changes) logEvent(db, actorOf(viewer), 'unfollowed', { post_id: post.id, number: post.number });
    }
    return { number: post.number, following: on };
  });
}

// Public comments. Section 10: followers get "New comment on <title>", except the commenter.
// Internal comments are a team action in team.js and never email customers.
export function addComment(db, number, viewer, body, { baseUrl = '' } = {}) {
  if (!viewer || viewer.type === 'visitor') throw new AppError(401, MSG.signInToComment);
  const b = String(body ?? '').trim();
  if (!b) throw new AppError(400, MSG.emptyComment);
  if (b.length > 5000) throw new AppError(400, MSG.longComment);
  const result = tx(db, () => {
    const { post } = resolvePost(db, number, viewer);
    const id = newId('com');
    db.prepare('INSERT INTO Comment (id, post_id, author, body, internal, created_at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(id, post.id, actorOf(viewer), b, nowIso());
    const emails = [];
    const followers = db.prepare(
      `SELECT c.id, c.email FROM Follow f JOIN Customer c ON c.id = f.customer_id
       WHERE f.post_id = ? AND c.unsubscribed_at IS NULL ORDER BY f.created_at, c.email`
    ).all(post.id);
    const who = authorName(db, actorOf(viewer)).name;
    for (const f of followers) {
      if (viewer.type === 'customer' && f.id === viewer.id) continue;
      emails.push(queueEmail(db, {
        kind: 'comment',
        to: f.email,
        subject: `New comment on ${post.title}`,
        body: `${who} commented on "${post.title}", an idea you follow:\n\n${b}\n\nSee the idea: ${baseUrl}/ideas/${post.number}`,
        baseUrl,
      }));
    }
    logEvent(db, actorOf(viewer), 'comment_added', {
      post_id: post.id, number: post.number, comment_id: id, internal: false, emails: emails.length,
    });
    return { id, number: post.number, emails };
  });
  deliverAll(db, result.emails);
  return { id: result.id, number: result.number, emails: result.emails.length };
}

// R5: what the New idea page tells a customer about today's allowance (null for the team).
export function postingAllowance(db, viewer) {
  if (viewer?.type !== 'customer') return null;
  const limit = getSettings(db).posts_per_day_limit;
  const a = dailyPostAllowance(db, viewer.id, limit);
  let message = null;
  if (!a.allowed) message = a.retryAfterMs === null ? MSG.postingOff : MSG.dailyLimit(limit, formatWait(a.retryAfterMs));
  return { ...a, message };
}
