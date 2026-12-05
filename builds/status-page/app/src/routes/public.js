// Public screens 1 to 3: Status page, Incident page, History. Server-rendered; no JavaScript needed.
// R11: only published incidents, visible components and the company name are ever shown here.
import { esc, markdown } from '../html.js';
import { layout, timeEl } from '../views/layout.js';
import { postmortemAt } from '../incidents.js';
import {
  listComponents,
  listGroups,
  componentTimeline,
  incidentsForBars,
  listPublishedIncidents,
  listUpdates,
  incidentComponentIds,
  listMaintenances,
  getIncidentByNumber,
} from '../model.js';
import {
  overallStatus,
  bannerText,
  componentHistory,
  STATUS_LABELS,
  UPDATE_STATUS_LABELS,
  IMPACT_LABELS,
  worstStatus,
} from '../status.js';
import {
  formatDate,
  formatDateTime,
  formatTime,
  formatMonth,
  formatDuration,
  monthKey,
  zonedParts,
  zonedToUtc,
  dateKey,
  fromIso,
} from '../time.js';

// "Fri, Nov 6, 2026, 02:00 CST to 03:00 CST" (end date repeated only when it differs).
function rangeEl(s, e, tz) {
  const same = dateKey(s, tz) === dateKey(e, tz);
  return `${timeEl(s, tz, 'datetime', formatDateTime(s, tz))} to ${same ? timeEl(e, tz, 'time', formatTime(e, tz)) : timeEl(e, tz, 'datetime', formatDateTime(e, tz))}`;
}

const statusSpan = (s) => `<span class="status-text s-${s}" data-status="${s}">${STATUS_LABELS[s]}</span>`;

function componentNames(ids, visibleById) {
  return [...ids].filter((id) => visibleById.has(id)).map((id) => visibleById.get(id).name);
}

function renderBars(component, history, tz) {
  const bars = history.bars
    .map((b) => {
      const label = b.status ? STATUS_LABELS[b.status] : 'No data';
      const dateText = formatDate(b.dayStart, tz);
      const incText = b.incidents.map((i) => `${i.number} ${i.title}`).join('; ');
      const tipLines = [`<strong>${esc(dateText)}</strong>`, esc(label), ...b.incidents.map((i) => `${esc(i.number)}: ${esc(i.title)}`)];
      const title = [dateText, label, incText].filter(Boolean).join(' · ');
      const attrs = `class="bar s-${b.status || 'none'}" data-date="${b.date}" data-status="${b.status || 'none'}" title="${esc(title)}" aria-label="${esc(title)}"`;
      const tip = `<span class="tip">${tipLines.join('<br>')}</span>`;
      if (b.incidents.length) {
        return `<a ${attrs} href="/incidents/${esc(b.incidents[0].number)}" data-incidents="${esc(b.incidents.map((i) => i.number).join(' '))}">${tip}</a>`;
      }
      return `<span ${attrs}></span>`;
    })
    .join('');
  const withIncidents = history.bars.filter((b) => b.incidents.length);
  const list = withIncidents.length
    ? `<details class="component-incidents"><summary>Incidents in the last 90 days (${withIncidents.reduce((n, b) => n + b.incidents.length, 0)})</summary><ul>${withIncidents
        .map((b) =>
          b.incidents
            .map(
              (i) =>
                `<li>${esc(formatDate(b.dayStart, tz))}: <span class="status-text s-${b.status}">${STATUS_LABELS[b.status]}</span> · <a href="/incidents/${esc(i.number)}">${esc(i.number)} ${esc(i.title)}</a></li>`,
            )
            .join(''),
        )
        .join('')}</ul></details>`
    : '';
  return `<div class="bars" role="img" aria-label="${esc(component.name)}: status for each of the last 90 days">${bars}</div>
  <div class="bars-legend"><span>90 days ago</span><span class="uptime" data-uptime="${history.uptime.text}">${history.uptime.text} uptime</span><span>Today</span></div>${list}`;
}

