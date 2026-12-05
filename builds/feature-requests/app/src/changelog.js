import { AppError, newId } from './util.js';
import { now, nowIso } from './clock.js';
import { getSettings, tx } from './db.js';
import { logEvent, actorOf } from './events.js';
import { queueEmail, deliverAll } from './outbox.js';

// Phase 3: the Roadmap (section 9, screen 4; section 7) and the Changelog (screen 5, R6).

export const ROADMAP_SHIPPED_DAYS = 90;

export const MSG = {
  teamOnly: 'Only the team can write changelog entries.',
  publishAdminOnly: 'Only admins can publish changelog entries.',
  notFound: 'Changelog entry not found.',
  titleRequired: 'Give the entry a title.',
  titleLength: 'Titles can be at most 120 characters.',
  bodyLength: 'The entry can be at most 20,000 characters.',
  postNotFound: (n) => `Idea #${n} was not found.`,
  notShipped: (n, title) => `Only shipped ideas can be linked from the changelog. #${n} ${title} isn't shipped yet.`,
  hiddenPost: (n) => `Idea #${n} is hidden and can't be linked from the changelog.`,
  alreadyPublished: 'This entry is already published.',
  publishedReadOnly: "Published entries can't be edited or deleted.",
};

// ---------- Roadmap ----------

// Planned and In progress columns hold every current (not merged, not hidden) post with
// that status, most votes first. Shipped holds posts whose latest change to Shipped is
// within the last 90 days (section 11 clock), most recently shipped first.
// Under review and Declined posts never appear.
export function roadmap(db) {
  const rows = db.prepare(
    `SELECT p.id, p.number, p.title, p.status, p.status_note, p.created_at,
            (SELECT COUNT(*) FROM Vote v WHERE v.post_id = p.id) AS votes,
            (SELECT MAX(at) FROM StatusChange s WHERE s.post_id = p.id AND s."to" = p.status) AS status_at
     FROM Post p
     WHERE p.merged_into_id IS NULL AND p.hidden = 0 AND p.status IN ('planned', 'in_progress', 'shipped')`
  ).all();
  const cutoff = new Date(now().getTime() - ROADMAP_SHIPPED_DAYS * 24 * 3600_000).toISOString();
  const card = (r) => ({
    number: r.number, title: r.title, status: r.status, votes: r.votes,
    since: r.status_at || r.created_at,
  });
  const byVotes = (a, b) => b.votes - a.votes || a.number - b.number;
  return {
    planned: rows.filter((r) => r.status === 'planned').map(card).sort(byVotes),
    in_progress: rows.filter((r) => r.status === 'in_progress').map(card).sort(byVotes),
    shipped: rows.filter((r) => r.status === 'shipped').map(card)
      .filter((c) => c.since >= cutoff)
      .sort((a, b) => (a.since < b.since ? 1 : a.since > b.since ? -1 : a.number - b.number)),
    shipped_window_days: ROADMAP_SHIPPED_DAYS,
  };
}

// ---------- Changelog ----------

function requireTeam(viewer, message) {
  if (viewer?.type !== 'team') throw new AppError(!viewer || viewer.type === 'visitor' ? 401 : 403, message);
}

function requireAdmin(viewer, message) {
  if (viewer?.type !== 'team' || viewer.role !== 'admin') {
    throw new AppError(!viewer || viewer.type === 'visitor' ? 401 : 403, message);
  }
}

// Follows merges to the final post (section 13).
function finalPost(db, postId) {
  let p = db.prepare('SELECT * FROM Post WHERE id = ?').get(postId);
  const seen = new Set();
  while (p && p.merged_into_id && !seen.has(p.id)) {
    seen.add(p.id);
    p = db.prepare('SELECT * FROM Post WHERE id = ?').get(p.merged_into_id);
  }
  return p || null;
}

