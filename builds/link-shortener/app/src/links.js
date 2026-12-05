'use strict';
// Link service: R1 to R3 and R8 enforced on the server, plus the Links list.
const { tx, newId, isUniqueViolation } = require('./db');
const R = require('./rules');
const { getSettings, writeEvent, shortLink } = require('./store');
const { parseLocalDateTime } = require('./time');
const { lastNDays } = require('./reports');

class Forbidden extends Error {
  constructor(message) { super(message); this.status = 403; }
}
class NotFound extends Error {
  constructor(message) { super(message); this.status = 404; }
}

// R8: members edit only their own links; admins can edit any link.
function canEditLink(user, link) {
  return !!user && !!link && (user.role === 'admin' || link.owner_id === user.id);
}

function getLink(db, id) {
  return db.prepare('SELECT * FROM links WHERE id = ?').get(id) || null;
}

// R1: has the link had a counted click or scan? Then its slug is permanent.
function hasCountedTraffic(db, linkId) {
  return !!db.prepare("SELECT 1 FROM clicks WHERE link_id = ? AND counted = 1 AND kind IN ('click', 'scan') LIMIT 1").get(linkId);
}

function slugTaken(db, slug, exceptId) {
  return !!db.prepare('SELECT 1 FROM links WHERE slug = ? AND id IS NOT ?').get(slug, exceptId ?? null);
}

function takenMessage(db, settings, slug, exceptId) {
  const alt = R.nextFreeSlug(slug, (s) => R.RESERVED_SLUGS.includes(s) || slugTaken(db, s, exceptId));
  return `${shortLink(settings, slug)} is taken.${alt ? ` Try ${alt}.` : ''}`;
}

function activeValues(db, kind) {
  return db.prepare('SELECT value FROM utm_values WHERE kind = ? AND active = 1 ORDER BY value').all(kind).map((r) => r.value);
}

const str = (v) => (v == null ? '' : String(v));

