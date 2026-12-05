import { AppError, STATUS_LABELS } from './util.js';
import { nowIso } from './clock.js';
import { getSettings } from './db.js';
import { logEvent, actorOf } from './events.js';
import { adminPosts, ADMIN_SORT_KEYS } from './team.js';
import { resolvePost } from './posts.js';

// Phase 4, section 12: team members (admins and members) export
//   - posts as CSV: number, title, status, votes, revenue, created, last status change
//   - a post's voters as CSV: email, company, MRR, voted at, added by
// Voter emails and revenue are team-only data (R4, R9), so customers and visitors are refused.

export const MSG = {
  postsTeamOnly: 'Only the team can export ideas.',
  votersTeamOnly: 'Only the team can export voters.',
};

export const POSTS_HEADER = ['Number', 'Title', 'Status', 'Votes', 'Revenue (USD a month)', 'Created (UTC)', 'Last status change (UTC)'];
export const VOTERS_HEADER = ['Email', 'Company', 'MRR (USD a month)', 'Voted at (UTC)', 'Added by'];

function requireTeam(viewer, message) {
  if (viewer?.type !== 'team') throw new AppError(!viewer || viewer.type === 'visitor' ? 401 : 403, message);
}

// ---------- CSV writing (RFC 4180) ----------

// Text that a spreadsheet would run as a formula (=, +, -, @, tab, carriage return at the
// start) is prefixed with an apostrophe: titles and emails come from customers.
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Rows joined with CRLF and a trailing CRLF, as RFC 4180 describes.
export function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// Integer cents to a plain decimal dollar amount a spreadsheet can sum: 360000 -> "3600.00".
export function centsToDecimal(cents) {
  if (cents === null || cents === undefined) return '';
  const c = Math.round(Number(cents));
  const sign = c < 0 ? '-' : '';
  const a = Math.abs(c);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

export function slug(s, max = 40) {
  const out = String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
  return out || 'export';
}

const today = () => nowIso().slice(0, 10);

// ---------- Posts export ----------

// The same ideas as the Admin list (merged duplicates are left out because their votes
// moved to the target; hidden ideas are included, the team can see them), in the
// Admin sort order (votes by default).
export function exportPostsCsv(db, viewer, { sort = 'votes' } = {}) {
  requireTeam(viewer, MSG.postsTeamOnly);
  const order = ADMIN_SORT_KEYS.includes(sort) ? sort : 'votes';
  const list = adminPosts(db, viewer, { sort: order });
  const rows = list.map((p) => [
    p.number,
    p.title,
    STATUS_LABELS[p.status] || p.status,
    p.votes,
    centsToDecimal(p.revenue_cents),
    p.created_at,
    p.last_status_change || '',
  ]);
  const settings = getSettings(db);
  logEvent(db, actorOf(viewer), 'posts_exported', { rows: rows.length, sort: order });
  return {
    filename: `${slug(settings.company_name)}-ideas-${today()}.csv`,
    csv: toCsv(POSTS_HEADER, rows),
    rows: rows.length,
  };
}

// ---------- Voters export ----------

// One row per voter of the post (after merges, the final target's voters), oldest vote
// first. Company and MRR come from the voter's current account (blank without one);
// "Added by" is the team member who voted on their behalf (blank for their own vote).
export function exportVotersCsv(db, number, viewer) {
  requireTeam(viewer, MSG.votersTeamOnly);
  const { post, redirected } = resolvePost(db, number, viewer);
  const voters = db.prepare(
    `SELECT c.email, a.company, a.mrr_cents, v.created_at AS voted_at, tm.name AS added_by
     FROM Vote v JOIN Customer c ON c.id = v.customer_id
     LEFT JOIN Account a ON a.id = c.account_id
     LEFT JOIN TeamMember tm ON tm.id = v.added_by_team_id
     WHERE v.post_id = ? ORDER BY v.created_at, c.email`
  ).all(post.id);
  const rows = voters.map((v) => [
    v.email,
    v.company || '',
    v.mrr_cents === null || v.mrr_cents === undefined ? '' : centsToDecimal(v.mrr_cents),
    v.voted_at,
    v.added_by || '',
  ]);
  const settings = getSettings(db);
  logEvent(db, actorOf(viewer), 'voters_exported', { post_id: post.id, number: post.number, rows: rows.length });
  return {
    number: post.number,
    redirected,
    filename: `${slug(settings.company_name)}-idea-${post.number}-${slug(post.title)}-voters-${today()}.csv`,
    csv: toCsv(VOTERS_HEADER, rows),
    rows: rows.length,
  };
}
