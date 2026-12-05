// Admin screens 5 and 6: Dashboard and Incident editor, plus the incident actions of section 7.
import { esc, markdown } from '../html.js';
import { layout } from '../views/layout.js';
import { listComponents, listGroups, listUpdates, incidentComponentIds, listMaintenances, getComponent, getMember, parseJson } from '../model.js';
import { STATUS_LABELS, UPDATE_STATUS_LABELS, IMPACT_LABELS, overallStatus, bannerText } from '../status.js';
import { formatDateTime, formatWindow, fromIso } from '../time.js';
import { can } from '../auth.js';
import { RuleError, componentClaims, FLOW, OPEN_INCIDENT_STATUSES } from '../rules.js';
import {
  INCIDENT_COMPONENT_STATUSES,
  getIncidentByNumber,
  getDraftUpdate,
  incidentClaims,
  createIncident,
  saveDraft,
  publishIncident,
  postUpdate,
  resolveIncident,
  updateDetails,
  deleteDraft,
  correctUpdate,
  setComponentStatusByHand,
  savePostmortem,
  postmortemAt,
  POSTMORTEM_MAX,
} from '../incidents.js';
import { incidentEmail } from '../emails.js';
import { previewRecipientCount } from '../notify.js';
import { MAINTENANCE_LABELS } from '../maintenance.js';
import { IMPACTS } from '../db.js';

const DEFAULT_RESOLVE_MESSAGE = 'This incident has been resolved.';

function adminPage(ctx, title, body, opts = {}) {
  return ctx.html(layout(ctx, { title, body, area: 'admin', ...opts }), opts.status);
}

// Turns RuleErrors into the right response: invalid -> alert on the form, forbidden -> 403, not_found -> 404.
export function handleRuleError(ctx, err, back) {
  if (!(err instanceof RuleError)) throw err;
  if (err.kind === 'forbidden') return ctx.forbidden(err.message);
  if (err.kind === 'not_found') return ctx.notFound(err.message);
  return ctx.fail(err.message, back);
}

const visibleComponents = (db) => listComponents(db, { includeHidden: false });

function memberName(db, id) {
  if (!id) return '—';
  if (id === 'schedule' || id === 'automation') return id;
  return getMember(db, id)?.name || id;
}

// ---------- Form values ----------
function readEditorValues(db, params, { defaults }) {
  const components = new Map();
  for (const c of visibleComponents(db)) {
    const v = params.get(`comp_${c.id}`);
    if (v && INCIDENT_COMPONENT_STATUSES.includes(v)) components.set(c.id, v);
  }
  return {
    title: params.get('title') ?? defaults.title ?? '',
    impact: params.get('impact') ?? defaults.impact ?? 'minor',
    status: params.get('status') ?? defaults.status ?? 'investigating',
    message: params.get('message') ?? defaults.message ?? '',
    notify: params.get('notify') === '1',
    components,
  };
}

function toInput(values) {
  return {
    title: values.title,
    impact: values.impact,
    status: values.status,
    message: values.message,
    notify: values.notify,
    components: [...values.components].map(([component_id, status]) => ({ component_id, status })),
  };
}

function templateValues(db, templateId) {
  const t = db.prepare('SELECT * FROM templates WHERE id = ?').get(templateId);
  if (!t) return null;
  const components = new Map();
  for (const cs of parseJson(t.components, [])) {
    const c = getComponent(db, cs.component_id);
    if (c && !c.hidden && INCIDENT_COMPONENT_STATUSES.includes(cs.status)) components.set(cs.component_id, cs.status);
  }
  return { template: t, title: t.title, message: t.message, components };
}

// Query string that refills the editor after a validation error (POST-redirect-GET keeps the text).
function prefillQuery(form, extra = {}) {
  const q = new URLSearchParams();
  q.set('prefill', '1');
  for (const [k, v] of form) if (['title', 'impact', 'status', 'message', 'notify'].includes(k) || k.startsWith('comp_')) q.set(k, v);
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return q.toString();
}