// Validate and normalize link input. `existing` is the stored link when editing.
// Returns { errors, warnings, values, destination, suggestedSlug, slugLocked }.
function evaluateLink(app, actor, input, existing = null) {
  const { db, clock } = app;
  const settings = getSettings(db);
  const now = clock.now();
  const errors = {};
  const warnings = [];
  const v = {};

  // Title
  v.title = str(input.title).trim();
  if (!v.title) errors.title = 'Enter a title.';
  else if (v.title.length > 200) errors.title = 'Titles can be at most 200 characters.';

  // Slug (R1)
  const titleSlug = R.slugFromTitle(v.title);
  let suggestedSlug = '';
  if (titleSlug) {
    suggestedSlug = (R.RESERVED_SLUGS.includes(titleSlug) || slugTaken(db, titleSlug, existing?.id))
      ? R.nextFreeSlug(titleSlug, (s) => R.RESERVED_SLUGS.includes(s) || slugTaken(db, s, existing?.id)) || ''
      : titleSlug;
  }
  const slugLocked = !!existing && hasCountedTraffic(db, existing.id);
  v.slug = R.normalizeSlug(input.slug);
  if (!v.slug && !existing && suggestedSlug) v.slug = suggestedSlug; // suggested from the title
  if (!v.slug) {
    errors.slug = existing ? 'Enter a slug.' : 'Enter a slug, or a title to suggest one.';
  } else if (existing && v.slug !== existing.slug && slugLocked) {
    errors.slug = R.MSG.slugPermanent;
  } else if (!existing || v.slug !== existing.slug) {
    const fmt = R.slugFormatError(v.slug);
    if (fmt) errors.slug = fmt;
    else if (slugTaken(db, v.slug, existing?.id)) errors.slug = takenMessage(db, settings, v.slug, existing?.id);
  }

  // Preset fills source, medium and content when those are left blank.
  let preset = null;
  if (str(input.preset_id)) {
    preset = db.prepare('SELECT * FROM presets WHERE id = ?').get(str(input.preset_id));
    if (!preset) errors.preset_id = 'Choose a preset from the list.';
  }
  const pick = (field, presetField) => {
    const typed = str(input[field]).trim();
    return typed || (preset && preset[presetField]) || '';
  };

  // Source and medium (R3): only active values, except an unchanged value on an existing link.
  for (const [field, kind, presetField] of [['utm_source', 'source', 'source'], ['utm_medium', 'medium', 'medium']]) {
    v[field] = R.normalizeUtmValue(pick(field, presetField));
    if (!v[field]) { errors[field] = `Choose a ${kind}.`; continue; }
    const allowed = activeValues(db, kind);
    const keptExisting = existing && existing[field] === v[field];
    if (!allowed.includes(v[field]) && !keptExisting) {
      errors[field] = `${v[field]} isn't an allowed ${kind}. Allowed: ${allowed.join(', ')}.`;
    }
  }

  // Campaign: must be an existing campaign; archived ones only if unchanged.
  v.campaign_id = str(input.campaign_id).trim();
  let campaign = null;
  if (!v.campaign_id) errors.campaign_id = 'Choose a campaign.';
  else {
    campaign = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(v.campaign_id);
    if (!campaign) errors.campaign_id = 'Choose an existing campaign.';
    else if (campaign.archived && !(existing && existing.campaign_id === campaign.id)) {
      errors.campaign_id = `${campaign.value} is archived. Choose another campaign.`;
    }
  }

  // Term and content (R3): lowercased, spaces to hyphens; optional.
  v.utm_term = R.normalizeUtmValue(input.utm_term) || null;
  v.utm_content = R.normalizeUtmValue(pick('utm_content', 'content')) || null;
  if (v.utm_term && v.utm_term.length > 200) errors.utm_term = 'Term can be at most 200 characters.';
  if (v.utm_content && v.utm_content.length > 200) errors.utm_content = 'Content can be at most 200 characters.';

  // Base URL and destination (R2, section 6).
  let destination = null;
  const base = R.normalizeBaseUrl(input.base_url);
  if (base.error) errors.base_url = base.error;
  else {
    const stripped = R.stripUtm(base.url);
    v.base_url = stripped.url;
    if (stripped.hadUtm) warnings.push(R.MSG.utmReplaced);
    const host = new URL(base.url).hostname;
    if (!R.hostAllowed(host, settings.allowed_destination_domains)) {
      errors.base_url = `Links must point to an allowed domain: ${settings.allowed_destination_domains.join(', ')}.`;
    } else if (v.utm_source && v.utm_medium && campaign) {
      destination = R.buildDestination(v.base_url, {
        source: v.utm_source, medium: v.utm_medium, campaign: campaign.value, term: v.utm_term, content: v.utm_content,
      }).destination;
      if (destination.length > R.MAX_DESTINATION) errors.base_url = R.MSG.tooLong;
    } else if (v.base_url.length > R.MAX_DESTINATION) {
      errors.base_url = R.MSG.tooLong;
    }
  }
  v.destination_url = destination;

  // Expiry: optional; a new or changed expiry must be in the future.
  const rawExpiry = str(input.expires_at).trim();
  v.expires_at = null;
  if (rawExpiry) {
    // Team-time "YYYY-MM-DDTHH:MM" from the form, or a full UTC ISO timestamp.
    const d = /Z$/.test(rawExpiry) && !Number.isNaN(Date.parse(rawExpiry))
      ? new Date(rawExpiry)
      : parseLocalDateTime(rawExpiry, settings.time_zone);
    if (!d) errors.expires_at = 'Enter the expiry as a date and time.';
    else {
      v.expires_at = d.toISOString();
      const unchanged = existing && existing.expires_at === v.expires_at;
      if (!unchanged && d <= now) errors.expires_at = 'Choose an expiry in the future.';
    }
  }

  v.notes = str(input.notes).trim();
  if (v.notes.length > 5000) errors.notes = 'Notes can be at most 5,000 characters.';

  // Owner: admins may assign any active user; members cannot change it.
  const currentOwner = existing ? existing.owner_id : actor.id;
  const requestedOwner = str(input.owner_id).trim();
  v.owner_id = currentOwner;
  if (requestedOwner && requestedOwner !== currentOwner) {
    if (actor.role !== 'admin') errors.owner_id = 'Only admins can change who owns a link.';
    else {
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(requestedOwner);
      if (!u || !u.active) errors.owner_id = 'Choose an active user as the owner.';
      else v.owner_id = u.id;
    }
  }

  return { errors, warnings, values: v, destination, suggestedSlug, slugLocked, campaign, settings };
}

