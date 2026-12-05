// Phase 4 screens: the Follow-ups screen (section 9, screen 5) and the follow-up list on the Theme screen (screen 3).
// Every value goes through h().
import { h, layout } from './views.js';
import { formatCents, formatDate, formatDateTime, FOLLOW_UP_STATUS_LABELS } from './rules.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function statusTag(fu) {
  const cls = fu.status === 'emailed' || fu.status === 'contacted' ? ' ok' : fu.status === 'cancelled' ? ' arch' : ' warn';
  return `<span class="tag${cls}" data-fu-status="${h(fu.status)}">${h(FOLLOW_UP_STATUS_LABELS[fu.status] ?? fu.status)}</span>`;
}

// "Emailed by Maya Chen on Oct 28, 2026, 10:00 AM" / "Contacted by … : note".
export function doneLine(ctx, fu) {
  if (fu.status !== 'emailed' && fu.status !== 'contacted') return '';
  const when = fu.done_at ? ` on <time datetime="${h(fu.done_at)}">${h(formatDateTime(fu.done_at, ctx.settings.time_zone))}</time>` : '';
  const verb = fu.status === 'emailed' ? 'Emailed' : 'Contacted';
  return `<div class="fu-done" data-fu-done>${verb} by ${h(fu.done_by_name ?? 'someone')}${when}${fu.note ? `: <span data-fu-note>${h(fu.note)}</span>` : ''}</div>`;
}

function why(fu) {
  const parts = [];
  if (fu.evidence) parts.push(plural(fu.evidence, 'quote'));
  if (fu.voted) parts.push('voted');
  return parts.length ? parts.join(' · ') : 'no longer has evidence or a vote on this theme';
}

function contactLine(fu) {
  if (!fu.contacts.length) {
    return `<div class="fb-meta" data-no-contact>No contact address on this theme${fu.voted && !fu.evidence ? ' (it only voted)' : ''}, so Send update is not offered. Mark it contacted with a note of how.</div>`;
  }
  return `<div class="fb-meta">Send update emails: ${fu.contacts.map((c) => `<span data-contact>${h(c.email)}</span>${c.name ? ` <span class="muted">(${h(c.name)})</span>` : ''}`).join(', ')}</div>`;
}

function actions(fu, back) {
  const send = fu.can_email
    ? `<form method="post" action="/follow-ups/${h(fu.id)}/send" data-action="send-update"><input type="hidden" name="back" value="${h(back)}">
        <button type="submit" class="small">Send update</button></form>`
    : '';
  if (fu.status !== 'pending') {
    // A follow-up is done once (R10). Sending again is refused by the server with who did it and when.
    return fu.status === 'emailed' || fu.status === 'contacted' ? (send ? `<div class="actions">${send}</div>` : '') : '';
  }
  const id = `mc-${fu.id}`;
  const contacted = `<details class="act" data-action="mark-contacted"><summary>Mark contacted</summary>
      <form method="post" action="/follow-ups/${h(fu.id)}/contacted"><input type="hidden" name="back" value="${h(back)}">
        <label for="${h(id)}">How did you contact ${h(fu.customer_name)}?</label>
        <textarea id="${h(id)}" name="note" rows="2" maxlength="300" required style="min-height:3.5rem" placeholder="e.g. Told Rosa on our weekly call"></textarea>
        <button type="submit">Mark contacted</button></form></details>`;
  return `<div class="actions">${send}${contacted}</div>`;
}

// One follow-up card. showTheme adds the theme and shipment line (the Follow-ups screen groups by shipment instead).
export function followUpCard(ctx, fu, { canWork, back }) {
  return `<article class="card fu" data-follow-up="${h(fu.id)}" data-fu-customer="${h(fu.customer_name)}">
    <div class="fb-head"><span class="cust" data-customer>${h(fu.customer_name)}</span>${fu.customer_archived ? ' <span class="tag arch">Archived</span>' : ''}
      <span data-mrr>${h(formatCents(fu.customer_mrr_cents))}</span><span class="muted">MRR</span>${statusTag(fu)}</div>
    <div class="fb-meta">On the list because: ${h(why(fu))}</div>
    ${fu.status === 'pending' || fu.status === 'emailed' ? contactLine(fu) : ''}
    ${doneLine(ctx, fu)}
    ${canWork ? actions(fu, back) : ''}
  </article>`;
}

const ownerNote = (fu) => `<p class="muted" data-work-note>Only ${h(fu.owner_name ?? 'the owner')} (the owner) or an admin can work this list.</p>`;

// ---------- Follow-ups (section 9, screen 5) ----------

