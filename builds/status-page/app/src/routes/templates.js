// Templates screen (admins): name, title, message, components with their status.
import { esc } from '../html.js';
import { layout } from '../views/layout.js';
import { transaction } from '../db.js';
import { listComponents, getComponent, newId, parseJson, writeEvent } from '../model.js';
import { STATUS_LABELS } from '../status.js';
import { checkMessage, invalid, notFound } from '../rules.js';
import { INCIDENT_COMPONENT_STATUSES } from '../incidents.js';
import { handleRuleError } from './incidents.js';

function listTemplates(db) {
  return db
    .prepare('SELECT * FROM templates ORDER BY name COLLATE NOCASE')
    .all()
    .map((t) => ({ ...t, components: parseJson(t.components, []) }));
}

function templateFields(ctx, prefix, t) {
  const comps = listComponents(ctx.db, { includeHidden: false });
  const chosen = new Map((t?.components || []).map((cs) => [cs.component_id, cs.status]));
  return `<div class="row">
    <div><label for="${prefix}-name">Template name</label><input id="${prefix}-name" type="text" name="name" value="${esc(t?.name || '')}" required maxlength="80"></div>
    <div><label for="${prefix}-title">Incident title</label><input id="${prefix}-title" type="text" name="title" value="${esc(t?.title || '')}" required maxlength="200"></div>
  </div>
  <label for="${prefix}-message">First update message (10 to 2,000 characters)</label>
  <textarea id="${prefix}-message" name="message" rows="3" minlength="10" maxlength="2000" required>${esc(t?.message || '')}</textarea>
  <fieldset><legend>Components and their status</legend><div class="row">${comps
    .map((c) => {
      const cur = chosen.get(c.id) || '';
      const opts = [`<option value=""${!cur ? ' selected' : ''}>Not affected</option>`]
        .concat(INCIDENT_COMPONENT_STATUSES.map((s) => `<option value="${s}"${s === cur ? ' selected' : ''}>${STATUS_LABELS[s]}</option>`))
        .join('');
      return `<div><label for="${prefix}-c-${esc(c.id)}">${esc(c.name)}</label><select id="${prefix}-c-${esc(c.id)}" name="comp_${esc(c.id)}">${opts}</select></div>`;
    })
    .join('')}</div></fieldset>`;
}

export function templatesPage(ctx) {
  const { db } = ctx;
  const templates = listTemplates(db);
  const usedBy = (id) => db.prepare('SELECT name FROM components WHERE template_id = ?').all(id).map((r) => r.name);
  const cards = templates
    .map((t) => {
      const summary = t.components.map((cs) => `${esc(getComponent(db, cs.component_id)?.name || cs.component_id)}: ${STATUS_LABELS[cs.status]}`).join(', ');
      const used = usedBy(t.id);
      return `<div class="card" data-template-id="${esc(t.id)}"><h3>${esc(t.name)}</h3>
  <p class="small muted">${summary || 'No components'}${used.length ? ` · automation template for ${esc(used.join(', '))}` : ''} · <a href="/admin/incidents/new?template=${esc(t.id)}">New incident from this template</a></p>
  <details><summary>Edit</summary><form method="post" action="/admin/templates/${esc(t.id)}">${templateFields(ctx, `t-${t.id}`, t)}
  <div class="actions"><button type="submit" class="primary">Save template</button></div></form></details>
  <form method="post" action="/admin/templates/${esc(t.id)}/delete" class="actions"><button type="submit" class="danger">Delete template</button></form>
</div>`;
    })
    .join('');
  const body = `<h1>Templates</h1>
<p class="small muted">Templates fill in a new incident's title, first message and component statuses. Responders pick them in the incident editor.</p>
<div class="card"><h2 style="margin-top:0">Add a template</h2><form method="post" action="/admin/templates">${templateFields(ctx, 'new-t', null)}
<div class="actions"><button type="submit" class="primary">Add template</button></div></form></div>
${cards || '<p class="muted">No templates yet.</p>'}`;
  return ctx.html(layout(ctx, { title: 'Templates', body, area: 'admin' }));
}

function readTemplate(ctx, existingId) {
  const { db, form } = ctx;
  const name = String(form.get('name') ?? '').trim().slice(0, 80);
  const title = String(form.get('title') ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw invalid('Enter a template name.');
  if (!title) throw invalid('Enter an incident title.');
  if ([...title].length > 200) throw invalid('The title can be at most 200 characters.');
  const message = checkMessage(form.get('message'));
  const clash = db.prepare('SELECT id FROM templates WHERE name = ? COLLATE NOCASE').get(name);
  if (clash && clash.id !== existingId) throw invalid(`A template called "${name}" already exists.`);
  const components = [];
  for (const c of listComponents(db, { includeHidden: false })) {
    const s = form.get(`comp_${c.id}`);
    if (!s) continue;
    if (!INCIDENT_COMPONENT_STATUSES.includes(s)) throw invalid(`Choose a valid status for ${c.name}.`);
    components.push({ component_id: c.id, status: s });
  }
  return { name, title, message, components };
}

export function createTemplate(ctx) {
  const { db, member, now } = ctx;
  try {
    const t = readTemplate(ctx, null);
    const id = newId('tpl');
    transaction(db, () => {
      db.prepare('INSERT INTO templates (id, name, title, message, components) VALUES (?, ?, ?, ?, ?)').run(id, t.name, t.title, t.message, JSON.stringify(t.components));
      writeEvent(db, { at: now, actor: member.id, type: 'template.created', data: { template_id: id, ...t } });
    });
    return ctx.ok(`Template "${t.name}" added.`, '/admin/templates');
  } catch (err) {
    return handleRuleError(ctx, err, '/admin/templates');
  }
}

export function updateTemplate(ctx, id) {
  const { db, member, now } = ctx;
  try {
    const before = db.prepare('SELECT * FROM templates WHERE id = ?').get(id);
    if (!before) throw notFound('That template does not exist.');
    const t = readTemplate(ctx, id);
    transaction(db, () => {
      db.prepare('UPDATE templates SET name = ?, title = ?, message = ?, components = ? WHERE id = ?').run(t.name, t.title, t.message, JSON.stringify(t.components), id);
      writeEvent(db, {
        at: now,
        actor: member.id,
        type: 'template.updated',
        data: { template_id: id, from: { name: before.name, title: before.title, message: before.message, components: parseJson(before.components, []) }, to: t },
      });
    });
    return ctx.ok(`Template "${t.name}" saved.`, '/admin/templates');
  } catch (err) {
    return handleRuleError(ctx, err, '/admin/templates');
  }
}

export function deleteTemplate(ctx, id) {
  const { db, member, now } = ctx;
  const t = db.prepare('SELECT * FROM templates WHERE id = ?').get(id);
  if (!t) return ctx.notFound('That template does not exist.');
  transaction(db, () => {
    db.prepare('UPDATE components SET template_id = NULL WHERE template_id = ?').run(id);
    db.prepare('DELETE FROM templates WHERE id = ?').run(id);
    writeEvent(db, { at: now, actor: member.id, type: 'template.deleted', data: { template_id: id, name: t.name, title: t.title, message: t.message } });
  });
  return ctx.ok(`Template "${t.name}" deleted.`, '/admin/templates');
}
