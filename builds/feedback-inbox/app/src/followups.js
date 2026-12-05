// Phase 4: the follow-up list (R9), Send update and Mark contacted (R10, R11) and the Follow-ups screen (screen 5).
// Every check runs on the server inside one transaction (R13), and every successful action writes its event (R15).
import { newId, tx } from './db.js';
import { AppError, renderTemplate, formatShortDate, validateContactNote } from './rules.js';

// ---------- R9 list maintenance (plain database helpers, called inside the caller's transaction) ----------

// The StatusChange that moved the theme to Shipped, while the theme is still Shipped. Null otherwise.
export function currentShipmentId(db, themeId) {
  const row = db.prepare(`SELECT s.id FROM theme t JOIN status_change s ON s.theme_id = t.id AND s.to_status = 'shipped'
    WHERE t.id = ? AND t.status = 'shipped' ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1`).get(String(themeId ?? ''));
  return row ? row.id : null;
}

// Entering Shipped: one pending FollowUp per distinct non-archived account with evidence on the theme or a vote for it.
export function createShippedList(db, themeId, shippedChangeId) {
  const accounts = db.prepare(`SELECT c.id FROM customer c WHERE c.archived = 0 AND c.id IN (
      SELECT f.customer_id FROM feedback f WHERE f.state = 'linked' AND f.theme_id = ?1 AND f.customer_id IS NOT NULL
      UNION SELECT v.customer_id FROM vote v WHERE v.theme_id = ?1)
    ORDER BY c.name COLLATE NOCASE`).all(themeId);
  const ins = db.prepare(`INSERT INTO follow_up (id, theme_id, shipped_change_id, customer_id, status)
    VALUES (?, ?, ?, ?, 'pending') ON CONFLICT(shipped_change_id, customer_id) DO NOTHING`);
  let created = 0;
  for (const a of accounts) created += ins.run(newId('fu'), themeId, shippedChangeId, a.id).changes;
  return created;
}

// Leaving Shipped: every pending follow-up of the theme becomes cancelled. Done ones stay as history.
export function cancelPendingFollowUps(db, themeId) {
  return db.prepare("UPDATE follow_up SET status = 'cancelled' WHERE theme_id = ? AND status = 'pending'").run(themeId).changes;
}

// While the theme stays Shipped, an account that gains evidence or a vote joins the same list (if it is not on it yet).
// Returns true when a follow-up was added.
export function addToShippedList(db, themeId, customerId) {
  if (!customerId) return false;
  const changeId = currentShipmentId(db, themeId);
  if (!changeId) return false;
  const c = db.prepare('SELECT archived FROM customer WHERE id = ?').get(customerId);
  if (!c || c.archived) return false;
  return db.prepare(`INSERT INTO follow_up (id, theme_id, shipped_change_id, customer_id, status)
    VALUES (?, ?, ?, ?, 'pending') ON CONFLICT(shipped_change_id, customer_id) DO NOTHING`)
    .run(newId('fu'), themeId, changeId, customerId).changes > 0;
}

// ---------- services ----------

const FOLLOW_UP_SELECT = `SELECT fu.*, c.name AS customer_name, c.mrr_cents AS customer_mrr_cents, c.archived AS customer_archived,
    t.name AS theme_name, t.status AS theme_status, t.owner_id, o.name AS owner_name,
    s.created_at AS shipped_at, s.note AS shipped_note, d.name AS done_by_name,
    (SELECT COUNT(*) FROM feedback f WHERE f.state = 'linked' AND f.theme_id = fu.theme_id AND f.customer_id = fu.customer_id) AS evidence,
    EXISTS (SELECT 1 FROM vote v WHERE v.theme_id = fu.theme_id AND v.customer_id = fu.customer_id) AS voted
  FROM follow_up fu JOIN customer c ON c.id = fu.customer_id JOIN theme t ON t.id = fu.theme_id
  JOIN status_change s ON s.id = fu.shipped_change_id
  LEFT JOIN person o ON o.id = t.owner_id LEFT JOIN person d ON d.id = fu.done_by`;