// ---------- Dashboard (screen 5) ----------
export function dashboard(ctx) {
  const { db, member, settings } = ctx;
  const tz = settings.time_zone;
  const comps = listComponents(db);
  const visible = comps.filter((c) => !c.hidden);
  const groups = new Map(listGroups(db).map((g) => [g.id, g.name]));
  const incidents = db.prepare("SELECT * FROM incidents WHERE status != 'resolved' ORDER BY number DESC").all();
  const open = incidents.filter((i) => OPEN_INCIDENT_STATUSES.includes(i.status));
  const drafts = incidents.filter((i) => i.status === 'draft');
  const upcoming = listMaintenances(db, ['scheduled', 'in_progress']);
  const templates = db.prepare('SELECT id, name FROM templates ORDER BY name').all();
  const overall = overallStatus(visible);

  const statusOptions = (current) =>
    Object.entries(STATUS_LABELS)
      .map(([v, l]) => `<option value="${v}"${v === current ? ' selected' : ''}>${l}</option>`)
      .join('');
  const rows = comps
    .map((c) => {
      const claims = componentClaims(db, c.id);
      const by = claims.length ? `<span class="small muted">Set by ${claims.map((cl) => `${esc(cl.number)} (${STATUS_LABELS[cl.status]})`).join(', ')}</span>` : '';
      return `<tr data-component-id="${esc(c.id)}" data-status="${c.status}">
  <td><strong>${esc(c.name)}</strong>${c.hidden ? ' <span class="pill">Hidden</span>' : ''}<br><span class="small muted">${esc(groups.get(c.group_id) || 'No group')}</span></td>
  <td><span class="status-text s-${c.status}">${STATUS_LABELS[c.status]}</span><br>${by}</td>
  <td><form method="post" action="/admin/components/${esc(c.id)}/status" class="row">
    <div><label for="st-${esc(c.id)}" class="small">Status of ${esc(c.name)}</label><select id="st-${esc(c.id)}" name="status">${statusOptions(c.status)}</select></div>
    <div style="flex:0 0 auto"><button type="submit">Set status</button></div>
  </form></td>
</tr>`;
    })
    .join('');

  const incidentItem = (i) => {
    const updates = listUpdates(db, i.id);
    const latest = updates[0];
    const affected = [...incidentComponentIds(updates)].map((id) => getComponent(db, id)?.name).filter(Boolean);
    return `<li data-number="${esc(i.number)}"><a href="/admin/incidents/${esc(i.number)}">${esc(i.number)} · ${esc(i.title)}</a> <span class="pill">${UPDATE_STATUS_LABELS[i.status]}</span>${i.created_by === 'automation' ? ' <span class="pill">From automation</span>' : ''} <span class="small muted">Impact ${IMPACT_LABELS[i.impact]}${affected.length ? ` · ${esc(affected.join(', '))}` : ''}${latest ? ` · last update ${esc(formatDateTime(fromIso(latest.published_at), tz))}` : ''}</span></li>`;
  };

  const body = `<h1>Dashboard</h1>
<p>Signed in as <strong>${esc(member.name)}</strong> (${esc(member.role)}).</p>
<div class="card"><div class="row" style="align-items:center">
  <div><h2 style="margin:0">Public banner: <span class="status-text s-${overall}" id="admin-banner">${esc(bannerText(overall))}</span></h2></div>
  <div style="flex:0 0 auto" class="actions"><a class="button primary" href="/admin/incidents/new">New incident</a>
  ${templates.map((t) => `<a class="button" href="/admin/incidents/new?template=${esc(t.id)}">From "${esc(t.name)}"</a>`).join(' ')}</div>
</div></div>
<div class="card"><h2 style="margin-top:0">Open incidents</h2>${open.length ? `<ul class="open-incidents">${open.map(incidentItem).join('')}</ul>` : '<p class="muted">No open incidents.</p>'}
${drafts.length ? `<h3>Drafts (not public)</h3><ul class="draft-incidents">${drafts.map(incidentItem).join('')}</ul>` : ''}
<p class="small"><a href="/admin/incidents">All incidents</a></p></div>
<div class="card"><h2 style="margin-top:0">Upcoming maintenance</h2>${
    upcoming.length
      ? `<ul>${upcoming
          .map(
            (m) =>
              `<li data-number="${esc(m.number)}"><a href="/admin/maintenance#${esc(m.number)}">${esc(m.number)} · ${esc(m.title)}</a> <span class="pill">${MAINTENANCE_LABELS[m.status]}</span> <span class="small muted">${esc(formatWindow(fromIso(m.starts_at), fromIso(m.ends_at), tz))} · ${esc(m.components.map((id) => getComponent(db, id)?.name || id).join(', '))}</span></li>`,
          )
          .join('')}</ul>`
      : '<p class="muted">Nothing scheduled.</p>'
  }<p class="small"><a href="/admin/maintenance">Maintenance</a></p></div>
<h2>Components</h2>
<p class="small muted">Setting a status here changes it straight away. Incidents and maintenance set statuses too; when they end, each component returns to operational unless something else still affects it.</p>
<table class="dashboard-components"><thead><tr><th>Component</th><th>Current status</th><th>Change</th></tr></thead><tbody>${rows}</tbody></table>`;
  return adminPage(ctx, 'Dashboard', body);
}

