// Admin area (team only): Components and groups, Team (admins), Settings (admins). The Dashboard is in incidents.js.
import { esc } from '../html.js';
import { layout } from '../views/layout.js';
import { transaction } from '../db.js';
import {
  getSettings,
  listTeam,
  getMember,
  getMemberByEmail,
  countActiveAdmins,
  listGroups,
  getGroup,
  listComponents,
  getComponent,
  openWorkAffecting,
  componentHasHistory,
  listPublishedIncidents,
  listMaintenances,
  newId,
  randomToken,
  recordInitialStatus,
  writeEvent,
} from '../model.js';
import { can, emailInCompanyDomain, allowedEmailDomain } from '../auth.js';
import { STATUS_LABELS, UPDATE_STATUS_LABELS, overallStatus, bannerText } from '../status.js';
import { formatDateTime, formatDate, formatWindow, isValidTimeZone, toIso, fromIso } from '../time.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function adminPage(ctx, title, body, opts = {}) {
  return ctx.html(layout(ctx, { title, body, area: 'admin', ...opts }), opts.status);
}

// ---------- Components and groups ----------
export function componentsPage(ctx) {
  const { db, member, settings } = ctx;
  const tz = settings.time_zone;
  const manage = can(member, 'components.manage');
  const groups = listGroups(db);
  const comps = listComponents(db);
  const groupOptions = (selected) =>
    `<option value=""${!selected ? ' selected' : ''}>No group</option>` +
    groups.map((g) => `<option value="${esc(g.id)}"${g.id === selected ? ' selected' : ''}>${esc(g.name)}</option>`).join('');

  const groupRows = groups
    .map((g, i) => {
      const count = comps.filter((c) => c.group_id === g.id).length;
      if (!manage) return `<tr><td>${esc(g.name)}</td><td>${count}</td></tr>`;
      return `<tr data-group-id="${esc(g.id)}"><td>
  <form method="post" action="/admin/groups/${esc(g.id)}" class="row"><div><label for="g-name-${esc(g.id)}">Name</label><input id="g-name-${esc(g.id)}" type="text" name="name" value="${esc(g.name)}" required maxlength="80"></div><div style="flex:0 0 auto"><button type="submit">Save group</button></div></form>
</td><td>${count}</td><td><div class="actions">
  <form method="post" action="/admin/groups/${esc(g.id)}/move"><input type="hidden" name="direction" value="up"><button type="submit"${i === 0 ? ' disabled' : ''} aria-label="Move ${esc(g.name)} up">↑</button></form>
  <form method="post" action="/admin/groups/${esc(g.id)}/move"><input type="hidden" name="direction" value="down"><button type="submit"${i === groups.length - 1 ? ' disabled' : ''} aria-label="Move ${esc(g.name)} down">↓</button></form>
  <form method="post" action="/admin/groups/${esc(g.id)}/delete"><button type="submit" class="danger">Delete group</button></form>
</div></td></tr>`;
    })
    .join('');

  const sections = [{ id: null, name: 'No group' }, ...groups].map((g) => {
    const list = comps.filter((c) => (c.group_id || null) === g.id);
    if (!list.length && g.id === null) return '';
    const cards = list
      .map((c, i) => {
        const meta = `<p class="small muted">Status: <span class="status-text s-${c.status}">${STATUS_LABELS[c.status]}</span> · Created ${esc(formatDate(Date.parse(c.created_at), tz))} · ${c.hidden ? 'Hidden from the public page' : 'Public'}</p>`;
        if (!manage) {
          return `<div class="card" data-component-id="${esc(c.id)}"><h3>${esc(c.name)}</h3>${c.description ? `<p>${esc(c.description)}</p>` : ''}${meta}</div>`;
        }
        return `<div class="card" data-component-id="${esc(c.id)}">
  <h3>${esc(c.name)}</h3>${meta}
  <form method="post" action="/admin/components/${esc(c.id)}">
    <div class="row">
      <div><label for="c-name-${esc(c.id)}">Name</label><input id="c-name-${esc(c.id)}" type="text" name="name" value="${esc(c.name)}" required maxlength="80"></div>
      <div><label for="c-group-${esc(c.id)}">Group</label><select id="c-group-${esc(c.id)}" name="group_id">${groupOptions(c.group_id)}</select></div>
    </div>
    <label for="c-desc-${esc(c.id)}">Description (shown on the public page)</label>
    <input id="c-desc-${esc(c.id)}" type="text" name="description" value="${esc(c.description || '')}" maxlength="300">
    <label class="inline"><input type="checkbox" name="hidden" value="1"${c.hidden ? ' checked' : ''}> Hidden from the public page</label>
    <div class="actions"><button type="submit" class="primary">Save component</button></div>
  </form>
  <div class="actions">
    <form method="post" action="/admin/components/${esc(c.id)}/move"><input type="hidden" name="direction" value="up"><button type="submit"${i === 0 ? ' disabled' : ''} aria-label="Move ${esc(c.name)} up">↑ Move up</button></form>
    <form method="post" action="/admin/components/${esc(c.id)}/move"><input type="hidden" name="direction" value="down"><button type="submit"${i === list.length - 1 ? ' disabled' : ''} aria-label="Move ${esc(c.name)} down">↓ Move down</button></form>
    <form method="post" action="/admin/components/${esc(c.id)}/delete"><button type="submit" class="danger">Delete component</button></form>
  </div>
</div>`;
      })
      .join('');
    return `<section class="admin-group" data-group="${esc(g.name)}"><h2>${esc(g.name)}</h2>${cards || '<p class="muted">No components in this group.</p>'}</section>`;
  });

  const forms = manage
    ? `<div class="card"><h2 style="margin-top:0">Add a component</h2>
<form method="post" action="/admin/components">
  <div class="row">
    <div><label for="new-c-name">Name</label><input id="new-c-name" type="text" name="name" required maxlength="80"></div>
    <div><label for="new-c-group">Group</label><select id="new-c-group" name="group_id">${groupOptions(groups[0]?.id)}</select></div>
  </div>
  <label for="new-c-desc">Description (optional, public)</label><input id="new-c-desc" type="text" name="description" maxlength="300">
  <div class="actions"><button type="submit" class="primary">Add component</button></div>
</form></div>
<div class="card"><h2 style="margin-top:0">Add a group</h2>
<form method="post" action="/admin/groups" class="row"><div><label for="new-g-name">Group name</label><input id="new-g-name" type="text" name="name" required maxlength="80"></div><div style="flex:0 0 auto"><button type="submit" class="primary">Add group</button></div></form></div>`
    : `<p class="notice">You can view components and groups. Only admins can add, edit, hide or delete them.</p>`;

  const body = `<h1>Components and groups</h1>
${forms}
<h2>Groups</h2>
<table><thead><tr><th>Group</th><th>Components</th>${manage ? '<th>Actions</th>' : ''}</tr></thead><tbody>${groupRows || '<tr><td colspan="3" class="muted">No groups yet.</td></tr>'}</tbody></table>
${sections.join('')}`;
  return adminPage(ctx, 'Components and groups', body);
}

