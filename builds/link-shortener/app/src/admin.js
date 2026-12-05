'use strict';
// Screen 5 services (admins): sources and mediums, presets, users, settings;
// plus campaigns (members may create campaigns, section 4).
const { tx, newId, isUniqueViolation } = require('./db');
const R = require('./rules');
const { getSettings, writeEvent, companyDomain, queueEmail } = require('./store');
const { isValidTimeZone } = require('./time');
const { Forbidden, NotFound } = require('./links');

const str = (v) => (v == null ? '' : String(v));
const fail = (errors, values = {}) => ({ ok: false, errors, values });

function requireAdmin(actor) {
  if (!actor || actor.role !== 'admin') throw new Forbidden('Only admins can do that.');
}

// ---- Sources and mediums ---------------------------------------------------

function listUtmValues(db, kind) {
  return db.prepare('SELECT * FROM utm_values WHERE kind = ? ORDER BY value').all(kind);
}

function addUtmValue(app, actor, input) {
  requireAdmin(actor);
  const { db, clock } = app;
  const kind = str(input.kind);
  if (kind !== 'source' && kind !== 'medium') return fail({ kind: 'Choose source or medium.' });
  const value = R.normalizeUtmValue(input.value);
  if (!value) return fail({ value: `Enter a ${kind}.` }, { kind, value });
  if (!R.isValidListValue(value)) return fail({ value: 'Use lowercase letters, digits and hyphens only.' }, { kind, value });
  const id = newId(kind === 'source' ? 'src' : 'med');
  try {
    tx(db, () => {
      db.prepare('INSERT INTO utm_values (id, kind, value, active) VALUES (?, ?, ?, 1)').run(id, kind, value);
      writeEvent(db, clock.nowIso(), actor.id, 'utm_value_added', { id, kind, value });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return fail({ value: `${value} is already a ${kind}.` }, { kind, value });
    throw err;
  }
  return { ok: true, id };
}

// Edge case: deactivating keeps existing links; new links cannot use it.
function setUtmValueActive(app, actor, id, active) {
  requireAdmin(actor);
  const { db, clock } = app;
  const row = db.prepare('SELECT * FROM utm_values WHERE id = ?').get(str(id));
  if (!row) throw new NotFound('That value no longer exists.');
  const a = active ? 1 : 0;
  if (row.active === a) return { ok: true };
  tx(db, () => {
    db.prepare('UPDATE utm_values SET active = ? WHERE id = ?').run(a, row.id);
    writeEvent(db, clock.nowIso(), actor.id, a ? 'utm_value_activated' : 'utm_value_deactivated', { id: row.id, kind: row.kind, value: row.value });
  });
  return { ok: true };
}

// ---- Presets ---------------------------------------------------------------

function listPresets(db) {
  return db.prepare('SELECT * FROM presets ORDER BY name').all();
}

function validatePreset(db, input, existing) {
  const errors = {};
  const v = {
    name: str(input.name).trim(),
    source: R.normalizeUtmValue(input.source),
    medium: R.normalizeUtmValue(input.medium),
    content: R.normalizeUtmValue(input.content) || null,
  };
  if (!v.name) errors.name = 'Enter a name.';
  for (const kind of ['source', 'medium']) {
    const allowed = db.prepare('SELECT value FROM utm_values WHERE kind = ? AND active = 1 ORDER BY value').all(kind).map((r) => r.value);
    if (!v[kind]) errors[kind] = `Choose a ${kind}.`;
    else if (!allowed.includes(v[kind]) && !(existing && existing[kind] === v[kind])) {
      errors[kind] = `${v[kind]} isn't an allowed ${kind}. Allowed: ${allowed.join(', ')}.`;
    }
  }
  return { errors, v };
}

function savePreset(app, actor, id, input) {
  requireAdmin(actor);
  const { db, clock } = app;
  const existing = id ? db.prepare('SELECT * FROM presets WHERE id = ?').get(str(id)) : null;
  if (id && !existing) throw new NotFound('That preset no longer exists.');
  const { errors, v } = validatePreset(db, input, existing);
  if (Object.keys(errors).length) return fail(errors, v);
  const at = clock.nowIso();
  if (existing) {
    tx(db, () => {
      db.prepare('UPDATE presets SET name = ?, source = ?, medium = ?, content = ? WHERE id = ?').run(v.name, v.source, v.medium, v.content, existing.id);
      writeEvent(db, at, actor.id, 'preset_updated', { id: existing.id, ...v });
    });
    return { ok: true, id: existing.id };
  }
  const newPresetId = newId('pre');
  tx(db, () => {
    db.prepare('INSERT INTO presets (id, name, source, medium, content) VALUES (?, ?, ?, ?, ?)').run(newPresetId, v.name, v.source, v.medium, v.content);
    writeEvent(db, at, actor.id, 'preset_created', { id: newPresetId, ...v });
  });
  return { ok: true, id: newPresetId };
}

function deletePreset(app, actor, id) {
  requireAdmin(actor);
  const { db, clock } = app;
  const existing = db.prepare('SELECT * FROM presets WHERE id = ?').get(str(id));
  if (!existing) throw new NotFound('That preset no longer exists.');
  tx(db, () => {
    db.prepare('DELETE FROM presets WHERE id = ?').run(existing.id);
    writeEvent(db, clock.nowIso(), actor.id, 'preset_deleted', { id: existing.id, name: existing.name });
  });
  return { ok: true };
}

// ---- Users -----------------------------------------------------------------

function listUsers(db) {
  return db.prepare('SELECT * FROM users ORDER BY active DESC, name').all();
}

function activeAdminCount(db) {
  return db.prepare("SELECT count(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;
}

function validateUser(app, input, existing) {
  const { db } = app;
  const settings = getSettings(db);
  const domain = companyDomain(settings);
  const errors = {};
  const v = {
    name: str(input.name).trim(),
    email: str(input.email).trim().toLowerCase(),
    role: str(input.role) || 'member',
    active: existing ? (input.active === '1' || input.active === 'on' || input.active === true ? 1 : 0) : 1,
  };
  if (!v.name) errors.name = 'Enter a name.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) errors.email = 'Enter an email address.';
  else if (domain && !v.email.endsWith('@' + domain)) errors.email = `Use a company address ending in @${domain}.`;
  else {
    const clash = db.prepare('SELECT id FROM users WHERE email = ? AND id IS NOT ?').get(v.email, existing?.id ?? null);
    if (clash) errors.email = `${v.email} is already a user.`;
  }
  if (v.role !== 'admin' && v.role !== 'member') errors.role = 'Choose admin or member.';
  return { errors, v };
}

function addUser(app, actor, input) {
  requireAdmin(actor);
  const { db, clock } = app;
  const { errors, v } = validateUser(app, input, null);
  if (Object.keys(errors).length) return fail(errors, v);
  const id = newId('usr');
  try {
    tx(db, () => {
      db.prepare('INSERT INTO users (id, name, email, role, active) VALUES (?, ?, ?, ?, 1)').run(id, v.name, v.email, v.role);
      writeEvent(db, clock.nowIso(), actor.id, 'user_added', { id, email: v.email, role: v.role });
      // Section 10: "You've been added to Northwind links".
      queueEmail(app, {
        kind: 'user_added', to: v.email, actor: actor.id,
        subject: `You've been added to ${app.appName}`,
        body: `Hi ${v.name},\n\n${actor.name} added you to ${app.appName} as ${v.role === 'admin' ? 'an admin' : 'a member'}.\n\nSign in with your company email at ${app.baseUrl()}/admin\n`,
      });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return fail({ email: `${v.email} is already a user.` }, v);
    throw err;
  }
  return { ok: true, id };
}

function updateUser(app, actor, id, input) {
  requireAdmin(actor);
  const { db, clock } = app;
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(str(id));
  if (!existing) throw new NotFound('That user no longer exists.');
  const { errors, v } = validateUser(app, input, existing);
  // Keep at least one active admin, and don't lock yourself out.
  const losesAdmin = existing.role === 'admin' && existing.active === 1 && (v.role !== 'admin' || v.active !== 1);
  if (losesAdmin && existing.id === actor.id) errors.role = "You can't remove your own admin access or deactivate yourself.";
  else if (losesAdmin && activeAdminCount(db) <= 1) errors.role = 'There must be at least one active admin.';
  if (Object.keys(errors).length) return fail(errors, { ...existing, ...v });
  const fields = ['name', 'email', 'role', 'active'].filter((f) => existing[f] !== v[f]);
  if (!fields.length) return { ok: true, id: existing.id };
  try {
    tx(db, () => {
      db.prepare('UPDATE users SET name = ?, email = ?, role = ?, active = ? WHERE id = ?').run(v.name, v.email, v.role, v.active, existing.id);
      if (v.active === 0) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
      const changes = Object.fromEntries(fields.map((f) => [f, { old: existing[f], new: v[f] }]));
      writeEvent(db, clock.nowIso(), actor.id, 'user_updated', { id: existing.id, changes });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return fail({ email: `${v.email} is already a user.` }, { ...existing, ...v });
    throw err;
  }
  return { ok: true, id: existing.id };
}

// ---- Settings --------------------------------------------------------------

function parseDomainList(text) {
  return [...new Set(str(text).split(/[\s,]+/).map(R.normalizeDomain).filter(Boolean))];
}

function validHttpUrl(s) {
  const n = R.normalizeBaseUrl(s);
  if (n.error) return null;
  const u = new URL(n.url);
  return u.pathname === '/' && !u.search && !u.hash ? u.origin : n.url;
}

function updateSettings(app, actor, input) {
  requireAdmin(actor);
  const { db, clock } = app;
  const current = getSettings(db);
  const errors = {};
  const v = {
    short_domain: R.normalizeDomain(input.short_domain),
    main_site_url: validHttpUrl(input.main_site_url),
    expired_fallback_url: validHttpUrl(input.expired_fallback_url),
    allowed_destination_domains: parseDomainList(input.allowed_destination_domains),
    time_zone: str(input.time_zone).trim(),
  };
  if (!R.isValidDomain(v.short_domain)) errors.short_domain = 'Enter a domain such as go.yourcompany.com.';
  if (!v.main_site_url) errors.main_site_url = 'Enter a web address starting with http:// or https://.';
  if (!v.expired_fallback_url) errors.expired_fallback_url = 'Enter a web address starting with http:// or https://.';
  const bad = v.allowed_destination_domains.filter((d) => !R.isValidDomain(d));
  if (bad.length) errors.allowed_destination_domains = `Not a domain: ${bad.join(', ')}.`;
  if (!isValidTimeZone(v.time_zone)) errors.time_zone = 'Enter an IANA time zone such as America/New_York.';
  if (Object.keys(errors).length) {
    return fail(errors, { ...v, main_site_url: str(input.main_site_url), expired_fallback_url: str(input.expired_fallback_url) });
  }
  tx(db, () => {
    db.prepare(`UPDATE settings SET short_domain = ?, main_site_url = ?, expired_fallback_url = ?, allowed_destination_domains = ?, time_zone = ?
      WHERE id = 'settings'`).run(v.short_domain, v.main_site_url, v.expired_fallback_url, JSON.stringify(v.allowed_destination_domains), v.time_zone);
    const changes = {};
    for (const k of Object.keys(v)) {
      const a = JSON.stringify(current[k]);
      const b = JSON.stringify(v[k]);
      if (a !== b) changes[k] = { old: current[k], new: v[k] };
    }
    writeEvent(db, clock.nowIso(), actor.id, 'settings_updated', { changes });
  });
  return { ok: true };
}

// ---- Campaigns ---------------------------------------------------------------

function listCampaigns(db, { includeArchived = true } = {}) {
  return db.prepare(`SELECT c.*, u.name AS owner_name,
      (SELECT count(*) FROM links l WHERE l.campaign_id = c.id) AS link_count
    FROM campaigns c JOIN users u ON u.id = c.owner_id
    ${includeArchived ? '' : 'WHERE c.archived = 0'} ORDER BY c.archived, c.value`).all();
}

function createCampaign(app, actor, input) {
  const { db, clock } = app;
  if (!actor) throw new Forbidden('Sign in first.');
  const v = { value: R.normalizeUtmValue(input.value), name: str(input.name).trim() };
  const errors = {};
  if (!v.value) errors.value = 'Enter a campaign value such as spring-sale-2026.';
  else if (!R.isValidListValue(v.value)) errors.value = 'Use lowercase letters, digits and hyphens only.';
  if (!v.name) errors.name = 'Enter a name.';
  if (Object.keys(errors).length) return fail(errors, v);
  const id = newId('cmp');
  try {
    tx(db, () => {
      db.prepare('INSERT INTO campaigns (id, value, name, owner_id, archived) VALUES (?, ?, ?, ?, 0)').run(id, v.value, v.name, actor.id);
      writeEvent(db, clock.nowIso(), actor.id, 'campaign_created', { id, ...v });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return fail({ value: `${v.value} is taken.` }, v);
    throw err;
  }
  return { ok: true, id };
}

// Admins or the campaign's owner may archive or restore a campaign.
function setCampaignArchived(app, actor, id, archived) {
  const { db, clock } = app;
  const c = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(str(id));
  if (!c) throw new NotFound('That campaign no longer exists.');
  if (!(actor.role === 'admin' || actor.id === c.owner_id)) throw new Forbidden('Only admins and the campaign owner can archive a campaign.');
  const a = archived ? 1 : 0;
  if (c.archived === a) return { ok: true };
  tx(db, () => {
    db.prepare('UPDATE campaigns SET archived = ? WHERE id = ?').run(a, c.id);
    writeEvent(db, clock.nowIso(), actor.id, a ? 'campaign_archived' : 'campaign_restored', { id: c.id, value: c.value });
  });
  return { ok: true };
}

// ---- Outbox ------------------------------------------------------------------

// Newest first. Filters: kind, status, q (recipient or subject), to (exact recipient).
function listOutbox(db, { kind = '', status = '', q = '', to = '' } = {}) {
  const where = [];
  const params = [];
  if (kind) { where.push('n.kind = ?'); params.push(str(kind)); }
  if (status) { where.push('n.status = ?'); params.push(str(status)); }
  if (to) { where.push('n.to_email = ?'); params.push(str(to)); }
  const term = str(q).trim().toLowerCase();
  if (term) {
    where.push("(lower(n.to_email) LIKE ? ESCAPE '\\' OR lower(n.subject) LIKE ? ESCAPE '\\')");
    const like = `%${term.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    params.push(like, like);
  }
  return db.prepare(`SELECT n.*, (SELECT e.at FROM events e WHERE e.type = 'email_queued' AND json_extract(e.data, '$.notification_id') = n.id) AS queued_at
    FROM notifications n ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY n.rowid DESC LIMIT 500`).all(...params);
}

function outboxKinds(db) {
  return db.prepare('SELECT DISTINCT kind FROM notifications ORDER BY kind').all().map((r) => r.kind);
}

module.exports = {
  requireAdmin, listUtmValues, addUtmValue, setUtmValueActive, listPresets, savePreset, deletePreset,
  listUsers, addUser, updateUser, updateSettings, listCampaigns, createCampaign, setCampaignArchived, listOutbox, outboxKinds, parseDomainList,
};