export function setStatusAction(ctx, id) {
  const { db, member, now, form } = ctx;
  try {
    const changed = setComponentStatusByHand(db, id, { member, now, status: String(form.get('status') || '') });
    const c = getComponent(db, id);
    return ctx.ok(changed ? `${c.name} is now ${STATUS_LABELS[c.status].toLowerCase()}.` : `${c.name} was already ${STATUS_LABELS[c.status].toLowerCase()}.`, '/admin');
  } catch (err) {
    return handleRuleError(ctx, err, '/admin');
  }
}

// ---------- Incidents list ----------
export function incidentsList(ctx) {
  const { db, settings } = ctx;
  const tz = settings.time_zone;
  const all = db.prepare('SELECT * FROM incidents ORDER BY number DESC').all();
  const rows = all
    .map((i) => {
      const affected = [...incidentComponentIds(listUpdates(db, i.id, { publishedOnly: i.status !== 'draft' }))].map((id) => getComponent(db, id)?.name).filter(Boolean);
      return `<tr data-number="${esc(i.number)}"><td><a href="/admin/incidents/${esc(i.number)}">${esc(i.number)}</a></td><td>${esc(i.title)}</td><td><span class="pill">${UPDATE_STATUS_LABELS[i.status]}</span></td><td>${IMPACT_LABELS[i.impact]}</td><td>${esc(affected.join(', ') || '—')}</td><td class="small">${i.started_at ? esc(formatDateTime(fromIso(i.started_at), tz)) : 'Not published'}</td></tr>`;
    })
    .join('');
  const body = `<h1>Incidents</h1>
<div class="actions"><a class="button primary" href="/admin/incidents/new">New incident</a></div>
<table><thead><tr><th>Number</th><th>Title</th><th>Status</th><th>Impact</th><th>Components</th><th>Started</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="muted">No incidents yet.</td></tr>'}</tbody></table>`;
  return adminPage(ctx, 'Incidents', body);
}

// ---------- Incident editor (screen 6) ----------
function templatePicker(ctx, action, selected) {
  const templates = ctx.db.prepare('SELECT id, name FROM templates ORDER BY name').all();
  if (!templates.length) return '';
  return `<form method="get" action="${esc(action)}" class="row template-picker">
  <div><label for="template-picker">Template</label><select id="template-picker" name="template"><option value="">Choose a template…</option>${templates
    .map((t) => `<option value="${esc(t.id)}"${t.id === selected ? ' selected' : ''}>${esc(t.name)}</option>`)
    .join('')}</select></div>
  <div style="flex:0 0 auto"><button type="submit">Use template</button></div>
</form>`;
}

function componentSelects(ctx, values, { affected = new Set(), mode }) {
  return visibleComponents(ctx.db)
    .map((c) => {
      const current = values.components.get(c.id) || '';
      const blank = affected.has(c.id) ? 'No change' : 'Not affected';
      const opts = [`<option value=""${!current ? ' selected' : ''}>${blank}</option>`]
        .concat(INCIDENT_COMPONENT_STATUSES.map((s) => `<option value="${s}"${s === current ? ' selected' : ''}>${STATUS_LABELS[s]}</option>`))
        .join('');
      const now = mode === 'open' ? ` <span class="small muted">(now ${STATUS_LABELS[c.status].toLowerCase()})</span>` : '';
      return `<div class="component-choice"><label for="comp-${esc(c.id)}">${esc(c.name)}${now}</label><select id="comp-${esc(c.id)}" name="comp_${esc(c.id)}">${opts}</select></div>`;
    })
    .join('');
}