function cleanText(v, max) {
  return String(v ?? '').trim().slice(0, max);
}

function renumber(db, table, ids) {
  const stmt = db.prepare(`UPDATE ${table} SET position = ? WHERE id = ?`);
  ids.forEach((id, i) => stmt.run(i + 1, id));
}

export function createGroup(ctx) {
  const { db, form, member, now } = ctx;
  const name = cleanText(form.get('name'), 80);
  if (!name) return ctx.fail('Enter a group name.', '/admin/components');
  if (listGroups(db).some((g) => g.name.toLowerCase() === name.toLowerCase()))
    return ctx.fail(`A group called "${name}" already exists.`, '/admin/components');
  const id = newId('grp');
  transaction(db, () => {
    const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM component_groups').get().p;
    db.prepare('INSERT INTO component_groups (id, name, position) VALUES (?, ?, ?)').run(id, name, pos);
    writeEvent(db, { at: now, actor: member.id, type: 'group.created', data: { group_id: id, name } });
  });
  return ctx.ok(`Group "${name}" added.`, '/admin/components');
}

export function updateGroup(ctx, id) {
  const { db, form, member, now } = ctx;
  const g = getGroup(db, id);
  if (!g) return ctx.notFound('That group does not exist.');
  const name = cleanText(form.get('name'), 80);
  if (!name) return ctx.fail('Enter a group name.', '/admin/components');
  if (listGroups(db).some((o) => o.id !== id && o.name.toLowerCase() === name.toLowerCase()))
    return ctx.fail(`A group called "${name}" already exists.`, '/admin/components');
  transaction(db, () => {
    db.prepare('UPDATE component_groups SET name = ? WHERE id = ?').run(name, id);
    writeEvent(db, { at: now, actor: member.id, type: 'group.updated', data: { group_id: id, from: { name: g.name }, to: { name } } });
  });
  return ctx.ok(`Group "${name}" saved.`, '/admin/components');
}

