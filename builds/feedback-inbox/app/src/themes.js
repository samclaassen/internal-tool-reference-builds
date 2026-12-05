// Phase 3: theme metrics and ranking (section 6), votes (R6), promotion (R7), status changes (R8),
// owner changes, and their notifications (section 10). Every check runs on the server inside one transaction (R13),
// and every successful action writes its event (R15).
// Metrics are computed from the current rows on every read; no running totals are stored anywhere.
import { newId, tx } from './db.js';
import { addToShippedList, createShippedList, cancelPendingFollowUps } from './followups.js';
import {
  AppError, STATUSES, STATUS_LABELS, PROMOTION_NOTE, NEEDS_EVIDENCE_TO_PROMOTE, THEME_SORTS,
  validateStatusNote, rankThemes,
} from './rules.js';

// Evidence, Accounts, MRR and Votes for every theme, from current rows.
// MRR sums the current mrr_cents of the distinct accounts behind the evidence, so each account counts once.
const METRICS_SELECT = `SELECT t.*, o.name AS owner_name, o.active AS owner_active, cb.name AS created_by_name,
  (SELECT COUNT(*) FROM feedback f WHERE f.state = 'linked' AND f.theme_id = t.id) AS evidence,
  (SELECT COUNT(DISTINCT f.customer_id) FROM feedback f WHERE f.state = 'linked' AND f.theme_id = t.id) AS accounts,
  (SELECT COALESCE(SUM(c.mrr_cents), 0) FROM customer c
     WHERE c.id IN (SELECT f.customer_id FROM feedback f WHERE f.state = 'linked' AND f.theme_id = t.id)) AS mrr_cents,
  (SELECT COUNT(*) FROM vote v WHERE v.theme_id = t.id) AS votes
  FROM theme t LEFT JOIN person o ON o.id = t.owner_id LEFT JOIN person cb ON cb.id = t.created_by`;

const toTheme = (r) => (r ? { ...r, owner_active: r.owner_active == null ? null : !!r.owner_active, promoted: !!r.promoted_at } : null);