function emailPreview(ctx, { number, values, status, affected = new Set() }) {
  if (!values.title || !values.message) return '<p class="muted small">Fill in a title and a message to preview the subscriber email.</p>';
  const count = previewRecipientCount(ctx.db, new Set([...affected, ...values.components.keys()]));
  const components = [...values.components].map(([id, s]) => ({ name: getComponent(ctx.db, id)?.name || id, status: s }));
  const base = ctx.baseUrl;
  const email = incidentEmail({ settings: ctx.settings, baseUrl: base, number, title: values.title, status, message: values.message, components, at: ctx.now });
  return `<p class="small"><strong>Subject:</strong> <span class="email-subject">${esc(email.subject)}</span></p>
<pre class="email-body">${esc(email.body)}</pre>
<p class="small muted email-recipients">${
    values.notify
      ? `Notify is on: this goes to ${count} confirmed subscriber${count === 1 ? '' : 's'} who follow${count === 1 ? 's' : ''} all components or an affected component, each with their own manage and unsubscribe links.`
      : 'Notify is off: no email is sent for this update.'
  }</p>`;
}

function updatesList(ctx, inc) {
  const { db, settings, member } = ctx;
  const tz = settings.time_zone;
  const updates = listUpdates(db, inc.id);
  if (!updates.length) return '';
  const admin = can(member, 'incidents.correct');
  return `<h2>Published updates</h2><ol class="updates admin-updates">${updates
    .map((u) => {
      const comps = u.component_statuses.map((cs) => `${esc(getComponent(db, cs.component_id)?.name || cs.component_id)}: ${STATUS_LABELS[cs.status]}`).join(', ');
      const correct = admin
        ? `<details><summary class="small">Correct the text</summary><form method="post" action="/admin/updates/${esc(u.id)}/correct">
  <label for="corr-${esc(u.id)}">Corrected text (the original stays in the activity log)</label>
  <textarea id="corr-${esc(u.id)}" name="message" rows="3" minlength="10" maxlength="2000" required>${esc(u.message)}</textarea>
  <div class="actions"><button type="submit">Save correction</button></div></form></details>`
        : '';
      return `<li class="update" data-status="${u.status}" data-update-id="${esc(u.id)}">
  <h3 class="update-status">${UPDATE_STATUS_LABELS[u.status]}</h3>
  <p class="update-message">${esc(u.message)}</p>
  <p class="update-meta">${esc(formatDateTime(fromIso(u.published_at), tz))} · by ${esc(memberName(db, u.author_id))} · notify ${u.notify ? 'on' : 'off'}${comps ? ` · ${comps}` : ''}</p>
  ${correct}
</li>`;
    })
    .join('')}</ol>`;
}

function impactSelect(value) {
  return `<select id="inc-impact" name="impact">${IMPACTS.map((i) => `<option value="${i}"${i === value ? ' selected' : ''}>${IMPACT_LABELS[i]}</option>`).join('')}</select>`;
}

function statusSelect(value, allowed) {
  return `<select id="inc-status" name="status">${allowed.map((s) => `<option value="${s}"${s === value ? ' selected' : ''}>${UPDATE_STATUS_LABELS[s]}</option>`).join('')}</select>`;
}

function commonFields(values, statusHtml, compsHtml) {
  return `<label for="inc-title">Title</label><input id="inc-title" type="text" name="title" value="${esc(values.title)}" required maxlength="200">
  <div class="row"><div><label for="inc-impact">Impact</label>${impactSelect(values.impact)}</div><div><label for="inc-status">Status</label>${statusHtml}</div></div>
  <label for="inc-message">Message (10 to 2,000 characters, signed with the company name)</label>
  <textarea id="inc-message" name="message" rows="5" minlength="10" maxlength="2000" required>${esc(values.message)}</textarea>
  <fieldset class="components-fieldset"><legend>Affected components and their status</legend><div class="row">${compsHtml}</div></fieldset>
  <label class="inline"><input type="checkbox" name="notify" value="1"${values.notify ? ' checked' : ''}> Notify subscribers of the affected components</label>`;
}