export function moveGroup(ctx, id) {
  const { db, form, member, now } = ctx;
  const groups = listGroups(db);
  const i = groups.findIndex((g) => g.id === id);
  if (i < 0) return ctx.notFound('That group does not exist.');
  const j = form.get('direction') === 'up' ? i - 1 : i + 1;
  if (j >= 0 && j < groups.length) {
    [groups[i], groups[j]] = [groups[j], groups[i]];
    transaction(db, () => {
      renumber(db, 'component_groups', groups.map((g) => g.id));
      writeEvent(db, { at: now, actor: member.id, type: 'group.moved', data: { group_id: id, order: groups.map((g) => g.name) } });
    });
  }
  return ctx.redirect('/admin/components');
}

export function deleteGroup(ctx, id) {
  const { db, member, now } = ctx;
  const g = getGroup(db, id);
  if (!g) return ctx.notFound('That group does not exist.');
  const count = db.prepare('SELECT COUNT(*) AS n FROM components WHERE group_id = ?').get(id).n;
  if (count) return ctx.fail(`Group "${g.name}" still has ${count} component${count === 1 ? '' : 's'}. Move or delete them first.`, '/admin/components');
  transaction(db, () => {
    db.prepare('DELETE FROM component_groups WHERE id = ?').run(id);
    renumber(db, 'component_groups', listGroups(db).map((x) => x.id));
    writeEvent(db, { at: now, actor: member.id, type: 'group.deleted', data: { group_id: id, name: g.name } });
  });
  return ctx.ok(`Group "${g.name}" deleted.`, '/admin/components');
}

function validGroupId(db, raw) {
  const v = String(raw ?? '');
  if (!v) return { ok: true, value: null };
  return getGroup(db, v) ? { ok: true, value: v } : { ok: false };
}

export function createComponent(ctx) {
  const { db, form, member, now } = ctx;
  const name = cleanText(form.get('name'), 80);
  const description = cleanText(form.get('description'), 300) || null;
  const group = validGroupId(db, form.get('group_id'));
  if (!name) return ctx.fail('Enter a component name.', '/admin/components');
  if (!group.ok) return ctx.fail('Choose a valid group.', '/admin/components');
  if (listComponents(db).some((c) => c.name.toLowerCase() === name.toLowerCase()))
    return ctx.fail(`A component called "${name}" already exists.`, '/admin/components');
  const id = newId('cmp');
  transaction(db, () => {
    const pos = db
      .prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM components WHERE group_id IS ?')
      .get(group.value).p;
    db.prepare(
      `INSERT INTO components (id, name, description, group_id, position, status, created_at, hidden, automation_token, auto_publish, template_id)
       VALUES (?, ?, ?, ?, ?, 'operational', ?, 0, ?, 0, NULL)`,
    ).run(id, name, description, group.value, pos, toIso(now), randomToken(24));
    recordInitialStatus(db, { componentId: id, at: now, actor: member.id });
    writeEvent(db, { at: now, actor: member.id, type: 'component.created', data: { component_id: id, name, group_id: group.value } });
  });
  return ctx.ok(`Component "${name}" added.`, '/admin/components');
}

