// Phase 4 screens: the public client progress page and its "not active" page (section 12),
// the Client link panel on the project page, and Handoffs (section 10, screen 5).

import { html, raw } from './html.js';
import { dateInZone, diffDays, formatDateTime, formatShortDate } from './dates.js';
import { STAGES, STAGE_LABEL, TASK_STAGES, stageIndex } from './projects.js';
import { LIVE_LINK_DAYS } from './clientLink.js';

const nameOf = (people, id) => (id ? people.get(id)?.name ?? 'Unknown' : 'System');

// ------------------------------------------------------------------ public pages (no team layout)

const PUBLIC_CSS = `
* { box-sizing: border-box; }
body { margin:0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color:#1d2433; background:#f6f7f9; }
main { max-width:760px; margin:0 auto; padding:20px 16px 40px; }
.company { font-weight:700; color:#5b6475; margin:0 0 4px; letter-spacing:.02em; }
h1 { font-size:24px; margin:0 0 14px; }
h2 { font-size:18px; margin:22px 0 8px; }
.card { background:#fff; border:1px solid #d9dde5; border-radius:8px; padding:14px 16px; margin:12px 0; }
ol.tracker { list-style:none; display:grid; grid-template-columns:repeat(4, 1fr); gap:6px; padding:0; margin:0 0 10px; }
ol.tracker li { border:1px solid #d9dde5; border-radius:6px; padding:6px 8px; background:#f7f8fa; }
ol.tracker li.stage-done { background:#e8f6ec; border-color:#b6e0c2; }
ol.tracker li.stage-current { background:#eef4ff; border:2px solid #1f5fbf; }
ol.tracker small { display:block; color:#5b6475; }
.paused { display:inline-block; background:#fff4d6; border:1px solid #e7c96b; color:#7a5a00; border-radius:10px; padding:1px 10px; font-weight:600; }
.count { font-weight:600; }
ul.tasks { list-style:none; padding:0; margin:0; }
ul.tasks li { border-bottom:1px solid #d9dde5; padding:9px 0; display:flex; flex-wrap:wrap; gap:2px 12px; justify-content:space-between; }
ul.tasks li:last-child { border-bottom:0; }
.meta { color:#5b6475; font-size:14px; }
.state { font-size:14px; font-weight:600; white-space:nowrap; }
.state.done { color:#16692f; }
.state.skipped { color:#5b6475; }
@media (max-width: 560px) { ol.tracker { grid-template-columns:repeat(2, 1fr); } }
`;