export function newIncidentPage(ctx) {
  const { db, url } = ctx;
  const q = url.searchParams;
  const tplId = q.get('template');
  let defaults = { notify: true };
  let notice = '';
  let values;
  if (q.get('prefill') === '1') {
    values = readEditorValues(db, q, { defaults: {} });
  } else if (tplId) {
    const tv = templateValues(db, tplId);
    if (!tv) return ctx.fail('That template does not exist.', '/admin/incidents/new');
    values = { title: tv.title, impact: 'minor', status: 'investigating', message: tv.message, notify: true, components: tv.components };
    notice = `<p class="notice">Filled in from the template "${esc(tv.template.name)}". Nothing is public until you publish.</p>`;
  } else {
    values = { title: '', impact: 'minor', status: 'investigating', message: '', notify: defaults.notify, components: new Map() };
  }
  const body = `<h1>New incident</h1>
${notice}
<div class="card">${templatePicker(ctx, '/admin/incidents/new', tplId)}</div>
<div class="card"><form method="post" action="/admin/incidents" class="incident-editor">
  ${tplId ? `<input type="hidden" name="template_id" value="${esc(tplId)}">` : ''}
  ${commonFields(values, statusSelect(values.status, OPEN_INCIDENT_STATUSES), componentSelects(ctx, values, { mode: 'new' }))}
  <p class="small muted">A new incident is a draft until you publish it. Drafts are never public.</p>
  <div class="actions">
    <button type="submit" name="intent" value="draft">Save draft</button>
    <button type="submit" name="intent" value="publish" class="primary">Publish</button>
    <button type="submit" name="prefill" value="1" formmethod="get" formaction="/admin/incidents/new" formnovalidate>Preview email</button>
  </div>
</form></div>
<div class="card email-preview"><h2 style="margin-top:0">Subscriber email preview</h2>${emailPreview(ctx, { number: 'INC-XXXX', values, status: values.status })}</div>`;
  return adminPage(ctx, 'New incident', body);
}

function readPosted(ctx) {
  return readEditorValues(ctx.db, ctx.form, { defaults: {} });
}

export function createIncidentAction(ctx) {
  const { db, member, now, form } = ctx;
  const values = readPosted(ctx);
  const publish = form.get('intent') === 'publish';
  const templateId = form.get('template_id') || null;
  try {
    const inc = createIncident(db, { member, now, input: toInput(values), templateId, publish });
    return ctx.ok(publish ? `${inc.number} is published.` : `${inc.number} saved as a draft. It is not public.`, `/admin/incidents/${inc.number}`);
  } catch (err) {
    return handleRuleError(ctx, err, `/admin/incidents/new?${prefillQuery(form)}`);
  }
}

function loadIncident(ctx, number) {
  const inc = getIncidentByNumber(ctx.db, number);
  if (!inc) {
    ctx.notFound('That incident does not exist.');
    return null;
  }
  return inc;
}