export function updateComponent(ctx, id) {
  const { db, form, member, now } = ctx;
  const c = getComponent(db, id);
  if (!c) return ctx.notFound('That component does not exist.');
  const name = cleanText(form.get('name'), 80);
  const description = cleanText(form.get('description'), 300) || null;
  const group = validGroupId(db, form.get('group_id'));
  const hidden = form.get('hidden') === '1' || form.get('hidden') === 'on' ? 1 : 0;
  if (!name) return ctx.fail('Enter a component name.', '/admin/components');
  if (!group.ok) return ctx.fail('Choose a valid group.', '/admin/components');
  if (listComponents(db).some((o) => o.id !== id && o.name.toLowerCase() === name.toLowerCase()))
    return ctx.fail(`A component called "${name}" already exists.`, '/admin/components');
  if (hidden && !c.hidden) {
    const work = openWorkAffecting(db, id);
    if (work.incidents.length || work.maintenances.length) {
      const what = [...work.incidents.map((i) => i.number), ...work.maintenances.map((m) => m.number)].join(', ');
      return ctx.fail(`"${c.name}" can't be hidden while ${what} still affects it.`, '/admin/components');
    }
  }
  transaction(db, () => {
    let position = c.position;
    if ((c.group_id || null) !== group.value) {
      position = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM components WHERE group_id IS ?').get(group.value).p;
    }
    db.prepare('UPDATE components SET name = ?, description = ?, group_id = ?, hidden = ?, position = ? WHERE id = ?').run(
      name,
      description,
      group.value,
      hidden,
      position,
      id,
    );
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'component.updated',
      data: {
        component_id: id,
        from: { name: c.name, description: c.description, group_id: c.group_id, hidden: !!c.hidden },
        to: { name, description, group_id: group.value, hidden: !!hidden },
      },
    });
  });
  return ctx.ok(`Component "${name}" saved.`, '/admin/components');
}