function renderComponent(c, ctx, incidents) {
  const tz = ctx.settings.time_zone;
  const history = componentHistory({
    componentId: c.id,
    createdAt: Date.parse(c.created_at),
    timeline: componentTimeline(ctx.db, c.id),
    incidents,
    now: ctx.now,
    tz,
  });
  return `<div class="component" id="component-${esc(c.id)}" data-component="${esc(c.name)}" data-status="${c.status}">
  <div class="component-head"><span class="component-name">${esc(c.name)}</span>${statusSpan(c.status)}</div>
  ${c.description ? `<p class="component-desc">${esc(c.description)}</p>` : ''}
  ${renderBars(c, history, tz)}
</div>`;
}

function renderUpdates(updates, ctx) {
  const tz = ctx.settings.time_zone;
  return `<ol class="updates">${updates
    .map((u) => {
      const at = fromIso(u.published_at);
      return `<li class="update" data-status="${u.status}">
  <h3 class="update-status">${UPDATE_STATUS_LABELS[u.status]}</h3>
  <p class="update-message">${esc(u.message)}</p>
  <p class="update-meta">${timeEl(at, tz, 'datetime', formatDateTime(at, tz))} · ${esc(ctx.settings.company_name)}</p>
</li>`;
    })
    .join('')}</ol>`;
}