export function editorPage(ctx, number) {
  const { db, url, settings } = ctx;
  const tz = settings.time_zone;
  const inc = loadIncident(ctx, number);
  if (!inc) return;
  const q = url.searchParams;
  const tplId = q.get('template');
  const base = `/admin/incidents/${inc.number}`;
  const updates = listUpdates(db, inc.id);
  const affected = incidentComponentIds(updates);
  let notice = '';
  const header = `<p class="small"><a href="/admin">← Dashboard</a> · <a href="/admin/incidents">All incidents</a>${inc.status !== 'draft' ? ` · <a href="/incidents/${esc(inc.number)}">Public page</a>` : ''}</p>
<h1><span class="incident-number">${esc(inc.number)}</span> · ${esc(inc.title)} <span class="pill" id="incident-status">${UPDATE_STATUS_LABELS[inc.status]}</span></h1>
<p class="small muted">Impact ${IMPACT_LABELS[inc.impact]} · created by ${esc(memberName(db, inc.created_by))}${inc.started_at ? ` · started ${esc(formatDateTime(fromIso(inc.started_at), tz))}` : ''}${inc.resolved_at ? ` · resolved ${esc(formatDateTime(fromIso(inc.resolved_at), tz))}` : ''}</p>`;

  if (inc.status === 'draft') {
    const draft = getDraftUpdate(db, inc.id);
    let values;
    if (q.get('prefill') === '1') values = readEditorValues(db, q, { defaults: {} });
    else {
      values = {
        title: inc.title,
        impact: inc.impact,
        status: draft?.status || 'investigating',
        message: draft?.message || '',
        notify: draft ? !!draft.notify : true,
        components: new Map((draft?.component_statuses || []).map((cs) => [cs.component_id, cs.status])),
      };
      if (tplId) {
        const tv = templateValues(db, tplId);
        if (tv) {
          values = { ...values, title: tv.title, message: tv.message, components: tv.components };
          notice = `<p class="notice">Filled in from the template "${esc(tv.template.name)}". Save or publish to keep it.</p>`;
        }
      }
    }
    const body = `${header}
<p class="notice">This is a draft. It is not on the public page.</p>${notice}
<div class="card">${templatePicker(ctx, base, tplId)}</div>
<div class="card"><form method="post" action="${base}/draft" class="incident-editor">
  ${commonFields(values, statusSelect(values.status, OPEN_INCIDENT_STATUSES), componentSelects(ctx, values, { mode: 'draft' }))}
  <div class="actions">
    <button type="submit">Save draft</button>
    <button type="submit" class="primary" formaction="${base}/publish">Publish</button>
    <button type="submit" name="prefill" value="1" formmethod="get" formaction="${base}" formnovalidate>Preview email</button>
  </div>
</form>
<form method="post" action="${base}/delete" class="actions"><button type="submit" class="danger">Delete draft</button></form></div>
<div class="card email-preview"><h2 style="margin-top:0">Subscriber email preview</h2>${emailPreview(ctx, { number: inc.number, values, status: values.status })}</div>`;
    return adminPage(ctx, `${inc.number} (draft)`, body);
  }

  if (inc.status === 'resolved') {
    const related = new URLSearchParams({
      prefill: '1',
      title: inc.title,
      impact: inc.impact,
      status: 'investigating',
      notify: '1',
      message: `We're investigating a problem that may be related to ${inc.number} (${inc.title}).`,
    });
    const body = `${header}
<p class="notice">This incident is resolved. A resolved incident can't be reopened; if the problem returns, open a new incident.</p>
<div class="actions"><a class="button" href="/admin/incidents/new?${esc(related.toString())}">New incident related to ${esc(inc.number)}</a></div>
${postmortemEditor(ctx, inc)}
${updatesList(ctx, inc)}`;
    return adminPage(ctx, inc.number, body);
  }

  // Open incident: post an update (forward-only statuses), resolve, or change title and impact.
  const claims = incidentClaims(db, inc.id);
  let values;
  if (q.get('prefill') === '1') values = readEditorValues(db, q, { defaults: {} });
  else {
    values = { title: inc.title, impact: inc.impact, status: inc.status, message: '', notify: true, components: new Map(claims) };
    if (tplId) {
      const tv = templateValues(db, tplId);
      if (tv) {
        values = { ...values, message: tv.message, components: new Map([...claims, ...tv.components]) };
        notice = `<p class="notice">Message and component statuses filled in from "${esc(tv.template.name)}".</p>`;
      }
    }
  }
  const allowed = FLOW.slice(FLOW.indexOf(inc.status));
  const body = `${header}${notice}
<div class="card"><h2 style="margin-top:0">Post an update</h2>
${templatePicker(ctx, base, tplId)}
<form method="post" action="${base}/updates" class="incident-editor">
  ${commonFields(values, statusSelect(values.status, allowed), componentSelects(ctx, values, { affected, mode: 'open' }))}
  <p class="small muted">Statuses move forward only. Choosing Resolved resolves the incident and returns its components to operational unless something else still affects them.</p>
  <div class="actions">
    <button type="submit" class="primary">Post update</button>
    <button type="submit" formaction="${base}/details" formnovalidate>Save title and impact only</button>
    <button type="submit" name="prefill" value="1" formmethod="get" formaction="${base}" formnovalidate>Preview email</button>
  </div>
</form></div>
<div class="card"><h2 style="margin-top:0">Resolve</h2>
<form method="post" action="${base}/resolve">
  <label for="resolve-message">Message</label>
  <textarea id="resolve-message" name="message" rows="2" minlength="10" maxlength="2000" required>${esc(DEFAULT_RESOLVE_MESSAGE)}</textarea>
  <label class="inline"><input type="checkbox" name="notify" value="1" checked> Notify subscribers</label>
  <div class="actions"><button type="submit" class="primary">Resolve incident</button></div>
</form></div>
<div class="card email-preview"><h2 style="margin-top:0">Subscriber email preview</h2>${emailPreview(ctx, { number: inc.number, values, status: values.status, affected })}</div>
<div class="card"><h2 style="margin-top:0">Postmortem</h2><p class="small muted">A postmortem can be added once the incident is resolved.</p></div>
${updatesList(ctx, inc)}`;
  return adminPage(ctx, inc.number, body);
}