export function moveComponent(ctx, id) {
  const { db, form, member, now } = ctx;
  const c = getComponent(db, id);
  if (!c) return ctx.notFound('That component does not exist.');
  const siblings = listComponents(db).filter((o) => (o.group_id || null) === (c.group_id || null));
  const i = siblings.findIndex((o) => o.id === id);
  const j = form.get('direction') === 'up' ? i - 1 : i + 1;
  if (j >= 0 && j < siblings.length) {
    [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
    transaction(db, () => {
      renumber(db, 'components', siblings.map((o) => o.id));
      writeEvent(db, { at: now, actor: member.id, type: 'component.moved', data: { component_id: id, order: siblings.map((o) => o.name) } });
    });
  }
  return ctx.redirect('/admin/components');
}

export function deleteComponent(ctx, id) {
  const { db, member, now } = ctx;
  const c = getComponent(db, id);
  if (!c) return ctx.notFound('That component does not exist.');
  const work = openWorkAffecting(db, id);
  if (work.incidents.length || work.maintenances.length) {
    const what = [...work.incidents.map((i) => i.number), ...work.maintenances.map((m) => m.number)].join(', ');
    return ctx.fail(`"${c.name}" can't be deleted while ${what} still affects it.`, '/admin/components');
  }
  if (componentHasHistory(db, id)) {
    return ctx.fail(
      `"${c.name}" appears in incidents, maintenance or templates, so deleting it would lose history. Hide it instead.`,
      '/admin/components',
    );
  }
  transaction(db, () => {
    // StatusChange rows are append-only (R2) and are kept.
    db.prepare('DELETE FROM components WHERE id = ?').run(id);
    renumber(db, 'components', listComponents(db).filter((o) => (o.group_id || null) === (c.group_id || null)).map((o) => o.id));
    writeEvent(db, { at: now, actor: member.id, type: 'component.deleted', data: { component_id: id, name: c.name } });
  });
  return ctx.ok(`Component "${c.name}" deleted.`, '/admin/components');
}

// ---------- Team (admins only) ----------
export function teamPage(ctx) {
  const { db, member } = ctx;
  const team = listTeam(db);
  const domain = allowedEmailDomain(ctx.env);
  const roleSelect = (id, role) =>
    `<select id="${id}" name="role"><option value="admin"${role === 'admin' ? ' selected' : ''}>Admin</option><option value="responder"${role === 'responder' ? ' selected' : ''}>Responder</option></select>`;
  const rows = team
    .map(
      (m) => `<div class="card" data-member-id="${esc(m.id)}">
  <h3>${esc(m.name)} ${m.id === member.id ? '<span class="pill">You</span>' : ''} ${m.active ? '' : '<span class="pill">Inactive</span>'}</h3>
  <form method="post" action="/admin/team/${esc(m.id)}">
    <div class="row">
      <div><label for="t-name-${esc(m.id)}">Name</label><input id="t-name-${esc(m.id)}" type="text" name="name" value="${esc(m.name)}" required maxlength="80"></div>
      <div><label for="t-email-${esc(m.id)}">Email</label><input id="t-email-${esc(m.id)}" type="email" name="email" value="${esc(m.email)}" required></div>
      <div><label for="t-role-${esc(m.id)}">Role</label>${roleSelect(`t-role-${esc(m.id)}`, m.role)}</div>
    </div>
    <label class="inline"><input type="checkbox" name="active" value="1"${m.active ? ' checked' : ''}> Active (can sign in and open /admin)</label>
    <div class="actions"><button type="submit" class="primary">Save team member</button></div>
  </form>
</div>`,
    )
    .join('');
  const body = `<h1>Team</h1>
<p class="muted">Admins manage everything. Responders create, update and resolve incidents and maintenance and change component statuses. Team members sign in with their @${esc(domain)} email address.</p>
<div class="card"><h2 style="margin-top:0">Add a team member</h2>
<form method="post" action="/admin/team">
  <div class="row">
    <div><label for="new-t-name">Name</label><input id="new-t-name" type="text" name="name" required maxlength="80"></div>
    <div><label for="new-t-email">Email</label><input id="new-t-email" type="email" name="email" required placeholder="name@${esc(domain)}"></div>
    <div><label for="new-t-role">Role</label>${roleSelect('new-t-role', 'responder')}</div>
  </div>
  <div class="actions"><button type="submit" class="primary">Add team member</button></div>
</form></div>
${rows}`;
  return adminPage(ctx, 'Team', body);
}

function validateMemberInput(ctx, form, existingId) {
  const name = cleanText(form.get('name'), 80);
  const email = cleanText(form.get('email'), 200).toLowerCase();
  const role = form.get('role');
  if (!name) return { error: 'Enter a name.' };
  if (!EMAIL_RE.test(email)) return { error: 'Enter a valid email address.' };
  if (!emailInCompanyDomain(email, ctx.env)) return { error: `Team members must use an @${allowedEmailDomain(ctx.env)} email address.` };
  if (!['admin', 'responder'].includes(role)) return { error: 'Choose a role: admin or responder.' };
  const clash = getMemberByEmail(ctx.db, email);
  if (clash && clash.id !== existingId) return { error: `${email} already belongs to ${clash.name}.` };
  return { name, email, role };
}

export function createMember(ctx) {
  const { db, form, member, now } = ctx;
  const v = validateMemberInput(ctx, form, null);
  if (v.error) return ctx.fail(v.error, '/admin/team');
  const id = newId('tm');
  transaction(db, () => {
    db.prepare('INSERT INTO team_members (id, name, email, role, active) VALUES (?, ?, ?, ?, 1)').run(id, v.name, v.email, v.role);
    writeEvent(db, { at: now, actor: member.id, type: 'team.added', data: { member_id: id, name: v.name, email: v.email, role: v.role } });
  });
  return ctx.ok(`${v.name} added as ${v.role}.`, '/admin/team');
}

export function updateMember(ctx, id) {
  const { db, form, member, now } = ctx;
  const m = getMember(db, id);
  if (!m) return ctx.notFound('That team member does not exist.');
  const v = validateMemberInput(ctx, form, id);
  if (v.error) return ctx.fail(v.error, '/admin/team');
  const active = form.get('active') === '1' || form.get('active') === 'on' ? 1 : 0;
  if (id === member.id && !active) return ctx.fail("You can't deactivate yourself.", '/admin/team');
  if (id === member.id && v.role !== 'admin') return ctx.fail("You can't remove your own admin role.", '/admin/team');
  const losesAdmin = m.role === 'admin' && m.active && (v.role !== 'admin' || !active);
  if (losesAdmin && countActiveAdmins(db) <= 1) return ctx.fail('There must always be at least one active admin.', '/admin/team');
  transaction(db, () => {
    db.prepare('UPDATE team_members SET name = ?, email = ?, role = ?, active = ? WHERE id = ?').run(v.name, v.email, v.role, active, id);
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'team.updated',
      data: { member_id: id, from: { name: m.name, email: m.email, role: m.role, active: !!m.active }, to: { name: v.name, email: v.email, role: v.role, active: !!active } },
    });
  });
  return ctx.ok(`${v.name} saved.`, '/admin/team');
}

