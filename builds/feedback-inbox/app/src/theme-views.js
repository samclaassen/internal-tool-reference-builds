// Phase 3 screens: Themes (screen 2), Theme (screen 3) and Roadmap (screen 4). Every value goes through h().
import { h, layout, errorBox, linkForm, deleteForm } from './views.js';
import { themeFollowUpSection } from './followup-views.js';
import {
  formatCents, formatDate, formatDateTime, STATUSES, STATUS_LABELS, SOURCE_LABELS, THEME_SORTS, THEME_SORT_LABELS,
  THEME_MRR_NOTE, NEEDS_EVIDENCE_TO_PROMOTE,
} from './rules.js';

const statusTag = (status) => (status
  ? `<span class="tag st-${h(status)}" data-status="${h(status)}">${h(STATUS_LABELS[status] ?? status)}</span>`
  : '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------- Themes (section 9, screen 2) ----------

function newThemeForm({ values = {}, error = '', open = false }) {
  return `<details class="act" data-action="new-theme"${open || error ? ' open' : ''}><summary>New theme</summary>
    ${errorBox(error)}
    <form method="post" action="/themes">
      <label for="nt-name">Name</label>
      <input type="text" id="nt-name" name="name" maxlength="80" value="${h(values.name)}" required placeholder="e.g. Dark mode">
      <div class="muted">3 to 80 characters. Theme names must be unique.</div>
      <label for="nt-desc">Description <span class="muted">(optional)</span></label>
      <textarea id="nt-desc" name="description" maxlength="1000" rows="3" style="min-height:4rem">${h(values.description)}</textarea>
      <button type="submit">Create theme</button></form></details>`;
}

export function themesPage(ctx, { list, values, error }) {
  const sortLinks = THEME_SORTS.map((s) => `<a href="/themes?sort=${s}"${list.sort === s ? ' class="on" aria-current="true"' : ''} data-sort="${s}">${h(THEME_SORT_LABELS[s])}</a>`).join('');
  const rows = list.themes.map((t, i) => `<tr data-theme-row="${h(t.name)}">
      <td data-label="Theme"><span class="muted">${i + 1}.</span> <a href="/themes/${h(t.id)}" data-theme-name>${h(t.name)}</a>
        ${t.promoted ? statusTag(t.status) : '<span class="tag">Not promoted</span>'}</td>
      <td data-label="Evidence" class="num" data-evidence>${t.evidence}</td>
      <td data-label="Accounts" class="num" data-accounts>${t.accounts}</td>
      <td data-label="MRR" class="num" data-theme-mrr>${h(formatCents(t.mrr_cents))}</td>
      <td data-label="Votes" class="num" data-votes>${t.votes}</td></tr>`).join('');
  const sortHead = (key, label) => `<th class="num">${list.sort === key ? `<span aria-sort="descending">${label} ↓</span>` : label}</th>`;
  return layout(ctx, {
    title: 'Themes', nav: '/themes',
    body: `<div class="head-row"><h1>Themes</h1></div>
      <div style="margin:0 0 1rem">${newThemeForm({ values, error })}</div>
      <nav class="sortbar" aria-label="Sort themes"><span class="muted">Sort by</span>${sortLinks}
        <a href="/export/themes.csv?sort=${h(list.sort)}" class="export" data-export="themes" download>Export CSV</a></nav>
      ${list.themes.length ? `<table class="stack" data-themes-table><thead><tr><th>Theme</th>${sortHead('evidence', 'Evidence')}<th class="num">Accounts</th>${sortHead('mrr', 'MRR')}${sortHead('votes', 'Votes')}</tr></thead>
        <tbody>${rows}</tbody></table>` : '<div class="card muted" data-empty>No themes yet. Create one here, or type a new name when you link feedback in the inbox.</div>'}
      <p class="muted" data-mrr-note>${h(THEME_MRR_NOTE)}</p>`,
  });
}

// ---------- Theme (section 9, screen 3) ----------

function evidenceItem(ctx, f, { themes, back }) {
  const tz = ctx.settings.time_zone;
  const sender = [f.from_name, f.from_email ? `<${f.from_email}>` : ''].filter(Boolean).join(' ');
  return `<article class="card fb" data-feedback="${h(f.id)}">
    <div class="fb-head"><span class="cust" data-customer>${h(f.customer_name)}</span>${f.customer_archived ? ' <span class="tag arch">Archived</span>' : ''}
      <span data-mrr>${h(formatCents(f.customer_mrr_cents))}</span><span class="muted">MRR</span>
      <span class="tag" data-source>${h(SOURCE_LABELS[f.source] ?? f.source)}</span></div>
    <div class="fb-meta">${sender ? `From <span data-sender>${h(sender)}</span> · ` : ''}Received <time datetime="${h(f.received_at)}">${h(formatDate(f.received_at, tz))}</time>
      · ${f.captured_by ? `Captured by ${h(f.captured_by_name)}` : 'Inbound'}</div>
    <blockquote class="quote" data-quote>${h(f.quote)}</blockquote>
    <div class="actions">${linkForm({ ...f, state: 'linked' }, themes, back)}
      <form method="post" action="/feedback/${h(f.id)}/unlink" data-action="unlink"><input type="hidden" name="back" value="${h(back)}">
        <input type="hidden" name="expected_theme_id" value="${h(f.theme_id)}"><button type="submit" class="secondary small">Unlink</button></form>
      ${ctx.person && ctx.person.is_admin ? deleteForm(f, back) : ''}</div>
  </article>`;
}

function votesSection(theme, votes, customers, back) {
  const voted = new Set(votes.map((v) => v.customer_id));
  const items = votes.map((v) => `<li data-vote="${h(v.customer_name)}"><div class="head-row"><span><strong>${h(v.customer_name)}</strong>${v.customer_archived ? ' <span class="tag arch">Archived</span>' : ''}
      <span class="muted">recorded by ${h(v.recorded_by_name ?? 'someone')}</span></span>
      <form method="post" action="/themes/${h(theme.id)}/votes/${h(v.customer_id)}/remove" data-action="remove-vote" style="margin:0"><input type="hidden" name="back" value="${h(back)}">
        <button type="submit" class="secondary small">Remove</button></form></div></li>`).join('');
  // Every active account is listed, so a repeated vote reaches the server and gets R6's message.
  const options = customers.filter((c) => !c.archived)
    .map((c) => `<option value="${h(c.id)}">${h(c.name)}${voted.has(c.id) ? ' (already voted)' : ''}</option>`).join('');
  return `<div class="card" id="votes"><h2 style="margin-top:0">Votes <span class="muted" data-votes-count>(${votes.length})</span></h2>
    <p class="muted">One vote per account. A vote counts in Votes but adds no evidence or MRR.</p>
    ${votes.length ? `<ul class="plain" data-votes-list>${items}</ul>` : '<p class="muted" data-empty>No votes yet.</p>'}
    <form method="post" action="/themes/${h(theme.id)}/votes" data-action="record-vote"><input type="hidden" name="back" value="${h(back)}">
      <label for="rv-customer">Record vote for an account</label>
      <select id="rv-customer" name="customer_id" required><option value="">Choose an account…</option>${options}</select>
      <button type="submit">Record vote</button></form></div>`;
}

function ownerOptions(people, selectedId = '', excludeId = '') {
  return people.filter((p) => p.active && p.id !== excludeId)
    .map((p) => `<option value="${h(p.id)}"${p.id === selectedId ? ' selected' : ''}>${h(p.name)}</option>`).join('');
}

function roadmapSection(ctx, { theme, history, people, canManage, back }) {
  const tz = ctx.settings.time_zone;
  if (!theme.promoted) {
    return `<div class="card" id="roadmap"><h2 style="margin-top:0">Roadmap</h2>
      <p data-not-promoted>Not on the roadmap. Promoting puts it in the Under review lane with an owner. Promotion is not a commitment to build.</p>
      ${theme.evidence < 1 ? `<p class="muted" data-promote-hint>${h(NEEDS_EVIDENCE_TO_PROMOTE)} Votes alone are not enough.</p>` : ''}
      <form method="post" action="/themes/${h(theme.id)}/promote" data-action="promote"><input type="hidden" name="back" value="${h(back)}">
        <label for="pr-owner">Owner</label>
        <select id="pr-owner" name="owner_id"><option value="">Choose an owner…</option>${ownerOptions(people)}</select>
        <button type="submit">Promote to the roadmap</button></form></div>`;
  }
  const historyRows = history.map((s) => `<tr data-history-row>
      <td data-label="When"><time datetime="${h(s.created_at)}">${h(formatDateTime(s.created_at, tz))}</time></td>
      <td data-label="Change">${s.from_status ? `${h(STATUS_LABELS[s.from_status])} → ` : ''}<strong data-history-to>${h(STATUS_LABELS[s.to_status])}</strong></td>
      <td data-label="Note" data-history-note>${h(s.note)}</td>
      <td data-label="By">${h(s.actor_name ?? 'someone')}</td></tr>`).join('');
  const statusOptions = STATUSES.map((s) => `<option value="${s}">${h(STATUS_LABELS[s])}${s === theme.status ? ' (current)' : ''}</option>`).join('');
  const manage = canManage
    ? `<details class="act" data-action="change-status"><summary>Change status</summary>
        <form method="post" action="/themes/${h(theme.id)}/status"><input type="hidden" name="back" value="${h(back)}">
          <input type="hidden" name="expected_status" value="${h(theme.status)}">
          <label for="cs-status">New status</label>
          <select id="cs-status" name="status" required><option value="">Choose a status…</option>${statusOptions}</select>
          <label for="cs-note">Note <span class="muted">(required, 5 to 500 characters)</span></label>
          <textarea id="cs-note" name="note" rows="2" maxlength="500" style="min-height:3.5rem" placeholder="Why is the status changing?"></textarea>
          <button type="submit">Change status</button></form></details>
      <details class="act" data-action="change-owner"><summary>Change owner</summary>
        <form method="post" action="/themes/${h(theme.id)}/owner"><input type="hidden" name="back" value="${h(back)}">
          <label for="co-owner">New owner</label>
          <select id="co-owner" name="owner_id" required><option value="">Choose a person…</option>${ownerOptions(people, '', theme.owner_id)}</select>
          <button type="submit">Change owner</button></form></details>`
    : `<p class="muted" data-manage-note>Only ${h(theme.owner_name ?? 'the owner')} (the owner) or an admin can change the status or owner.</p>`;
  return `<div class="card" id="roadmap"><h2 style="margin-top:0">Roadmap</h2>
    <p>Status ${statusTag(theme.status)} · Owner <strong data-owner>${h(theme.owner_name ?? 'nobody')}</strong>${theme.owner_active === false ? ' <span class="tag arch">Inactive</span>' : ''}
      · Promoted <time datetime="${h(theme.promoted_at)}">${h(formatDate(theme.promoted_at, tz))}</time></p>
    <div class="actions">${manage}</div>
    <h3 style="font-size:1rem;margin:1rem 0 .3rem">Status history</h3>
    <table class="stack" data-history><thead><tr><th>When</th><th>Change</th><th>Note</th><th>By</th></tr></thead><tbody>${historyRows}</tbody></table></div>`;
}

export function themePage(ctx, { detail, themes, customers, people, canManage, followUps = { current: null, earlier: [] } }) {
  const { theme, evidence, accounts, votes, history } = detail;
  const back = `/themes/${theme.id}`;
  const metric = (label, value, attr) => `<div class="card"><div class="label">${label}</div><div class="stat" ${attr}>${h(value)}</div></div>`;
  const accountList = accounts.length
    ? `<p class="muted" data-accounts-list>Accounts: ${accounts.map((a) => `${h(a.name)} (${h(formatCents(a.mrr_cents))}${a.quotes > 1 ? `, ${a.quotes} quotes` : ''})${a.archived ? ' archived' : ''}`).join(' · ')}</p>`
    : '';
  const quotes = evidence.length
    ? evidence.map((f) => evidenceItem(ctx, f, { themes, back })).join('')
    : '<div class="card muted" data-empty>No feedback is linked to this theme yet. Link quotes from the Inbox.</div>';
  return layout(ctx, {
    title: theme.name, nav: '/themes',
    body: `<p><a href="/themes">← Themes</a></p>
      <div class="head-row"><h1 data-theme-title>${h(theme.name)}</h1>${theme.promoted ? statusTag(theme.status) : '<span class="tag">Not promoted</span>'}</div>
      ${theme.description ? `<p data-description style="white-space:pre-wrap">${h(theme.description)}</p>` : ''}
      <p class="muted">Created by ${h(theme.created_by_name ?? 'someone')} on ${h(formatDate(theme.created_at, ctx.settings.time_zone))} · <a href="/activity?theme=${h(theme.id)}">Activity for this theme</a></p>
      <div class="metrics">${metric('Evidence', String(theme.evidence), 'data-evidence')}${metric('Accounts', String(theme.accounts), 'data-accounts')}${metric('MRR', formatCents(theme.mrr_cents), 'data-theme-mrr')}${metric('Votes', String(theme.votes), 'data-votes')}</div>
      ${accountList}
      <p class="muted">${h(THEME_MRR_NOTE)}</p>
      ${roadmapSection(ctx, { theme, history, people, canManage, back })}
      ${themeFollowUpSection(ctx, { theme, followUps, canWork: canManage })}
      ${votesSection(theme, votes, customers, back)}
      <h2 id="evidence">Evidence <span class="muted">(${plural(evidence.length, 'quote')})</span></h2>
      <div data-evidence-list>${quotes}</div>`,
  });
}

// ---------- Roadmap (section 9, screen 4) ----------

export function roadmapPage(ctx, { lanes }) {
  const card = (t) => `<div class="card" data-roadmap-theme="${h(t.name)}">
      <a class="name" href="/themes/${h(t.id)}">${h(t.name)}</a>
      <dl><dt>Owner</dt><dd data-owner>${h(t.owner_name ?? '')}</dd>
        <dt>Evidence</dt><dd data-evidence>${t.evidence}</dd>
        <dt>MRR</dt><dd data-theme-mrr>${h(formatCents(t.mrr_cents))}</dd>
        <dt>Votes</dt><dd data-votes>${t.votes}</dd></dl></div>`;
  const laneHtml = lanes.map((l) => `<section class="lane" data-lane="${h(l.status)}" aria-label="${h(l.label)}">
      <h2><span>${h(l.label)}</span><span class="count">${l.themes.length}</span></h2>
      ${l.themes.length ? l.themes.map(card).join('') : '<p class="muted" data-empty>Nothing here yet.</p>'}</section>`).join('');
  return layout(ctx, {
    title: 'Roadmap', nav: '/roadmap',
    body: `<h1>Roadmap</h1>
      <p class="muted">Promoted themes by status. This roadmap is internal. Promotion is not a commitment to build.</p>
      <div class="lanes">${laneHtml}</div>
      <p class="muted">${h(THEME_MRR_NOTE)}</p>`,
  });
}