export function createFollowUpServices(db, clock, core) {
  const { logEvent, queueNotification, requireSignedIn, getSettings } = core;
  const now = () => clock.nowIso();

  // R10: the contact addresses for an account on a theme are the distinct from_emails of its evidence on that theme.
  // The first name comes from the most recent piece of evidence from that address that has a sender name.
  function contactsFor(themeId, customerId) {
    const rows = db.prepare(`SELECT from_email, from_name FROM feedback
      WHERE state = 'linked' AND theme_id = ? AND customer_id = ? AND from_email IS NOT NULL
      ORDER BY received_at DESC, created_at DESC, id`).all(themeId, customerId);
    const byEmail = new Map();
    for (const r of rows) {
      const cur = byEmail.get(r.from_email);
      if (!cur) byEmail.set(r.from_email, { email: r.from_email, name: r.from_name || null });
      else if (!cur.name && r.from_name) cur.name = r.from_name;
    }
    return [...byEmail.values()].sort((a, b) => a.email.localeCompare(b.email));
  }

  const decorate = (r) => {
    if (!r) return null;
    const contacts = contactsFor(r.theme_id, r.customer_id);
    return { ...r, customer_archived: !!r.customer_archived, voted: !!r.voted, contacts, can_email: contacts.length > 0 };
  };

  function getFollowUp(id) {
    return decorate(db.prepare(`${FOLLOW_UP_SELECT} WHERE fu.id = ?`).get(String(id ?? '')));
  }
  function mustGetFollowUp(id) {
    const fu = getFollowUp(id);
    if (!fu) throw new AppError(404, 'That follow-up does not exist.');
    return fu;
  }

  // Section 9 screen 5: every pending follow-up across shipped themes, oldest shipment first.
  function listPendingFollowUps() {
    return db.prepare(`${FOLLOW_UP_SELECT} WHERE fu.status = 'pending' AND t.status = 'shipped'
      ORDER BY s.created_at, s.rowid, c.name COLLATE NOCASE`).all().map(decorate);
  }
  // Follow-ups already done on the current shipments (shown under the pending list, newest first).
  function listDoneOnCurrentShipments() {
    return db.prepare(`${FOLLOW_UP_SELECT} WHERE fu.status IN ('emailed', 'contacted') AND t.status = 'shipped'
      AND fu.shipped_change_id = (SELECT s2.id FROM status_change s2 WHERE s2.theme_id = t.id AND s2.to_status = 'shipped'
        ORDER BY s2.created_at DESC, s2.rowid DESC LIMIT 1)
      ORDER BY fu.done_at DESC, c.name COLLATE NOCASE`).all().map(decorate);
  }
  function countPendingFollowUps() {
    return db.prepare(`SELECT COUNT(*) AS n FROM follow_up fu JOIN theme t ON t.id = fu.theme_id
      WHERE fu.status = 'pending' AND t.status = 'shipped'`).get().n;
  }

  // The Theme screen: the current shipment's list (while Shipped) and the lists of earlier shipments, newest first.
  function followUpsForTheme(themeId) {
    const current = currentShipmentId(db, themeId);
    const rows = db.prepare(`${FOLLOW_UP_SELECT} WHERE fu.theme_id = ? ORDER BY s.created_at DESC, s.rowid DESC, c.name COLLATE NOCASE`)
      .all(String(themeId ?? '')).map(decorate);
    const groups = new Map();
    for (const r of rows) {
      if (!groups.has(r.shipped_change_id)) groups.set(r.shipped_change_id, { shipped_change_id: r.shipped_change_id, shipped_at: r.shipped_at, shipped_note: r.shipped_note, items: [] });
      groups.get(r.shipped_change_id).items.push(r);
    }
    let currentList = current ? groups.get(current) : null;
    if (current && !currentList) {
      const s = db.prepare('SELECT created_at, note FROM status_change WHERE id = ?').get(current);
      currentList = { shipped_change_id: current, shipped_at: s.created_at, shipped_note: s.note, items: [] };
    }
    return { current: currentList ?? null, earlier: [...groups.values()].filter((g) => g.shipped_change_id !== current) };
  }

  // Section 4: the theme owner (or an admin) works the theme's follow-up list.
  function canWork(actor, fuOrTheme) {
    return !!(actor && actor.active && (actor.is_admin || actor.id === fuOrTheme.owner_id));
  }
  function requireWorker(actor, fu) {
    if (canWork(actor, fu)) return;
    throw new AppError(403, `Only ${fu.owner_name ? `${fu.owner_name} (the owner)` : 'the owner'} or an admin can work the follow-up list for ${fu.theme_name}.`);
  }

  // R10: each follow-up is done once; repeating either action is refused.
  function refuseUnlessPending(fu) {
    if (fu.status === 'pending') return;
    const tz = getSettings().time_zone;
    const when = fu.done_at ? ` on ${formatShortDate(fu.done_at, tz)}` : '';
    const by = fu.done_by_name ? ` by ${fu.done_by_name}` : '';
    if (fu.status === 'emailed') throw new AppError(409, `${fu.customer_name} was already emailed${when}${by}.`);
    if (fu.status === 'contacted') throw new AppError(409, `${fu.customer_name} was already marked contacted${when}${by}.`);
    throw new AppError(409, `This follow-up for ${fu.customer_name} was cancelled when ${fu.theme_name} left Shipped.`);
  }

  // R10 Send update: one email per contact address, from follow_up_template; the follow-up becomes emailed.
  // R11: the email is only the rendered template. It never includes other customers, quotes, MRR, votes, notes or history.
  function sendUpdate(actor, id) {
    requireSignedIn(actor);
    return tx(db, () => {
      const fu = mustGetFollowUp(id);
      requireWorker(actor, fu);
      refuseUnlessPending(fu);
      if (!fu.contacts.length) {
        throw new AppError(409, `${fu.customer_name} has no contact address on ${fu.theme_name}${fu.voted && !fu.evidence ? ' (it only voted)' : ''}. Mark it contacted instead, with a note of how.`);
      }
      const settings = getSettings();
      const notificationIds = [];
      for (const c of fu.contacts) {
        const first = String(c.name ?? '').trim().split(/\s+/)[0] || 'there';
        const body = renderTemplate(settings.follow_up_template, {
          contact_first_name: first, theme_name: fu.theme_name, company_name: settings.company_name,
        });
        try {
          notificationIds.push(queueNotification({
            kind: 'follow_up', to_email: c.email, person_id: null, theme_id: fu.theme_id,
            subject: `${fu.theme_name} is here`, body,
          }));
        } catch (err) {
          // A notification failure never blocks the action that caused it.
          console.error('Could not queue a follow-up email:', err);
        }
      }
      const at = now();
      db.prepare("UPDATE follow_up SET status = 'emailed', done_by = ?, done_at = ? WHERE id = ? AND status = 'pending'").run(actor.id, at, fu.id);
      logEvent(actor.id, 'follow_up_emailed', {
        theme_id: fu.theme_id, data: { follow_up_id: fu.id, customer_id: fu.customer_id, emails: fu.contacts.length },
      });
      return { followUp: getFollowUp(fu.id), sent_to: fu.contacts.map((c) => c.email), notification_ids: notificationIds };
    });
  }

  // R10 Mark contacted: done another way, with a note of how.
  function markContacted(actor, id, { note } = {}) {
    requireSignedIn(actor);
    return tx(db, () => {
      const fu = mustGetFollowUp(id);
      requireWorker(actor, fu);
      refuseUnlessPending(fu);
      const clean = validateContactNote(note);
      db.prepare("UPDATE follow_up SET status = 'contacted', done_by = ?, done_at = ?, note = ? WHERE id = ? AND status = 'pending'")
        .run(actor.id, now(), clean, fu.id);
      logEvent(actor.id, 'follow_up_contacted', {
        theme_id: fu.theme_id, data: { follow_up_id: fu.id, customer_id: fu.customer_id, note: clean },
      });
      return { followUp: getFollowUp(fu.id) };
    });
  }

  return {
    getFollowUp, listPendingFollowUps, listDoneOnCurrentShipments, countPendingFollowUps, followUpsForTheme,
    contactsFor, canWorkFollowUps: canWork, sendUpdate, markContacted,
  };
}