// Phase 4: postmortem editor for resolved incidents (Markdown, shown on the public incident page
// below the updates and in /history.atom).
function postmortemEditor(ctx, inc) {
  const q = ctx.url.searchParams;
  const text = q.get('prefill') === '1' && q.has('postmortem') ? q.get('postmortem') : inc.postmortem || '';
  const has = !!(inc.postmortem && inc.postmortem.trim());
  const at = has ? postmortemAt(ctx.db, inc.number) : null;
  const tz = ctx.settings.time_zone;
  return `<div class="card postmortem-editor" id="postmortem"><h2 style="margin-top:0">Postmortem</h2>
<p class="small muted">${
    has
      ? `Public on the <a href="/incidents/${esc(inc.number)}#postmortem">incident page</a> and in the Atom feed${at ? ` since ${esc(formatDateTime(at, tz))}` : ''}.`
      : 'Not written yet. When saved, it is shown on the public incident page below the updates and in the Atom feed. Subscribers are not emailed.'
  } Markdown: headings (#), lists (- or 1.), **bold**, *italic*, \`code\` and [links](https://…). Up to ${POSTMORTEM_MAX.toLocaleString('en-US')} characters. Save it empty to remove it.</p>
<form method="post" action="/admin/incidents/${esc(inc.number)}/postmortem">
  <label for="postmortem-text">Postmortem (Markdown)</label>
  <textarea id="postmortem-text" name="postmortem" rows="12" maxlength="${POSTMORTEM_MAX}">${esc(text)}</textarea>
  <div class="actions"><button type="submit" class="primary">${has ? 'Save postmortem' : 'Add postmortem'}</button></div>
</form>
${has ? `<details class="small"><summary>Preview as published</summary><div class="postmortem-preview">${markdown(inc.postmortem)}</div></details>` : ''}
</div>`;
}

export function postmortemAction(ctx, number) {
  return withIncident(ctx, number, (inc) => {
    const back = `/admin/incidents/${inc.number}`;
    try {
      const { change } = savePostmortem(ctx.db, inc.id, { member: ctx.member, now: ctx.now, text: ctx.form.get('postmortem') });
      const msg = {
        added: `Postmortem added to ${inc.number}. It is on the public incident page and in the feed.`,
        edited: `Postmortem for ${inc.number} saved. The previous text is kept in the activity log.`,
        removed: `Postmortem removed from ${inc.number}. The text is kept in the activity log.`,
      }[change] || 'Nothing changed.';
      return ctx.ok(msg, `${back}#postmortem`);
    } catch (err) {
      const q = new URLSearchParams({ prefill: '1', postmortem: String(ctx.form.get('postmortem') || '').slice(0, 4000) });
      return handleRuleError(ctx, err, `${back}?${q}#postmortem`);
    }
  });
}

function withIncident(ctx, number, fn) {
  const inc = getIncidentByNumber(ctx.db, number);
  if (!inc) return ctx.notFound('That incident does not exist.');
  return fn(inc);
}

export function saveDraftAction(ctx, number) {
  return withIncident(ctx, number, (inc) => {
    try {
      saveDraft(ctx.db, inc.id, { member: ctx.member, now: ctx.now, input: toInput(readPosted(ctx)) });
      return ctx.ok(`${inc.number} draft saved. It is not public.`, `/admin/incidents/${inc.number}`);
    } catch (err) {
      return handleRuleError(ctx, err, `/admin/incidents/${inc.number}?${prefillQuery(ctx.form)}`);
    }
  });
}

