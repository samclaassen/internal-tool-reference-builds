// R10: the automation webhook (POST /api/automation/<component_id>) and the Automation screen (admins).
import { esc } from '../html.js';
import { layout } from '../views/layout.js';
import { listComponents, listGroups } from '../model.js';
import { STATUS_LABELS } from '../status.js';
import { formatDateTime, fromIso } from '../time.js';
import { RuleError } from '../rules.js';
import {
  AUTOMATION_STATUSES,
  handleReport,
  lastReport,
  automationIncident,
  automationPath,
  saveAutomationSettings,
  regenerateToken,
} from '../automation.js';
import { handleRuleError } from './incidents.js';

// ---------- Webhook ----------
function json(ctx, status, obj) {
  ctx.res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  ctx.res.end(JSON.stringify(obj));
}

export function webhook(ctx, componentId) {
  const token = ctx.req.headers['x-status-token'];
  let body = null;
  let parseError = null;
  try {
    body = JSON.parse(ctx.rawBody || '');
  } catch {
    parseError = 'The body must be JSON, for example {"status": "major_outage"}.';
  }
  const status = body && typeof body === 'object' && !Array.isArray(body) ? body.status : undefined;
  try {
    // The token is checked before the body, so a wrong token always gets 401 and changes nothing.
    const result = handleReport(ctx.db, {
      componentId,
      token: typeof token === 'string' ? token : '',
      status: parseError ? undefined : typeof status === 'string' ? status.trim() : status,
      now: ctx.now,
    });
    return json(ctx, 200, result);
  } catch (err) {
    if (!(err instanceof RuleError)) throw err;
    if (err.httpStatus) return json(ctx, err.httpStatus, { ok: false, error: err.message });
    if (err.kind === 'not_found') return json(ctx, 404, { ok: false, error: err.message });
    if (err.kind === 'invalid') return json(ctx, 400, { ok: false, error: parseError || err.message, allowed_statuses: AUTOMATION_STATUSES });
    return json(ctx, 409, { ok: false, error: err.message });
  }
}