export function followUpsPage(ctx, { pending, done, canWork }) {
  const tz = ctx.settings.time_zone;
  const back = '/follow-ups';
  // Group by shipment, keeping the oldest-shipment-first order of the list.
  const groups = [];
  for (const fu of pending) {
    let g = groups.at(-1);
    if (!g || g.id !== fu.shipped_change_id) { g = { id: fu.shipped_change_id, first: fu, items: [] }; groups.push(g); }
    g.items.push(fu);
  }
  const groupHtml = groups.map((g) => {
    const fu = g.first;
    const may = canWork(fu);
    return `<section class="fu-group" data-shipment="${h(g.id)}" data-theme-name="${h(fu.theme_name)}">
      <h2><a href="/themes/${h(fu.theme_id)}#follow-ups">${h(fu.theme_name)}</a> <span class="muted">shipped <time datetime="${h(fu.shipped_at)}">${h(formatDate(fu.shipped_at, tz))}</time> · owner ${h(fu.owner_name ?? 'nobody')} · ${plural(g.items.length, 'pending account')}</span></h2>
      ${may ? '' : ownerNote(fu)}
      ${g.items.map((x) => followUpCard(ctx, x, { canWork: may, back })).join('')}</section>`;
  }).join('');
  const doneHtml = done.length
    ? `<h2>Done on current shipments</h2>
      <ul class="plain card" data-done-list>${done.map((fu) => `<li data-done-follow-up="${h(fu.id)}" data-fu-customer="${h(fu.customer_name)}">
        <strong>${h(fu.customer_name)}</strong> · <a href="/themes/${h(fu.theme_id)}#follow-ups">${h(fu.theme_name)}</a> ${statusTag(fu)}${doneLine(ctx, fu)}</li>`).join('')}</ul>`
    : '';
  return layout(ctx, {
    title: 'Follow-ups', nav: '/follow-ups',
    body: `<h1>Follow-ups</h1>
      <p class="muted">Every pending follow-up across shipped themes, oldest shipment first. Send update emails the account's contacts using the follow-up template in Settings; the email contains nothing but that template. Accounts with no contact address on the theme can only be marked contacted, with a note of how.</p>
      ${groups.length ? groupHtml : '<div class="card muted" data-empty>No pending follow-ups. When a theme moves to Shipped, every account that asked or voted appears here.</div>'}
      ${doneHtml}`,
  });
}

// ---------- the follow-up list on the Theme screen ----------

export function themeFollowUpSection(ctx, { theme, followUps, canWork }) {
  const tz = ctx.settings.time_zone;
  const back = `/themes/${theme.id}#follow-ups`;
  const { current, earlier } = followUps;
  if (!current && !earlier.length) return '';
  let html = '';
  if (current) {
    const pendingCount = current.items.filter((x) => x.status === 'pending').length;
    html += `<div class="card" id="follow-ups" data-follow-up-list><h2 style="margin-top:0">Follow-up list</h2>
      <p class="muted">Shipped <time datetime="${h(current.shipped_at)}">${h(formatDate(current.shipped_at, tz))}</time>${current.shipped_note ? ` (“${h(current.shipped_note)}”)` : ''}. Every account that asked or voted, ${pendingCount} still pending. Accounts that gain evidence or a vote while ${h(theme.name)} stays Shipped are added here.</p>
      ${canWork ? '' : `<p class="muted" data-work-note>Only ${h(theme.owner_name ?? 'the owner')} (the owner) or an admin can work this list.</p>`}
      ${current.items.length ? current.items.map((fu) => followUpCard(ctx, fu, { canWork, back })).join('') : '<p class="muted" data-empty>No accounts asked for or voted for this theme when it shipped.</p>'}</div>`;
  }
  if (earlier.length) {
    html += `<details class="card" data-earlier-follow-ups${current ? '' : ' id="follow-ups"'}><summary><strong>Earlier follow-up lists (${earlier.length})</strong></summary>
      ${earlier.map((g) => `<div data-shipment="${h(g.shipped_change_id)}"><h3 style="font-size:1rem;margin:.8rem 0 .3rem">Shipped <time datetime="${h(g.shipped_at)}">${h(formatDate(g.shipped_at, tz))}</time></h3>
        <ul class="plain">${g.items.map((fu) => `<li data-earlier-follow-up="${h(fu.id)}" data-fu-customer="${h(fu.customer_name)}"><strong>${h(fu.customer_name)}</strong> ${statusTag(fu)}${doneLine(ctx, fu)}</li>`).join('')}</ul></div>`).join('')}
      <p class="muted">Leaving Shipped cancels the pending follow-ups of that shipment; done ones stay as history. Shipping again starts a new list.</p></details>`;
  }
  return html;
}