// An entry's linked posts, resolved through merges, without duplicates.
function linkedPosts(db, entry) {
  let ids = [];
  try { ids = JSON.parse(entry.post_ids || '[]'); } catch { ids = []; }
  const out = [];
  const seen = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    const p = finalPost(db, id);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

function postSummary(db, p) {
  return {
    number: p.number, title: p.title, status: p.status, hidden: !!p.hidden,
    votes: db.prepare('SELECT COUNT(*) AS n FROM Vote WHERE post_id = ?').get(p.id).n,
  };
}

function entryView(db, e, { team = false } = {}) {
  const posts = linkedPosts(db, e).filter((p) => team || !p.hidden).map((p) => postSummary(db, p));
  return { id: e.id, title: e.title, body: e.body, published_at: e.published_at, posts };
}

// Screen 5: published entries, newest first. Visible to everyone.
export function publishedEntries(db) {
  return db.prepare('SELECT * FROM ChangelogEntry WHERE published_at IS NOT NULL ORDER BY published_at DESC, rowid DESC')
    .all().map((e) => entryView(db, e));
}

// Admin: drafts (newest first) and published entries, with who publishing would email.
export function adminEntries(db, viewer) {
  requireTeam(viewer, MSG.teamOnly);
  return db.prepare('SELECT * FROM ChangelogEntry ORDER BY published_at IS NOT NULL, published_at DESC, rowid DESC')
    .all().map((e) => ({
      ...entryView(db, e, { team: true }),
      recipients: e.published_at ? null : recipientsFor(db, linkedPosts(db, e)).length,
    }));
}

export function getEntry(db, viewer, id) {
  requireTeam(viewer, MSG.teamOnly);
  const e = db.prepare('SELECT * FROM ChangelogEntry WHERE id = ?').get(String(id ?? ''));
  if (!e) throw new AppError(404, MSG.notFound);
  return { ...entryView(db, e, { team: true }), recipients: e.published_at ? null : recipientsFor(db, linkedPosts(db, e)).length };
}

// The post picker offers shipped posts that are current (not merged) and not hidden,
// most recently shipped first.
export function pickablePosts(db, viewer) {
  requireTeam(viewer, MSG.teamOnly);
  return db.prepare(
    `SELECT p.number, p.title, p.status,
            (SELECT COUNT(*) FROM Vote v WHERE v.post_id = p.id) AS votes,
            (SELECT MAX(at) FROM StatusChange s WHERE s.post_id = p.id AND s."to" = 'shipped') AS shipped_at
     FROM Post p WHERE p.status = 'shipped' AND p.merged_into_id IS NULL AND p.hidden = 0
     ORDER BY shipped_at DESC, p.number DESC`
  ).all().map((r) => ({ ...r }));
}

// Accepts post numbers as an array, or a string like "3, 4" or "#3 #4".
export function parsePostNumbers(raw) {
  const list = Array.isArray(raw) ? raw : raw == null || raw === '' ? [] : String(raw).split(/[\s,]+/);
  const out = [];
  for (const item of list) {
    const s = String(item).trim().replace(/^#/, '');
    if (!s) continue;
    const n = Number(s);
    if (!Number.isInteger(n) || n <= 0) throw new AppError(400, MSG.postNotFound(s));
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

// Resolves numbers to final, shipped, visible posts; refuses anything else.
function resolveLinked(db, numbers) {
  const ids = [];
  for (const n of numbers) {
    const row = db.prepare('SELECT id FROM Post WHERE number = ?').get(n);
    if (!row) throw new AppError(400, MSG.postNotFound(n));
    const p = finalPost(db, row.id);
    if (p.hidden) throw new AppError(400, MSG.hiddenPost(p.number));
    if (p.status !== 'shipped') throw new AppError(400, MSG.notShipped(p.number, p.title));
    if (!ids.includes(p.id)) ids.push(p.id);
  }
  return ids;
}

function cleanFields({ title, body }) {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (!t) throw new AppError(400, MSG.titleRequired);
  if ([...t].length > 120) throw new AppError(400, MSG.titleLength);
  const b = String(body ?? '').replace(/\r\n/g, '\n').trim();
  if (b.length > 20_000) throw new AppError(400, MSG.bodyLength);
  return { t, b };
}

// Inside a transaction: creates (no id) or updates a draft.
function saveDraftInner(db, viewer, id, fields) {
  const { t, b } = cleanFields(fields);
  const postIds = resolveLinked(db, parsePostNumbers(fields.posts));
  if (id) {
    const e = db.prepare('SELECT * FROM ChangelogEntry WHERE id = ?').get(String(id));
    if (!e) throw new AppError(404, MSG.notFound);
    if (e.published_at) throw new AppError(409, MSG.publishedReadOnly);
    db.prepare('UPDATE ChangelogEntry SET title = ?, body = ?, post_ids = ? WHERE id = ?').run(t, b, JSON.stringify(postIds), e.id);
    logEvent(db, actorOf(viewer), 'changelog_draft_updated', { entry_id: e.id, title: t, post_ids: postIds });
    return e.id;
  }
  const newIdValue = newId('chg');
  db.prepare('INSERT INTO ChangelogEntry (id, title, body, published_at, post_ids) VALUES (?, ?, ?, NULL, ?)')
    .run(newIdValue, t, b, JSON.stringify(postIds));
  logEvent(db, actorOf(viewer), 'changelog_draft_created', { entry_id: newIdValue, title: t, post_ids: postIds });
  return newIdValue;
}

// Voters of the given posts, each once (R6), never unsubscribed customers (R9).
function recipientsFor(db, posts) {
  const seen = new Set();
  const out = [];
  const q = db.prepare(
    `SELECT c.id, c.email, c.unsubscribed_at FROM Vote v JOIN Customer c ON c.id = v.customer_id
     WHERE v.post_id = ? ORDER BY v.created_at, c.email`
  );
  for (const p of posts) {
    for (const c of q.all(p.id)) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      if (!c.unsubscribed_at) out.push(c);
    }
  }
  return out;
}

// Inside a transaction: publishes and queues one email per voter of the linked posts.
function publishInner(db, viewer, id, baseUrl) {
  const e = db.prepare('SELECT * FROM ChangelogEntry WHERE id = ?').get(String(id ?? ''));
  if (!e) throw new AppError(404, MSG.notFound);
  if (e.published_at) throw new AppError(409, MSG.alreadyPublished);
  const posts = linkedPosts(db, e);
  // The linked ideas may have changed since the draft was saved.
  for (const p of posts) {
    if (p.hidden) throw new AppError(400, MSG.hiddenPost(p.number));
    if (p.status !== 'shipped') throw new AppError(400, MSG.notShipped(p.number, p.title));
  }
  const at = nowIso();
  db.prepare('UPDATE ChangelogEntry SET published_at = ?, post_ids = ? WHERE id = ?')
    .run(at, JSON.stringify(posts.map((p) => p.id)), e.id);
  const settings = getSettings(db);
  const subject = `New in ${settings.company_name}: ${e.title}`;
  const voteQ = db.prepare('SELECT 1 FROM Vote WHERE post_id = ? AND customer_id = ?');
  const emails = recipientsFor(db, posts).map((c) => {
    const theirs = posts.filter((p) => voteQ.get(p.id, c.id)).map((p) => `- ${p.title}: ${baseUrl}/ideas/${p.number}`);
    return queueEmail(db, {
      kind: 'changelog',
      to: c.email,
      subject,
      body:
        `Hi,\n\nNew in ${settings.company_name}: ${e.title}\n\n${e.body ? `${e.body}\n\n` : ''}` +
        `You voted for ${theirs.length === 1 ? 'this idea' : 'these ideas'} on ${settings.board_title}:\n${theirs.join('\n')}\n\n` +
        `Read the changelog: ${baseUrl}/changelog#entry-${e.id}`,
      baseUrl,
    });
  });
  logEvent(db, actorOf(viewer), 'changelog_published', {
    entry_id: e.id, title: e.title, post_ids: posts.map((p) => p.id), emails: emails.length,
  });
  return { id: e.id, title: e.title, published_at: at, posts: posts.map((p) => p.number), emails };
}

// Team members and admins draft entries (section 4).
export function saveDraft(db, viewer, id, fields = {}) {
  requireTeam(viewer, MSG.teamOnly);
  const entryId = tx(db, () => saveDraftInner(db, viewer, id, fields));
  return getEntry(db, viewer, entryId);
}

// Admins publish (section 4: "the changelog"). R6: the entry appears on /changelog and
// each voter of its linked posts gets one email, however many of them they voted for.
export function publishEntry(db, viewer, id, { baseUrl = '' } = {}) {
  requireAdmin(viewer, MSG.publishAdminOnly);
  const r = tx(db, () => publishInner(db, viewer, id, baseUrl));
  deliverAll(db, r.emails);
  return { ...r, emails: r.emails.length };
}

// Save (create or update) and publish in one step; nothing is saved if publishing is refused.
export function saveAndPublish(db, viewer, id, fields = {}, { baseUrl = '' } = {}) {
  requireAdmin(viewer, MSG.publishAdminOnly);
  const r = tx(db, () => publishInner(db, viewer, saveDraftInner(db, viewer, id, fields), baseUrl));
  deliverAll(db, r.emails);
  return { ...r, emails: r.emails.length };
}

export function deleteDraft(db, viewer, id) {
  requireTeam(viewer, MSG.teamOnly);
  return tx(db, () => {
    const e = db.prepare('SELECT * FROM ChangelogEntry WHERE id = ?').get(String(id ?? ''));
    if (!e) throw new AppError(404, MSG.notFound);
    if (e.published_at) throw new AppError(409, MSG.publishedReadOnly);
    db.prepare('DELETE FROM ChangelogEntry WHERE id = ?').run(e.id);
    logEvent(db, actorOf(viewer), 'changelog_draft_deleted', { entry_id: e.id, title: e.title });
    return { id: e.id, deleted: true };
  });
}
