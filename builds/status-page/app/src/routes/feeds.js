// Section 12: /history.atom and /api/v1/status.json.
// R11: only published incidents, visible components and the company name; never drafts, team member
// names, subscriber data or notes.
import { esc, markdown } from '../html.js';
import { postmortemAt } from '../incidents.js';
import { listComponents, listGroups, listPublishedIncidents, listUpdates, incidentComponentIds, listMaintenances } from '../model.js';
import { overallStatus, bannerText, STATUS_LABELS, UPDATE_STATUS_LABELS, IMPACT_LABELS } from '../status.js';
import { formatDateTime, formatWindow, fromIso, toIso } from '../time.js';
import { MAINTENANCE_LABELS } from '../maintenance.js';

function send(ctx, status, contentType, body, extra = {}) {
  // Public data: cached for at most 30 seconds in production (section 3); never in development,
  // where the clock can be moved.
  ctx.res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': ctx.isDev ? 'no-store' : 'public, max-age=30',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  });
  ctx.res.end(ctx.req.method === 'HEAD' ? undefined : body);
}

const names = (ids, visibleById) => [...ids].filter((id) => visibleById.has(id)).map((id) => visibleById.get(id).name);

// When an incident last changed publicly: its latest update, or a later correction of an update's text (R5).
function incidentUpdatedAt(db, inc, updates) {
  let t = Math.max(...updates.map((u) => fromIso(u.published_at)), fromIso(inc.started_at) || 0);
  const corr = db
    .prepare("SELECT MAX(at) AS at FROM events WHERE type = 'incident.update_corrected' AND json_extract(data, '$.incident') = ?")
    .get(inc.number);
  if (corr && corr.at) t = Math.max(t, fromIso(corr.at));
  return t;
}

// When maintenance last changed: its latest event (scheduled, edited, started, completed, cancelled).
function maintenanceUpdatedAt(db, m) {
  const row = db.prepare("SELECT MAX(at) AS at FROM events WHERE type LIKE 'maintenance.%' AND type != 'maintenance.reminder_due' AND json_extract(data, '$.maintenance_id') = ?").get(m.id);
  if (row && row.at) return fromIso(row.at);
  if (m.status === 'completed') return fromIso(m.ends_at);
  return fromIso(m.starts_at);
}

const xml = (s) => esc(s);