function publicShell(title, body) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
<style>${raw(PUBLIC_CSS)}</style>
</head>
<body>
<main id="main">
${body}
</main>
</body>
</html>`.toString();
}

/** The one page every unknown, revoked, cancelled or expired link gets. */
export function notActivePage(companyName) {
  const who = companyName || 'your';
  return publicShell('Link not active', html`<div class="card" id="not-active">
    <h1>This link is not active.</h1>
    <p>Ask your ${who} contact for a new one.</p>
  </div>`);
}

function taskState(t, today) {
  if (t.status === 'done') return html`<span class="state done">Done ${formatShortDate(t.done_on, today)}</span>`;
  if (t.status === 'skipped') return html`<span class="state skipped">Not needed</span>`;
  return html`<span class="state">Due ${formatShortDate(t.due_date, today)}</span>`;
}

/** view: the object from clientLink.publicView(). Uses nothing else. */
export function publicProgressPage(view) {
  const cur = stageIndex(view.stage);
  const title = `${view.client_name} · ${view.project_name}`;
  return publicShell(`${title} · ${view.company_name}`, html`
  <p class="company" id="company">${view.company_name}</p>
  <h1 id="project-title">${title}</h1>
  <section class="card" aria-label="Progress">
    <ol class="tracker" aria-label="Stages">
      ${STAGES.map((s) => {
        const i = stageIndex(s);
        const state = i < cur ? 'done' : i === cur ? 'current' : 'todo';
        const note = s === 'live' && view.stage === 'live' ? `Live since ${formatShortDate(view.live_on, view.today)}`
          : state === 'done' ? 'Done' : state === 'current' ? 'Current stage' : '';
        return html`<li class="stage-${state}" data-stage="${s}" ${state === 'current' ? raw('aria-current="step"') : ''}><strong>${STAGE_LABEL[s]}</strong>${note ? html`<small>${note}</small>` : ''}</li>`;
      })}
    </ol>
    ${view.stage === 'live' ? html`<p id="live-since"><strong>Live since ${formatShortDate(view.live_on, view.today)}</strong></p>` : ''}
    ${view.paused ? html`<p><span class="paused" id="paused">Paused</span></p>` : ''}
    <p class="count" id="done-count">${view.closed} of ${view.shown} done</p>
  </section>
  ${TASK_STAGES.map((s) => {
    const list = view.tasks.filter((t) => t.stage === s);
    if (!list.length) return '';
    return html`<section class="card" id="stage-${s}">
      <h2 style="margin-top:0">${STAGE_LABEL[s]}</h2>
      <ul class="tasks">${list.map((t) => html`<li class="task">
        <span><strong class="title">${t.title}</strong> <span class="meta">· ${t.owner_first_name}</span></span>
        ${taskState(t, view.today)}
      </li>`)}</ul>
    </section>`;
  })}`);
}

// ------------------------------------------------------------------ Client link panel (project page)

/**
 * state: { link, block } from clientLink.linkPanelState(); url: the full public URL of the active
 * link (only passed to people who can manage it); canManage: project owner or admin.
 */
export function linkPanel({ project, state, url, manage, createRefusal, people, tz }) {
  const { link, block } = state;
  const stopped = block === 'cancelled'
    ? 'This project is cancelled, so its client link no longer works.'
    : block === 'expired'
      ? `This project went live more than ${LIVE_LINK_DAYS} days ago, so its client link no longer works.`
      : null;
  const facts = link ? html`<p class="task-meta" id="link-facts">Created ${formatDateTime(link.created_at, tz)} by ${nameOf(people, link.created_by_id)} ·
      <span id="link-last-viewed">${link.last_viewed_at ? html`Last viewed ${formatDateTime(link.last_viewed_at, tz)}` : 'Not viewed yet'}</span></p>` : '';
  return html`<section class="card" id="client-link">
    <h2 style="margin-top:0">Client link</h2>
    <p class="muted">A read-only progress page the client can open without signing in. It shows tasks shared with the client, never Internal tasks, comments or reasons.</p>
    ${stopped ? html`<p class="note" id="link-stopped">${stopped}</p>` : ''}
    ${link ? html`
      ${manage && !stopped ? html`<div class="row">
        <div style="flex:3 1 300px"><label for="link-url">Link</label><input type="text" id="link-url" value="${url}" readonly onfocus="this.select()"></div>
        <div><button type="button" id="link-copy" onclick="(function(b){var i=document.getElementById('link-url');i.select();var done=function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy link'},2000)};if(navigator.clipboard){navigator.clipboard.writeText(i.value).then(done,function(){document.execCommand('copy');done()})}else{document.execCommand('copy');done()}})(this)">Copy link</button></div>
      </div>` : ''}
      ${!manage && !stopped ? html`<p id="link-active">The client link is active.</p>` : ''}
      ${facts}
      ${manage && !block ? html`<div class="actions">
        <form method="post" action="/projects/${project.id}/link/replace" class="inline" onsubmit="return confirm('Replace the link? The old link stops working at once.')"><button>Replace link</button></form>
        <form method="post" action="/projects/${project.id}/link/revoke" class="inline" onsubmit="return confirm('Revoke the link? It stops working at once.')"><button class="danger">Revoke link</button></form>
      </div>` : ''}
      ${manage && block === 'expired' ? html`<form method="post" action="/projects/${project.id}/link/revoke" class="inline"><button class="danger">Revoke link</button></form>` : ''}
    ` : html`
      <p id="link-none">${stopped ? '' : 'No client link yet.'}</p>
      ${manage && !createRefusal ? html`<form method="post" action="/projects/${project.id}/link"><button class="primary" id="link-create">Create client link</button></form>` : ''}
    `}
  </section>`;
}

/** Activity-log text for the Phase 4 events. */
export function describeLinkEvent(e, actor) {
  if (e.type === 'link_created') {
    return e.data && e.data.replaced_link_id
      ? `${actor} replaced the client link; the old link no longer works.`
      : `${actor} created a client link.`;
  }
  if (e.type === 'link_revoked') return `${actor} revoked the client link.`;
  return null;
}

// ------------------------------------------------------------------ 5. Handoffs

export const HANDOFF_RANGES = [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['all', 'All']];

function ago(days) {
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

/** rows: handoffs joined with their project, newest first. */
export function handoffsPage({ rows, range, total, people, today, tz }) {
  const rangeLabel = HANDOFF_RANGES.find(([k]) => k === range)?.[1] ?? 'All';
  return html`
  <h1>Handoffs</h1>
  <form method="get" action="/handoffs" class="card filters">
    <div class="row">
      <div style="flex:0 1 240px"><label for="hf-range">Show</label><select id="hf-range" name="range" onchange="this.form.submit()">
        ${HANDOFF_RANGES.map(([k, v]) => html`<option value="${k}" ${k === range ? raw('selected') : ''}>${v}</option>`)}
      </select></div>
      <div><noscript><button>Apply</button></noscript></div>
    </div>
  </form>
  ${total === 0 ? html`<p class="card" id="handoffs-empty">No handoffs yet.</p>`
    : rows.length === 0 ? html`<p class="card" id="handoffs-empty">No handoffs in the ${rangeLabel.toLowerCase()}.</p>`
      : html`<ol class="task-list card handoff-list" id="handoffs">
      ${rows.map((h) => {
        const d = diffDays(today, dateInZone(new Date(h.created_at), tz));
        return html`<li class="handoff" data-project="${h.client_name} · ${h.project_name}" data-from="${h.from_stage}" data-to="${h.to_stage}">
          <div class="task-meta"><time datetime="${h.created_at}">${formatDateTime(h.created_at, tz)}</time> · ${ago(d)}</div>
          <div><strong><a href="/projects/${h.project_id}">${h.client_name} · ${h.project_name}</a></strong>${h.project_status === 'cancelled' ? html` <span class="tag inactive">Cancelled</span>` : ''}</div>
          <div class="ho-stages">${STAGE_LABEL[h.from_stage]} → ${STAGE_LABEL[h.to_stage]}</div>
          <div class="ho-owners">Owner: ${nameOf(people, h.from_owner_id)} → ${nameOf(people, h.to_owner_id)}</div>
          <div class="task-meta ho-by">Handed off by ${nameOf(people, h.by_id)}</div>
          ${h.note ? html`<div class="comment-text ho-note">Note: ${h.note}</div>` : ''}
          <div><a href="/projects/${h.project_id}" class="small-text">Open project</a></div>
        </li>`;
      })}
    </ol>`}`;
}