// ---------- Settings (admins only) ----------
export function settingsPage(ctx) {
  const s = getSettings(ctx.db);
  const zones = Intl.supportedValuesOf('timeZone');
  if (!zones.includes(s.time_zone)) zones.unshift(s.time_zone);
  const body = `<h1>Settings</h1>
<div class="card"><form method="post" action="/admin/settings">
  <label for="s-page-name">Page name</label><input id="s-page-name" type="text" name="page_name" value="${esc(s.page_name)}" required maxlength="80">
  <label for="s-company">Company name (updates are signed with it)</label><input id="s-company" type="text" name="company_name" value="${esc(s.company_name)}" required maxlength="80">
  <label for="s-logo">Logo URL (optional)</label><input id="s-logo" type="url" name="logo" value="${esc(s.logo || '')}" placeholder="https://…">
  <label for="s-tz">Time zone (used for emails, the uptime days and the history months)</label>
  <select id="s-tz" name="time_zone">${zones.map((z) => `<option${z === s.time_zone ? ' selected' : ''}>${esc(z)}</option>`).join('')}</select>
  <label for="s-support">Support URL (optional)</label><input id="s-support" type="url" name="support_url" value="${esc(s.support_url || '')}">
  <label for="s-from">From email (for subscriber emails)</label><input id="s-from" type="email" name="from_email" value="${esc(s.from_email || '')}">
  <div class="actions"><button type="submit" class="primary">Save settings</button></div>
</form></div>`;
  return adminPage(ctx, 'Settings', body);
}

function optionalUrl(v) {
  const s = String(v ?? '').trim();
  if (!s) return { ok: true, value: null };
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false };
    return { ok: true, value: s };
  } catch {
    return { ok: false };
  }
}

export function saveSettings(ctx) {
  const { db, form, member, now } = ctx;
  const before = getSettings(db);
  const page_name = cleanText(form.get('page_name'), 80);
  const company_name = cleanText(form.get('company_name'), 80);
  const time_zone = String(form.get('time_zone') || '').trim();
  const logo = optionalUrl(form.get('logo'));
  const support = optionalUrl(form.get('support_url'));
  const from_email = cleanText(form.get('from_email'), 200).toLowerCase() || null;
  if (!page_name) return ctx.fail('Enter a page name.', '/admin/settings');
  if (!company_name) return ctx.fail('Enter a company name.', '/admin/settings');
  if (!isValidTimeZone(time_zone)) return ctx.fail(`"${time_zone}" is not a known time zone.`, '/admin/settings');
  if (!logo.ok) return ctx.fail('The logo must be an http(s) URL.', '/admin/settings');
  if (!support.ok) return ctx.fail('The support URL must be an http(s) URL.', '/admin/settings');
  if (from_email && !EMAIL_RE.test(from_email)) return ctx.fail('Enter a valid from email address.', '/admin/settings');
  const after = { page_name, company_name, logo: logo.value, time_zone, support_url: support.value, from_email };
  transaction(db, () => {
    db.prepare(
      'UPDATE settings SET page_name = ?, company_name = ?, logo = ?, time_zone = ?, support_url = ?, from_email = ? WHERE id = 1',
    ).run(page_name, company_name, logo.value, time_zone, support.value, from_email);
    const from = {};
    const to = {};
    for (const k of Object.keys(after)) if ((before[k] ?? null) !== after[k]) {
      from[k] = before[k] ?? null;
      to[k] = after[k];
    }
    writeEvent(db, { at: now, actor: member.id, type: 'settings.updated', data: { from, to } });
  });
  return ctx.ok('Settings saved.', '/admin/settings');
}