function renderMaintenanceCard(m, ctx, visibleById) {
  const tz = ctx.settings.time_zone;
  const s = fromIso(m.starts_at);
  const e = fromIso(m.ends_at);
  const names = componentNames(m.components, visibleById);
  const label = { scheduled: 'Scheduled', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' }[m.status];
  return `<article class="card maintenance" id="${esc(m.number)}" data-number="${esc(m.number)}" data-status="${m.status}">
  <h3>${esc(m.title)} <span class="pill">${label}</span></h3>
  <p class="small"><strong>When:</strong> ${rangeEl(s, e, tz)}</p>
  ${names.length ? `<p class="small"><strong>Affects:</strong> ${esc(names.join(', '))}</p>` : ''}
  ${m.message ? `<p>${esc(m.message)}</p>` : ''}
</article>`;
}

function supportFooter(ctx) {
  const s = ctx.settings;
  return `<p class="muted small" style="margin-top:32px">${
    s.support_url ? `Need help? <a href="${esc(s.support_url)}">Contact ${esc(s.company_name)} support</a>. ` : ''
  }Times are shown with their time zone.</p>`;
}

export function statusPage(ctx) {
  const { db, settings, now } = ctx;
  const tz = settings.time_zone;
  const components = listComponents(db, { includeHidden: false });
  const visibleById = new Map(components.map((c) => [c.id, c]));
  const groups = listGroups(db);
  const overall = overallStatus(components);
  const barIncidents = incidentsForBars(db);

  const open = listPublishedIncidents(db).filter((i) => i.status !== 'resolved');
  const openHtml = open.length
    ? `<section class="open-incidents" aria-labelledby="open-incidents-h"><h2 id="open-incidents-h">Open incidents</h2>${open
        .map((inc) => {
          const updates = listUpdates(db, inc.id);
          const latest = updates[0];
          const names = componentNames(incidentComponentIds(updates), visibleById);
          const at = latest ? fromIso(latest.published_at) : fromIso(inc.started_at);
          return `<article class="card incident" data-number="${esc(inc.number)}" data-status="${inc.status}">
  <h3><a href="/incidents/${esc(inc.number)}">${esc(inc.title)}</a> <span class="pill">${UPDATE_STATUS_LABELS[inc.status]}</span></h3>
  ${names.length ? `<p class="small"><strong>Affects:</strong> ${esc(names.join(', '))}</p>` : ''}
  ${latest ? `<p><strong>${UPDATE_STATUS_LABELS[latest.status]}</strong> – ${esc(latest.message)}</p>` : ''}
  <p class="update-meta">${timeEl(at, tz, 'datetime', formatDateTime(at, tz))} · ${esc(settings.company_name)}</p>
</article>`;
        })
        .join('')}</section>`
    : '';

  const upcoming = listMaintenances(db, ['scheduled', 'in_progress']);
  const upcomingHtml = upcoming.length
    ? `<section class="upcoming-maintenance" aria-labelledby="upcoming-h"><h2 id="upcoming-h">Upcoming maintenance</h2>${upcoming
        .map((m) => renderMaintenanceCard(m, ctx, visibleById))
        .join('')}</section>`
    : '';

  const ungrouped = components.filter((c) => !c.group_id);
  const sections = [];
  if (ungrouped.length) {
    sections.push(`<section class="group" data-group=""><h2><span>Components</span></h2>${ungrouped
      .map((c) => renderComponent(c, ctx, barIncidents))
      .join('')}</section>`);
  }
  for (const g of groups) {
    const members = components.filter((c) => c.group_id === g.id);
    if (!members.length) continue;
    const gs = worstStatus(members.map((c) => c.status));
    sections.push(`<section class="group" data-group="${esc(g.name)}" id="group-${esc(g.id)}"><h2><span class="group-name">${esc(g.name)}</span>${statusSpan(gs)}</h2>${members
      .map((c) => renderComponent(c, ctx, barIncidents))
      .join('')}</section>`);
  }

  const body = `
<section class="banner s-${overall}" id="overall-status" data-status="${overall}">
  <h1>${bannerText(overall)}</h1>
  <p>As of ${timeEl(now, tz, 'datetime', formatDateTime(now, tz))}</p>
</section>
${openHtml}
${upcomingHtml}
<section class="components" aria-label="Components">
<h2>Components <span class="muted small">· uptime over the last 90 days</span></h2>
${sections.join('\n') || '<p class="muted">No components yet.</p>'}
</section>
<section class="card subscribe-cta" id="subscribe" aria-labelledby="subscribe-h">
  <h2 id="subscribe-h" style="margin-top:0">Subscribe to updates</h2>
  <p>Get an email when we post an incident or maintenance for the parts of ${esc(settings.company_name)} you use.</p>
  <form method="get" action="/subscribe" class="row">
    <div><label for="cta-email">Email address</label><input id="cta-email" type="email" name="email" autocomplete="email" placeholder="you@example.com"></div>
    <div style="flex:0 0 auto"><button type="submit" class="primary">Subscribe</button></div>
  </form>
  <p class="small muted">You'll choose components next. Also available: <a href="/history.atom">Atom feed</a> · <a href="/api/v1/status.json">JSON status API</a></p>
</section>
<p><a href="/history">View incident history</a></p>
${supportFooter(ctx)}`;
  return ctx.html(layout(ctx, { title: '', body }));
}

// Phase 4: the postmortem, below the updates, when there is one.
function postmortemSection(ctx, inc) {
  if (!inc.postmortem || !inc.postmortem.trim()) return '';
  const tz = ctx.settings.time_zone;
  const at = postmortemAt(ctx.db, inc.number);
  return `<section class="postmortem card" id="postmortem" aria-labelledby="postmortem-h"><h2 id="postmortem-h" style="margin-top:0">Postmortem</h2>
${at ? `<p class="small muted">Posted ${timeEl(at, tz, 'datetime', formatDateTime(at, tz))} by ${esc(ctx.settings.company_name)}</p>` : ''}
<div class="postmortem-body">${markdown(inc.postmortem)}</div></section>`;
}

export function incidentPage(ctx, number) {
  const { db, settings } = ctx;
  const tz = settings.time_zone;
  const inc = getIncidentByNumber(db, number);
  if (!inc || inc.status === 'draft') return ctx.notFound('That incident does not exist.');
  const components = listComponents(db, { includeHidden: false });
  const visibleById = new Map(components.map((c) => [c.id, c]));
  const updates = listUpdates(db, inc.id);
  const names = componentNames(incidentComponentIds(updates), visibleById);
  const started = fromIso(inc.started_at);
  const resolved = fromIso(inc.resolved_at);
  const body = `
<article class="incident-page" data-number="${esc(inc.number)}" data-status="${inc.status}">
  <p class="small"><a href="/history">← Incident history</a></p>
  <h1>${esc(inc.title)}</h1>
  <p class="muted"><span class="incident-number">${esc(inc.number)}</span> · <span class="pill">${UPDATE_STATUS_LABELS[inc.status]}</span> · Impact: ${IMPACT_LABELS[inc.impact]}</p>
  <div class="card">
    <p><strong>Affected components:</strong> <span class="affected-components">${names.length ? esc(names.join(', ')) : 'None listed'}</span></p>
    <p class="small">Started ${timeEl(started, tz, 'datetime', formatDateTime(started, tz))}${
      resolved
        ? ` · Resolved ${timeEl(resolved, tz, 'datetime', formatDateTime(resolved, tz))} · Lasted ${formatDuration(resolved - started)}`
        : ''
    }</p>
  </div>
  <h2>Updates</h2>
  ${renderUpdates(updates, ctx)}
  ${postmortemSection(ctx, inc)}
</article>
${supportFooter(ctx)}`;
  return ctx.html(layout(ctx, { title: `${inc.number} ${inc.title}`, body }));
}

export function historyPage(ctx) {
  const { db, settings, now } = ctx;
  const tz = settings.time_zone;
  const components = listComponents(db, { includeHidden: false });
  const visibleById = new Map(components.map((c) => [c.id, c]));

  const items = [];
  for (const inc of listPublishedIncidents(db)) {
    items.push({ type: 'incident', at: fromIso(inc.started_at), inc });
  }
  for (const m of listMaintenances(db, ['completed'])) {
    items.push({ type: 'maintenance', at: fromIso(m.starts_at), m });
  }
  items.sort((a, b) => b.at - a.at);

  // Every month from the current one back to the oldest entry, newest first.
  const months = [];
  const nowP = zonedParts(now, tz);
  const oldest = items.length ? Math.min(...items.map((i) => i.at)) : now;
  const oldestKey = monthKey(oldest, tz);
  for (let i = 0; i < 240; i++) {
    const monthStart = zonedToUtc(nowP.year, nowP.month - i, 1, 0, 0, tz);
    const key = monthKey(monthStart, tz);
    months.push({ key, start: monthStart });
    if (key <= oldestKey) break;
  }

  const monthHtml = months
    .map(({ key, start }) => {
      const inMonth = items.filter((i) => monthKey(i.at, tz) === key);
      const content = inMonth.length
        ? inMonth
            .map((item) => {
              if (item.type === 'incident') {
                const inc = item.inc;
                const updates = listUpdates(db, inc.id);
                const names = componentNames(incidentComponentIds(updates), visibleById);
                const s = fromIso(inc.started_at);
                const r = fromIso(inc.resolved_at);
                return `<article class="history-item incident" data-number="${esc(inc.number)}">
  <h3><a href="/incidents/${esc(inc.number)}">${esc(inc.number)} · ${esc(inc.title)}</a> <span class="pill">${UPDATE_STATUS_LABELS[inc.status]}</span></h3>
  <p class="small muted">${r ? rangeEl(s, r, tz) : `Started ${timeEl(s, tz, 'datetime', formatDateTime(s, tz))}`} · Impact: ${IMPACT_LABELS[inc.impact]}${names.length ? ` · Affected: ${esc(names.join(', '))}` : ''}</p>
  ${renderUpdates(updates, ctx)}
  ${inc.postmortem && inc.postmortem.trim() ? `<p class="small"><a href="/incidents/${esc(inc.number)}#postmortem" class="postmortem-link">Read the postmortem</a></p>` : ''}
</article>`;
              }
              const m = item.m;
              const s = fromIso(m.starts_at);
              const e = fromIso(m.ends_at);
              const names = componentNames(m.components, visibleById);
              return `<article class="history-item maintenance" id="${esc(m.number)}" data-number="${esc(m.number)}">
  <h3>${esc(m.number)} · ${esc(m.title)} <span class="pill">Completed maintenance</span></h3>
  <p class="small muted">${rangeEl(s, e, tz)}${names.length ? ` · Affected: ${esc(names.join(', '))}` : ''}</p>
  ${m.message ? `<p>${esc(m.message)}</p>` : ''}
</article>`;
            })
            .join('')
        : '<p class="muted">No incidents reported this month.</p>';
      return `<section class="month" data-month="${key}"><h2>${esc(formatMonth(start, tz))}</h2>${content}</section>`;
    })
    .join('');

  const upcoming = listMaintenances(db, ['scheduled', 'in_progress']);
  const upcomingHtml = upcoming.length
    ? `<section class="upcoming-maintenance" aria-labelledby="upcoming-h"><h2 id="upcoming-h">Upcoming maintenance</h2>${upcoming
        .map((m) => renderMaintenanceCard(m, ctx, visibleById))
        .join('')}</section>`
    : '';

  const body = `<h1>Incident history</h1>
<p class="muted">Incidents and completed maintenance by month, newest first. <a href="/history.atom">Atom feed</a></p>
${upcomingHtml}
${monthHtml}
${supportFooter(ctx)}`;
  return ctx.html(layout(ctx, { title: 'History', body }));
}