function createLink(app, actor, input) {
  const { db, clock } = app;
  const ev = evaluateLink(app, actor, input, null);
  if (Object.keys(ev.errors).length) return { ok: false, ...ev };
  const v = ev.values;
  const id = newId('lnk');
  const at = clock.nowIso();
  try {
    tx(db, () => {
      db.prepare(`INSERT INTO links (id, slug, title, base_url, utm_source, utm_medium, campaign_id, utm_term, utm_content,
        destination_url, owner_id, created_at, expires_at, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`)
        .run(id, v.slug, v.title, v.base_url, v.utm_source, v.utm_medium, v.campaign_id, v.utm_term, v.utm_content,
          v.destination_url, v.owner_id, at, v.expires_at, v.notes);
      writeEvent(db, at, actor.id, 'link_created', { link_id: id, slug: v.slug, destination_url: v.destination_url });
    });
  } catch (err) {
    // Edge case: two people choose the same slug at the same moment.
    if (isUniqueViolation(err)) {
      return { ok: false, ...ev, errors: { slug: takenMessage(db, ev.settings, v.slug, null) } };
    }
    throw err;
  }
  return { ok: true, link: getLink(db, id), warnings: ev.warnings };
}

const CHANGE_FIELDS = ['slug', 'title', 'base_url', 'utm_source', 'utm_medium', 'campaign_id', 'utm_term', 'utm_content',
  'destination_url', 'expires_at', 'notes', 'owner_id', 'status'];

// R5 on edit: an expired link whose expiry is cleared or moved into the future
// becomes active again; an archived link stays archived.
function statusAfterEdit(link, expiresAt, nowIso) {
  if (link.status === 'archived') return 'archived';
  return expiresAt && expiresAt <= nowIso ? 'expired' : 'active';
}