// ---------- Automation screen (screen 7) ----------
export function automationPage(ctx) {
  const { db, settings } = ctx;
  const tz = settings.time_zone;
  const base = ctx.baseUrl;
  const groups = new Map(listGroups(db).map((g) => [g.id, g.name]));
  const templates = db.prepare('SELECT id, name FROM templates ORDER BY name').all();
  const comps = listComponents(db);

  const cards = comps
    .map((c) => {
      const url = `${base}${automationPath(c.id)}`;
      const last = lastReport(db, c.id);
      const inc = automationIncident(db, c.id);
      const tplOptions = [`<option value=""${!c.template_id ? ' selected' : ''}>No template (a generic title and message)</option>`]
        .concat(templates.map((t) => `<option value="${esc(t.id)}"${t.id === c.template_id ? ' selected' : ''}>${esc(t.name)}</option>`))
        .join('');
      const curl = `curl -X POST '${url}' \\\n  -H 'X-Status-Token: ${c.automation_token}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"status": "major_outage"}'`;
      return `<section class="card automation-component" id="automation-${esc(c.id)}" data-component-id="${esc(c.id)}" data-auto-publish="${c.auto_publish ? 'on' : 'off'}">
  <h2 style="margin-top:0">${esc(c.name)} <span class="small muted">${esc(groups.get(c.group_id) || 'No group')}</span>${c.hidden ? ' <span class="pill">Hidden: webhook paused (409)</span>' : ''}</h2>
  <p class="small">Public status: <span class="status-text s-${c.status}">${STATUS_LABELS[c.status]}</span> · Last report: ${
        last ? `<strong class="last-report">${esc(STATUS_LABELS[last.status] || last.status)}</strong> at ${esc(formatDateTime(fromIso(last.at), tz))}` : '<span class="last-report muted">none yet (operational is assumed)</span>'
      }${inc ? ` · Incident from automation: <a href="/admin/incidents/${esc(inc.number)}">${esc(inc.number)}</a> (${inc.status === 'draft' ? 'draft, not public' : esc(inc.status)})` : ''}</p>
  <label for="url-${esc(c.id)}">Automation URL</label>
  <input id="url-${esc(c.id)}" type="text" readonly value="${esc(url)}" onclick="this.select()">
  <p class="small"><code class="automation-url">${esc(url)}</code></p>
  <label for="token-${esc(c.id)}">Token (send as the <code>X-Status-Token</code> header)</label>
  <input id="token-${esc(c.id)}" type="text" readonly value="${esc(c.automation_token)}" onclick="this.select()">
  <p class="small"><code class="automation-token">${esc(c.automation_token)}</code></p>
  <details class="small"><summary>Example request</summary><pre class="automation-curl">${esc(curl)}</pre></details>
  <form method="post" action="/admin/automation/${esc(c.id)}" class="row">
    <div><label for="tpl-${esc(c.id)}">Template for incidents opened by automation</label><select id="tpl-${esc(c.id)}" name="template_id">${tplOptions}</select></div>
    <div><label class="inline"><input type="checkbox" name="auto_publish" value="1"${c.auto_publish ? ' checked' : ''}> Auto-publish</label>
      <span class="small muted">${c.auto_publish ? 'On: problems are published at once and "operational" resolves the incident.' : 'Off: problems create a draft and email the team; the public page does not change.'}</span></div>
    <div style="flex:0 0 auto"><button type="submit">Save automation for ${esc(c.name)}</button></div>
  </form>
  <form method="post" action="/admin/automation/${esc(c.id)}/token" class="actions">
    <button type="submit" class="danger">Regenerate token</button> <span class="small muted">The old token stops working at once.</span>
  </form>
</section>`;
    })
    .join('');

  const body = `<h1>Automation</h1>
<div class="card small">
  <p style="margin-top:0">Point your monitoring tool at a component's URL. Send <code>POST</code> with the header <code>X-Status-Token: &lt;token&gt;</code> and a JSON body
  <code>{"status": "..."}</code> using one of: ${AUTOMATION_STATUSES.map((s) => `<code>${s}</code>`).join(', ')}.</p>
  <ul>
    <li>A wrong or missing token gets <strong>401</strong> and changes nothing. A status equal to the last one reported is ignored.</li>
    <li><strong>Auto-publish off</strong> (the default): a problem creates one draft incident from the component's template and emails the team. The public page does not change. A later <code>operational</code> emails the team that the monitor reports recovery and leaves the draft for a person to publish or delete.</li>
    <li><strong>Auto-publish on</strong>: a problem sets the status and publishes the incident (subscribers are emailed); <code>operational</code> resolves the incident automation opened.</li>
  </ul>
  <p class="muted" style="margin-bottom:0">Tokens are secrets: only admins can see this screen. They never appear on the public page, the feed or the JSON API.</p>
</div>
${cards || '<p class="muted">No components yet.</p>'}`;
  return ctx.html(layout(ctx, { title: 'Automation', body, area: 'admin' }));
}

export function saveSettingsAction(ctx, id) {
  try {
    const changed = saveAutomationSettings(ctx.db, id, {
      member: ctx.member,
      now: ctx.now,
      autoPublish: ctx.form.get('auto_publish') === '1' || ctx.form.get('auto_publish') === 'on',
      templateId: ctx.form.get('template_id') || null,
    });
    const c = ctx.db.prepare('SELECT name, auto_publish FROM components WHERE id = ?').get(id);
    return ctx.ok(
      changed ? `Automation for ${c.name} saved: auto-publish ${c.auto_publish ? 'on' : 'off'}.` : `Nothing changed for ${c.name}.`,
      `/admin/automation#automation-${id}`,
    );
  } catch (err) {
    return handleRuleError(ctx, err, '/admin/automation');
  }
}

export function regenerateTokenAction(ctx, id) {
  try {
    const c = regenerateToken(ctx.db, id, { member: ctx.member, now: ctx.now });
    return ctx.ok(`New token for ${c.name}. The old one no longer works.`, `/admin/automation#automation-${id}`);
  } catch (err) {
    return handleRuleError(ctx, err, '/admin/automation');
  }
}