export function createThemeServices(db, clock, core) {
  const { logEvent, queueNotification, requireSignedIn, getPerson, getCustomer, getSettings } = core;
  const now = () => clock.nowIso();
  const appUrl = core.appUrl ?? null;

  // ---------- reads ----------
  function themeWithMetrics(id) {
    return toTheme(db.prepare(`${METRICS_SELECT} WHERE t.id = ?`).get(String(id ?? '')));
  }
  function mustGetTheme(id) {
    const t = themeWithMetrics(id);
    if (!t) throw new AppError(404, 'That theme does not exist.');
    return t;
  }

  // Section 9 screen 2: every theme with its metrics, sorted by the chosen metric (section 6).
  function listThemesRanked({ sort = 'evidence' } = {}) {
    const s = THEME_SORTS.includes(sort) ? sort : 'evidence';
    return { sort: s, themes: rankThemes(db.prepare(METRICS_SELECT).all().map(toTheme), s) };
  }

  // Section 9 screen 4: promoted themes grouped into the five status lanes, each lane ranked by evidence.
  function roadmap() {
    const promoted = rankThemes(db.prepare(`${METRICS_SELECT} WHERE t.promoted_at IS NOT NULL`).all().map(toTheme), 'evidence');
    return STATUSES.map((status) => ({ status, label: STATUS_LABELS[status], themes: promoted.filter((t) => t.status === status) }));
  }

  function evidenceFor(themeId) {
    return db.prepare(`SELECT f.*, c.name AS customer_name, c.mrr_cents AS customer_mrr_cents, c.archived AS customer_archived,
        p.name AS captured_by_name
      FROM feedback f JOIN customer c ON c.id = f.customer_id LEFT JOIN person p ON p.id = f.captured_by
      WHERE f.state = 'linked' AND f.theme_id = ? ORDER BY f.received_at DESC, f.created_at DESC, f.id`).all(themeId)
      .map((r) => ({ ...r, customer_archived: !!r.customer_archived }));
  }
  function accountsFor(themeId) {
    return db.prepare(`SELECT c.id, c.name, c.mrr_cents, c.archived, COUNT(f.id) AS quotes
      FROM feedback f JOIN customer c ON c.id = f.customer_id
      WHERE f.state = 'linked' AND f.theme_id = ? GROUP BY c.id ORDER BY c.mrr_cents DESC, c.name COLLATE NOCASE`).all(themeId)
      .map((r) => ({ ...r, archived: !!r.archived }));
  }
  function votesFor(themeId) {
    return db.prepare(`SELECT v.*, c.name AS customer_name, c.archived AS customer_archived, p.name AS recorded_by_name
      FROM vote v JOIN customer c ON c.id = v.customer_id LEFT JOIN person p ON p.id = v.recorded_by
      WHERE v.theme_id = ? ORDER BY c.name COLLATE NOCASE`).all(themeId)
      .map((r) => ({ ...r, customer_archived: !!r.customer_archived }));
  }
  function historyFor(themeId) {
    return db.prepare(`SELECT s.*, p.name AS actor_name FROM status_change s LEFT JOIN person p ON p.id = s.actor_id
      WHERE s.theme_id = ? ORDER BY s.created_at, s.rowid`).all(themeId);
  }

  // Section 9 screen 3: everything the Theme screen shows.
  function getThemeDetail(id) {
    const theme = mustGetTheme(id);
    return {
      theme,
      evidence: evidenceFor(theme.id),
      accounts: accountsFor(theme.id),
      votes: votesFor(theme.id),
      history: historyFor(theme.id),
    };
  }

  // Theme owner or admin (section 4).
  function canManage(actor, theme) {
    return !!(actor && actor.active && theme && theme.promoted && (actor.is_admin || actor.id === theme.owner_id));
  }

  // ---------- notifications (section 10) ----------
  const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] || 'there';
  const themeLink = (theme) => (appUrl ? `\n\nOpen the theme: ${appUrl.replace(/\/$/, '')}/themes/${theme.id}` : '');

  // A notification failure never blocks the action that caused it.
  function notify(message) {
    try {
      queueNotification(message);
    } catch (err) {
      console.error('Could not queue a notification:', err);
    }
  }

  function notifyNewOwner(actor, theme, owner, statusLabel) {
    if (owner.id === actor.id) return; // unless they made the change themselves
    const company = getSettings().company_name;
    notify({
      kind: 'theme_owner', to_email: owner.email, person_id: owner.id, theme_id: theme.id,
      subject: `You own ${theme.name} on the roadmap`,
      body: `Hi ${firstName(owner.name)},\n\n${actor.name} made you the owner of ${theme.name} on the ${company} roadmap. `
        + `Its status is ${statusLabel}.\n\nAs the owner you can change its status (with a note) and its owner.${themeLink(theme)}\n`,
    });
  }

  function notifyStatusChange(actor, theme, owner, from, to, note) {
    if (!owner || owner.id === actor.id) return; // only a change by someone other than the owner
    notify({
      kind: 'theme_status', to_email: owner.email, person_id: owner.id, theme_id: theme.id,
      subject: `${theme.name} is now ${STATUS_LABELS[to]}`,
      body: `Hi ${firstName(owner.name)},\n\n${actor.name} moved ${theme.name}, which you own, from ${STATUS_LABELS[from]} to ${STATUS_LABELS[to]}.`
        + `\n\nNote: ${note}${themeLink(theme)}\n`,
    });
  }

  // ---------- votes (R6) ----------
  function recordVote(actor, themeId, customerId) {
    requireSignedIn(actor);
    const cid = String(customerId ?? '').trim();
    if (!cid) throw new AppError(422, 'Choose the account that is voting.');
    return tx(db, () => {
      const theme = mustGetTheme(themeId);
      const customer = getCustomer(cid);
      if (!customer) throw new AppError(422, 'That customer does not exist.');
      if (customer.archived) throw new AppError(422, `${customer.name} is archived and can't vote.`);
      const existing = db.prepare('SELECT 1 FROM vote WHERE theme_id = ? AND customer_id = ?').get(theme.id, customer.id);
      if (existing) throw new AppError(409, `${customer.name} has already voted for ${theme.name}.`);
      db.prepare('INSERT INTO vote (theme_id, customer_id, recorded_by, created_at) VALUES (?, ?, ?, ?)')
        .run(theme.id, customer.id, actor.id, now());
      logEvent(actor.id, 'vote_added', { theme_id: theme.id, data: { customer_id: customer.id } });
      // R9: while the theme is Shipped, a newly voting account joins the current follow-up list.
      const addedToFollowUps = addToShippedList(db, theme.id, customer.id);
      return { theme: themeWithMetrics(theme.id), customer, added_to_follow_ups: addedToFollowUps };
    });
  }

  // Removing a vote is a separate action (R6). Any member can remove one.
  function removeVote(actor, themeId, customerId) {
    requireSignedIn(actor);
    return tx(db, () => {
      const theme = mustGetTheme(themeId);
      const customer = getCustomer(String(customerId ?? ''));
      if (!customer) throw new AppError(422, 'That customer does not exist.');
      const res = db.prepare('DELETE FROM vote WHERE theme_id = ? AND customer_id = ?').run(theme.id, customer.id);
      if (res.changes === 0) throw new AppError(409, `${customer.name} has not voted for ${theme.name}.`);
      logEvent(actor.id, 'vote_removed', { theme_id: theme.id, data: { customer_id: customer.id } });
      return { theme: themeWithMetrics(theme.id), customer };
    });
  }

  // ---------- promotion (R7) ----------
  function activeOwner(ownerId) {
    const id = String(ownerId ?? '').trim();
    if (!id) throw new AppError(422, 'Choose an owner for this theme.');
    const owner = getPerson(id);
    if (!owner) throw new AppError(422, 'That person does not exist.');
    if (!owner.active) throw new AppError(422, `${owner.name} is not active. Choose an active owner.`);
    return owner;
  }

  function promoteTheme(actor, themeId, { owner_id } = {}) {
    requireSignedIn(actor);
    return tx(db, () => {
      const theme = mustGetTheme(themeId);
      if (theme.promoted) throw new AppError(409, `${theme.name} is already on the roadmap (${STATUS_LABELS[theme.status]}).`);
      if (theme.evidence < 1) throw new AppError(422, NEEDS_EVIDENCE_TO_PROMOTE);
      const owner = activeOwner(owner_id);
      const at = now();
      db.prepare("UPDATE theme SET promoted_at = ?, owner_id = ?, status = 'under_review' WHERE id = ?").run(at, owner.id, theme.id);
      const changeId = newId('sc');
      db.prepare(`INSERT INTO status_change (id, theme_id, from_status, to_status, note, actor_id, created_at)
        VALUES (?, ?, NULL, 'under_review', ?, ?, ?)`).run(changeId, theme.id, PROMOTION_NOTE, actor.id, at);
      logEvent(actor.id, 'promoted', { theme_id: theme.id, data: { owner_id: owner.id, status_change_id: changeId } });
      notifyNewOwner(actor, theme, owner, STATUS_LABELS.under_review);
      return { theme: themeWithMetrics(theme.id), owner, status_change_id: changeId };
    });
  }

  // ---------- status changes (R8) ----------
  function requireManager(actor, theme, what) {
    if (canManage(actor, theme)) return;
    const owner = theme.owner_name ? `${theme.owner_name} (the owner)` : 'the owner';
    throw new AppError(403, `Only ${owner} or an admin can ${what} ${theme.name}.`);
  }

  function changeStatus(actor, themeId, { status, note, expected_status } = {}) {
    requireSignedIn(actor);
    return tx(db, () => {
      const theme = mustGetTheme(themeId);
      if (!theme.promoted) throw new AppError(409, `${theme.name} is not on the roadmap yet. Promote it first.`);
      requireManager(actor, theme, 'change the status of');
      const to = String(status ?? '').trim();
      if (!STATUSES.includes(to)) throw new AppError(422, 'Choose a status: Under review, Planned, In progress, Shipped or Not planned.');
      // Stale form: someone else changed the status since this person loaded the page.
      if (expected_status !== undefined && expected_status !== null && String(expected_status) !== '' && String(expected_status) !== theme.status) {
        const last = historyFor(theme.id).at(-1);
        throw new AppError(409, `${theme.name} was moved to ${STATUS_LABELS[theme.status]}${last?.actor_name ? ` by ${last.actor_name}` : ''} while you were looking at it. Check the history and try again.`);
      }
      if (to === theme.status) throw new AppError(409, `${theme.name} is already ${STATUS_LABELS[to]}.`);
      const clean = validateStatusNote(note);
      const at = now();
      const changeId = newId('sc');
      db.prepare(`INSERT INTO status_change (id, theme_id, from_status, to_status, note, actor_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(changeId, theme.id, theme.status, to, clean, actor.id, at);
      db.prepare('UPDATE theme SET status = ? WHERE id = ?').run(to, theme.id);
      // R9: leaving Shipped cancels that shipment's pending follow-ups; entering Shipped starts a new list.
      const followUps = {};
      if (theme.status === 'shipped') followUps.follow_ups_cancelled = cancelPendingFollowUps(db, theme.id);
      if (to === 'shipped') followUps.follow_ups_created = createShippedList(db, theme.id, changeId);
      logEvent(actor.id, 'status_changed', { theme_id: theme.id, data: { from: theme.status, to, note: clean, status_change_id: changeId, ...followUps } });
      notifyStatusChange(actor, theme, getPerson(theme.owner_id), theme.status, to, clean);
      return { theme: themeWithMetrics(theme.id), from: theme.status, to, status_change_id: changeId, ...followUps };
    });
  }

  // ---------- owner changes ----------
  function changeOwner(actor, themeId, { owner_id } = {}) {
    requireSignedIn(actor);
    return tx(db, () => {
      const theme = mustGetTheme(themeId);
      if (!theme.promoted) throw new AppError(409, `${theme.name} is not on the roadmap yet. Choose an owner when you promote it.`);
      requireManager(actor, theme, 'change the owner of');
      const owner = activeOwner(owner_id);
      if (owner.id === theme.owner_id) throw new AppError(409, `${owner.name} already owns ${theme.name}.`);
      db.prepare('UPDATE theme SET owner_id = ? WHERE id = ?').run(owner.id, theme.id);
      logEvent(actor.id, 'owner_changed', { theme_id: theme.id, data: { from_owner_id: theme.owner_id, owner_id: owner.id } });
      notifyNewOwner(actor, theme, owner, STATUS_LABELS[theme.status]);
      return { theme: themeWithMetrics(theme.id), owner, from_owner_id: theme.owner_id };
    });
  }

  return {
    themeWithMetrics, listThemesRanked, roadmap, getThemeDetail, canManage,
    recordVote, removeVote, promoteTheme, changeStatus, changeOwner,
  };
}