export function publishAction(ctx, number) {
  return withIncident(ctx, number, (inc) => {
    try {
      // The editor posts the current form; a bare request publishes the saved draft.
      const draft = getDraftUpdate(ctx.db, inc.id);
      const hasForm = ctx.form.has('message') || ctx.form.has('title');
      const input = hasForm
        ? toInput(readPosted(ctx))
        : {
            title: inc.title,
            impact: inc.impact,
            status: draft?.status,
            message: draft?.message,
            notify: !!draft?.notify,
            components: draft?.component_statuses || [],
          };
      publishIncident(ctx.db, inc.id, { member: ctx.member, now: ctx.now, input });
      return ctx.ok(`${inc.number} is published.`, `/admin/incidents/${inc.number}`);
    } catch (err) {
      return handleRuleError(ctx, err, `/admin/incidents/${inc.number}?${prefillQuery(ctx.form)}`);
    }
  });
}

export function postUpdateAction(ctx, number) {
  return withIncident(ctx, number, (inc) => {
    try {
      const values = readPosted(ctx);
      const input = toInput(values);
      if (!ctx.form.has('title')) delete input.title;
      if (!ctx.form.has('impact')) delete input.impact;
      const after = postUpdate(ctx.db, inc.id, { member: ctx.member, now: ctx.now, input });
      return ctx.ok(after.status === 'resolved' ? `${inc.number} is resolved.` : `Update posted to ${inc.number}.`, `/admin/incidents/${inc.number}`);
    } catch (err) {
      return handleRuleError(ctx, err, `/admin/incidents/${inc.number}?${prefillQuery(ctx.form)}`);
    }
  });
}

export function resolveAction(ctx, number) {
  return withIncident(ctx, number, (inc) => {
    try {
      const message = ctx.form.has('message') ? ctx.form.get('message') : DEFAULT_RESOLVE_MESSAGE;
      // The resolve form's notify box is checked by default; a bare request notifies too (section 7).
      const notify = ctx.form.has('message') ? ctx.form.get('notify') === '1' : true;
      resolveIncident(ctx.db, inc.id, { member: ctx.member, now: ctx.now, message, notify });
      return ctx.ok(`${inc.number} is resolved.`, `/admin/incidents/${inc.number}`);
    } catch (err) {
      return handleRuleError(ctx, err, `/admin/incidents/${inc.number}`);
    }
  });
}

export function detailsAction(ctx, number) {
  return withIncident(ctx, number, (inc) => {
    try {
      updateDetails(ctx.db, inc.id, { member: ctx.member, now: ctx.now, input: { title: ctx.form.get('title'), impact: ctx.form.get('impact') } });
      return ctx.ok(`${inc.number} title and impact saved.`, `/admin/incidents/${inc.number}`);
    } catch (err) {
      return handleRuleError(ctx, err, `/admin/incidents/${inc.number}?${prefillQuery(ctx.form)}`);
    }
  });
}

export function deleteAction(ctx, number) {
  return withIncident(ctx, number, (inc) => {
    try {
      deleteDraft(ctx.db, inc.id, { member: ctx.member, now: ctx.now });
      return ctx.ok(`Draft ${inc.number} deleted.`, '/admin');
    } catch (err) {
      return handleRuleError(ctx, err, `/admin/incidents/${inc.number}`);
    }
  });
}

export function correctAction(ctx, updateId) {
  const u = ctx.db.prepare('SELECT incident_id FROM incident_updates WHERE id = ?').get(updateId);
  if (!u) return ctx.notFound('That update does not exist.');
  const inc = ctx.db.prepare('SELECT number FROM incidents WHERE id = ?').get(u.incident_id);
  try {
    correctUpdate(ctx.db, updateId, { member: ctx.member, now: ctx.now, message: ctx.form.get('message') });
    return ctx.ok('Update text corrected. The original text is kept in the activity log.', `/admin/incidents/${inc.number}`);
  } catch (err) {
    return handleRuleError(ctx, err, `/admin/incidents/${inc.number}`);
  }
}