function updateLink(app, actor, linkId, input) {
  const { db, clock } = app;
  const link = getLink(db, linkId);
  if (!link) throw new NotFound("This link doesn't exist.");
  if (!canEditLink(actor, link)) throw new Forbidden('You can only edit your own links.');
  const ev = evaluateLink(app, actor, input, link);
  if (Object.keys(ev.errors).length) return { ok: false, ...ev, link };
  const v = { ...ev.values };
  // R4: a move to another domain on a link whose QR code was scanned in the
  // last 30 days needs confirmation. The confirmation names the destination it
  // was given for, so a different new destination asks again.
  const qr = qrConfirmation(app, link, v.destination_url);
  if (qr && str(input.confirm_destination) !== v.destination_url) {
    return { ok: false, ...ev, link, needsConfirmation: qr };
  }
  v.status = statusAfterEdit(link, v.expires_at, clock.nowIso());
  const changed = CHANGE_FIELDS.filter((f) => (link[f] ?? null) !== (v[f] ?? null));
  if (changed.length === 0) return { ok: true, link, changed, warnings: ev.warnings };
  const at = clock.nowIso();
  try {
    tx(db, () => {
      const sets = changed.map((f) => `${f} = ?`).join(', ');
      db.prepare(`UPDATE links SET ${sets} WHERE id = ?`).run(...changed.map((f) => v[f] ?? null), link.id);
      const ins = db.prepare('INSERT INTO link_changes (id, link_id, at, user_id, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const f of changed) ins.run(newId('chg'), link.id, at, actor.id, f, link[f] ?? null, v[f] ?? null);
      writeEvent(db, at, actor.id, 'link_updated', { link_id: link.id, fields: changed });
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return { ok: false, ...ev, link, errors: { slug: takenMessage(db, ev.settings, v.slug, link.id) } };
    }
    throw err;
  }
  return { ok: true, link: getLink(db, link.id), changed, warnings: ev.warnings };
}

// ---- R4: confirmation before moving a scanned QR code to another domain ----------

// "northwind.example" and "www.northwind.example" are the same domain here.
function domainOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

// Counted scans in the last 30 days (team-time days, as on the Link page).
function recentScans(app, linkId) {
  const w = lastNDays(app.clock.now(), getSettings(app.db).time_zone, 30);
  return app.db.prepare("SELECT count(*) AS n FROM clicks WHERE link_id = ? AND kind = 'scan' AND counted = 1 AND at >= ? AND at <= ?")
    .get(linkId, w.since, w.now).n;
}

function qrMessage(scans) {
  return `This link is in a QR code that was scanned ${scans.toLocaleString('en-US')} ${scans === 1 ? 'time' : 'times'} in the last 30 days.`;
}

// Returns { scans, message, from_domain, to_domain } when the change needs
// confirmation, otherwise null.
function qrConfirmation(app, link, newDestination) {
  if (!newDestination || newDestination === link.destination_url) return null;
  const from = domainOf(link.destination_url);
  const to = domainOf(newDestination);
  if (!to || from === to) return null;
  const scans = recentScans(app, link.id);
  if (!scans) return null;
  return { scans, message: qrMessage(scans), from_domain: from, to_domain: to };
}

// ---- R8: archiving and deleting -----------------------------------------------------

class Conflict extends Error {
  constructor(message) { super(message); this.status = 409; }
}

// Why a link can't be deleted, or null when it can. R8: a link with counted
// clicks or scans is archived, never deleted. R9: clicks (of any kind) and
// change history are never deleted, so a link that has them stays too.
function deleteBlocker(db, link) {
  if (hasCountedTraffic(db, link.id)) return 'This link has counted clicks or scans, so it can be archived but never deleted.';
  if (db.prepare('SELECT 1 FROM clicks WHERE link_id = ? LIMIT 1').get(link.id)) {
    return 'This link has recorded visits (previews, bots or expired requests), which are kept for good, so it can be archived but not deleted.';
  }
  if (db.prepare('SELECT 1 FROM link_changes WHERE link_id = ? LIMIT 1').get(link.id)) {
    return 'This link has a change history, which is kept for good, so it can be archived but not deleted.';
  }
  return null;
}

function setStatus(app, actor, link, status, eventType) {
  const { db, clock } = app;
  const at = clock.nowIso();
  tx(db, () => {
    db.prepare('UPDATE links SET status = ? WHERE id = ?').run(status, link.id);
    db.prepare('INSERT INTO link_changes (id, link_id, at, user_id, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(newId('chg'), link.id, at, actor.id, 'status', link.status, status);
    writeEvent(db, at, actor.id, eventType, { link_id: link.id, slug: link.slug, old_status: link.status, new_status: status });
  });
}

function loadEditable(db, actor, linkId, verb) {
  const link = getLink(db, linkId);
  if (!link) throw new NotFound("This link doesn't exist.");
  if (!canEditLink(actor, link)) throw new Forbidden(`You can only ${verb} your own links.`);
  return link;
}

// R8: members archive only their own links; admins any. The slug stays taken
// and the short link returns the not-found page.
function archiveLink(app, actor, linkId) {
  const link = loadEditable(app.db, actor, linkId, 'archive');
  if (link.status === 'archived') return { ok: true, link, changed: false };
  setStatus(app, actor, link, 'archived', 'link_archived');
  return { ok: true, link: getLink(app.db, link.id), changed: true };
}

// Restore an archived link: active again, or expired if its expiry has passed.
function restoreLink(app, actor, linkId) {
  const link = loadEditable(app.db, actor, linkId, 'restore');
  if (link.status !== 'archived') return { ok: true, link, changed: false };
  const now = app.clock.nowIso();
  setStatus(app, actor, link, link.expires_at && link.expires_at <= now ? 'expired' : 'active', 'link_restored');
  return { ok: true, link: getLink(app.db, link.id), changed: true };
}

// Delete a link that has never been used (see deleteBlocker). The event keeps
// a copy of what was deleted.
function deleteLink(app, actor, linkId) {
  const { db, clock } = app;
  const link = loadEditable(db, actor, linkId, 'delete');
  const at = clock.nowIso();
  tx(db, () => {
    const blocker = deleteBlocker(db, link); // checked inside the transaction
    if (blocker) throw new Conflict(blocker);
    db.prepare('DELETE FROM links WHERE id = ?').run(link.id);
    writeEvent(db, at, actor.id, 'link_deleted', { link_id: link.id, link: { ...link } });
  });
  return { ok: true, link };
}

// Screen 1: the Links list with search and filters, plus counted clicks and
// scans in the last 30 days (today and the 29 days before it, in team time, as
// on the Link page and Campaigns).
function listLinks(app, filters = {}) {
  const { db, clock } = app;
  const w = lastNDays(clock.now(), getSettings(db).time_zone, 30);
  const since = w.since;
  const nowIso = w.now;
  const where = [];
  const params = [];
  const q = str(filters.q).trim().toLowerCase();
  if (q) {
    where.push("(lower(l.slug) LIKE ? ESCAPE '\\' OR lower(l.title) LIKE ? ESCAPE '\\' OR lower(l.destination_url) LIKE ? ESCAPE '\\')");
    const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    params.push(like, like, like);
  }
  if (filters.campaign) { where.push('l.campaign_id = ?'); params.push(str(filters.campaign)); }
  if (filters.owner) { where.push('l.owner_id = ?'); params.push(str(filters.owner)); }
  if (filters.source) { where.push('l.utm_source = ?'); params.push(str(filters.source)); }
  if (filters.medium) { where.push('l.utm_medium = ?'); params.push(str(filters.medium)); }
  if (filters.status) { where.push('l.status = ?'); params.push(str(filters.status)); }
  if (filters.id) { where.push('l.id = ?'); params.push(str(filters.id)); }
  const sql = `
    SELECT l.*, c.value AS campaign_value, c.name AS campaign_name, u.name AS owner_name, u.active AS owner_active,
      (SELECT count(*) FROM clicks k WHERE k.link_id = l.id AND k.counted = 1 AND k.kind = 'click' AND k.at >= ? AND k.at <= ?) AS clicks_30d,
      (SELECT count(*) FROM clicks k WHERE k.link_id = l.id AND k.counted = 1 AND k.kind = 'scan' AND k.at >= ? AND k.at <= ?) AS scans_30d
    FROM links l
    JOIN campaigns c ON c.id = l.campaign_id
    JOIN users u ON u.id = l.owner_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY l.created_at DESC, l.slug`;
  return db.prepare(sql).all(since, nowIso, since, nowIso, ...params).map((r) => ({ ...r }));
}

// One link with its campaign, owner and 30-day counts (for the Link page).
function getLinkDetail(app, id) {
  return listLinks(app, { id })[0] || null;
}

// R4: the link's change history, oldest first, with who made each change.
function listChanges(db, linkId) {
  return db.prepare(`SELECT ch.*, u.name AS user_name FROM link_changes ch JOIN users u ON u.id = ch.user_id
    WHERE ch.link_id = ? ORDER BY ch.at, ch.rowid`).all(linkId).map((r) => ({ ...r }));
}

module.exports = {
  Forbidden, NotFound, Conflict, canEditLink, qrConfirmation, qrMessage, recentScans, domainOf, deleteBlocker,
  archiveLink, restoreLink, deleteLink, getLink, hasCountedTraffic, slugTaken, evaluateLink, createLink, updateLink, listLinks,
  getLinkDetail, listChanges, statusAfterEdit,
};