export function historyAtom(ctx) {
  const { db, settings } = ctx;
  const tz = settings.time_zone;
  const base = ctx.baseUrl;
  const visibleById = new Map(listComponents(db, { includeHidden: false }).map((c) => [c.id, c]));
  const entries = [];

  for (const inc of listPublishedIncidents(db)) {
    const updates = listUpdates(db, inc.id);
    const affected = names(incidentComponentIds(updates), visibleById);
    const hasPostmortem = !!(inc.postmortem && inc.postmortem.trim());
    const pmAt = hasPostmortem ? postmortemAt(db, inc.number) : null;
    // A postmortem added or edited later bumps the entry's <updated> time, so feed readers see it.
    const updated = Math.max(incidentUpdatedAt(db, inc, updates), pmAt || 0);
    const url = `${base}/incidents/${inc.number}`;
    const html = [
      `<p><strong>${esc(inc.number)}</strong> · Impact: ${esc(IMPACT_LABELS[inc.impact])}${affected.length ? ` · Affected: ${esc(affected.join(', '))}` : ''}</p>`,
      ...updates.map(
        (u) =>
          `<p><strong>${esc(UPDATE_STATUS_LABELS[u.status])}</strong> (${esc(formatDateTime(fromIso(u.published_at), tz))}): ${esc(u.message)}</p>`,
      ),
      ...(hasPostmortem
        ? [`<h2>Postmortem</h2>`, pmAt ? `<p><em>Posted ${esc(formatDateTime(pmAt, tz))}</em></p>` : '', `<div class="postmortem">${markdown(inc.postmortem)}</div>`]
        : []),
      `<p>— ${esc(settings.company_name)}</p>`,
    ].join('\n');
    entries.push({
      id: url,
      url,
      title: `${UPDATE_STATUS_LABELS[inc.status]}: ${inc.title} (${inc.number})`,
      published: fromIso(inc.started_at),
      updated,
      category: 'incident',
      summary: (updates[0] ? `${UPDATE_STATUS_LABELS[updates[0].status]}: ${updates[0].message}` : inc.title) + (hasPostmortem ? ' Postmortem available.' : ''),
      html,
    });
  }

  for (const m of listMaintenances(db)) {
    const s = fromIso(m.starts_at);
    const e = fromIso(m.ends_at);
    const comps = names(m.components, visibleById);
    const url = m.status === 'completed' ? `${base}/history#${m.number}` : `${base}/#${m.number}`;
    const html = [
      `<p><strong>${esc(m.number)}</strong> · ${esc(MAINTENANCE_LABELS[m.status])} · ${esc(formatWindow(s, e, tz))}${comps.length ? ` · Affected: ${esc(comps.join(', '))}` : ''}</p>`,
      m.message ? `<p>${esc(m.message)}</p>` : '',
      `<p>— ${esc(settings.company_name)}</p>`,
    ].join('\n');
    entries.push({
      id: `${base}/history#${m.number}`,
      url,
      title: `${MAINTENANCE_LABELS[m.status]}: ${m.title} (${m.number})`,
      published: s,
      updated: maintenanceUpdatedAt(db, m),
      category: 'maintenance',
      summary: `${MAINTENANCE_LABELS[m.status]} maintenance, ${formatWindow(s, e, tz)}`,
      html,
    });
  }

  entries.sort((a, b) => b.updated - a.updated);
  const feedUpdated = entries.length ? Math.max(...entries.map((e) => e.updated)) : ctx.now;
  const body = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${xml(settings.page_name)}: incident history</title>
  <subtitle>Incidents and maintenance for ${xml(settings.company_name)}</subtitle>
  <id>${xml(base)}/history.atom</id>
  <link rel="self" type="application/atom+xml" href="${xml(base)}/history.atom"/>
  <link rel="alternate" type="text/html" href="${xml(base)}/history"/>
  <updated>${toIso(feedUpdated)}</updated>
  <author><name>${xml(settings.company_name)}</name></author>
${entries
  .map(
    (e) => `  <entry>
    <id>${xml(e.id)}</id>
    <title>${xml(e.title)}</title>
    <link rel="alternate" type="text/html" href="${xml(e.url)}"/>
    <published>${toIso(e.published)}</published>
    <updated>${toIso(e.updated)}</updated>
    <author><name>${xml(settings.company_name)}</name></author>
    <category term="${e.category}"/>
    <summary>${xml(e.summary)}</summary>
    <content type="html">${xml(e.html)}</content>
  </entry>`,
  )
  .join('\n')}
</feed>
`;
  return send(ctx, 200, 'application/atom+xml; charset=utf-8', body);
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

export function statusJson(ctx) {
  const { db, settings } = ctx;
  const base = ctx.baseUrl;
  const components = listComponents(db, { includeHidden: false });
  const visibleById = new Map(components.map((c) => [c.id, c]));
  const groups = new Map(listGroups(db).map((g) => [g.id, g.name]));
  const overall = overallStatus(components);
  const open = listPublishedIncidents(db).filter((i) => i.status !== 'resolved');
  const data = {
    page: { name: settings.page_name, url: `${base}/`, time_zone: settings.time_zone, updated_at: toIso(ctx.now) },
    overall_status: overall,
    banner: bannerText(overall),
    components: components.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description || null,
      group: c.group_id ? groups.get(c.group_id) || null : null,
      status: c.status,
      status_label: STATUS_LABELS[c.status],
    })),
    open_incidents: open.map((inc) => {
      const updates = listUpdates(db, inc.id);
      const latest = updates[0];
      return {
        number: inc.number,
        title: inc.title,
        status: inc.status,
        impact: inc.impact,
        started_at: inc.started_at,
        url: `${base}/incidents/${inc.number}`,
        components: names(incidentComponentIds(updates), visibleById),
        latest_update: latest ? { status: latest.status, message: latest.message, published_at: latest.published_at } : null,
      };
    }),
    upcoming_maintenance: listMaintenances(db, ['scheduled', 'in_progress']).map((m) => ({
      number: m.number,
      title: m.title,
      status: m.status,
      starts_at: m.starts_at,
      ends_at: m.ends_at,
      message: m.message || null,
      components: names(m.components, visibleById),
      url: `${base}/#${m.number}`,
    })),
  };
  return send(ctx, 200, 'application/json; charset=utf-8', JSON.stringify(data, null, 2), CORS);
}

export function statusJsonOptions(ctx) {
  ctx.res.writeHead(204, { ...CORS, 'Cache-Control': 'no-store' });
  ctx.res.end();
}
