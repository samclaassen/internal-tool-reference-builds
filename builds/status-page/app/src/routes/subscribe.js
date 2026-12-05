// Public screen 4: Subscribe and Manage subscription (R8). Works without JavaScript.
// R11: these pages only ever show a subscriber their own address, and only to the holder of the link.
import { esc } from '../html.js';
import { layout } from '../views/layout.js';
import { listComponents, listGroups } from '../model.js';
import { formatDateTime, fromIso } from '../time.js';
import { RuleError } from '../rules.js';
import {
  CONFIRM_DAYS,
  RATE_LIMIT,
  takeSubscribeAttempt,
  requestSubscription,
  confirmSubscription,
  getSubscriberByManageToken,
  updateChoice,
  unsubscribe,
  resubscribe,
  subscriberState,
  choiceNames,
  STATE_LABELS,
} from '../subscribers.js';

export const HONEYPOT_FIELD = 'website';

function page(ctx, title, body, status = 200) {
  ctx.noStore = true; // personal pages and forms are never cached
  return ctx.html(layout(ctx, { title, body }), status);
}

// "All components" plus one checkbox per visible component, by group.
function componentChoices(ctx, { all, ids }, idPrefix) {
  const comps = listComponents(ctx.db, { includeHidden: false });
  const groups = listGroups(ctx.db);
  const chosen = new Set(ids || []);
  const box = (c) =>
    `<label class="inline"><input type="checkbox" name="components" value="${esc(c.id)}"${chosen.has(c.id) ? ' checked' : ''} id="${idPrefix}-${esc(c.id)}"> ${esc(c.name)}</label>`;
  const sections = [];
  const ungrouped = comps.filter((c) => !c.group_id);
  if (ungrouped.length) sections.push(`<div class="choice-group">${ungrouped.map(box).join(' ')}</div>`);
  for (const g of groups) {
    const members = comps.filter((c) => c.group_id === g.id);
    if (members.length) sections.push(`<div class="choice-group"><strong class="small">${esc(g.name)}</strong><br>${members.map(box).join(' ')}</div>`);
  }
  return `<fieldset class="component-choice"><legend>Which components?</legend>
  <label class="inline"><input type="checkbox" name="all_components" value="1" id="${idPrefix}-all"${all ? ' checked' : ''}> <strong>All components</strong> <span class="small muted">(including ones added later)</span></label>
  <p class="small muted" style="margin:6px 0">Or only the ones you choose:</p>
  ${sections.join('')}
</fieldset>`;
}

function readChoice(form) {
  return { allComponents: form.get('all_components') === '1', componentIds: form.getAll('components') };
}

export function clientIp(ctx) {
  if (ctx.env.TRUST_PROXY === '1') {
    const fwd = String(ctx.req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return ctx.req.socket?.remoteAddress || 'unknown';
}

function subscribeForm(ctx, { email = '', all = false, ids = [] } = {}) {
  return `<div class="card"><form method="post" action="/subscribe" class="subscribe-form">
  <label for="sub-email">Email address</label>
  <input id="sub-email" type="email" name="email" value="${esc(email)}" required autocomplete="email" maxlength="254" placeholder="you@example.com">
  ${componentChoices(ctx, { all, ids }, 'sub')}
  <div class="hp" aria-hidden="true"><label for="sub-${HONEYPOT_FIELD}">Leave this field empty</label><input id="sub-${HONEYPOT_FIELD}" type="text" name="${HONEYPOT_FIELD}" tabindex="-1" autocomplete="off"></div>
  <div class="actions"><button type="submit" class="primary">Subscribe</button></div>
  <p class="small muted">We'll email you a link to confirm. Nothing is sent until you confirm, and the link expires after ${CONFIRM_DAYS} days. Every email has a one-click unsubscribe link.</p>
</form></div>`;
}

export function subscribePage(ctx) {
  const q = ctx.url.searchParams;
  const prefill = { email: q.get('email') || '', all: q.get('all_components') === '1', ids: q.getAll('components') };
  const body = `<h1>Subscribe to ${esc(ctx.settings.page_name)}</h1>
<p>Get an email when ${esc(ctx.settings.company_name)} posts an incident or maintenance that affects the parts you use.</p>
${subscribeForm(ctx, prefill)}`;
  return page(ctx, 'Subscribe', body);
}

function genericThanks(email) {
  return `Thanks. If ${email} can receive email, a confirmation link is on its way. Open it within ${CONFIRM_DAYS} days to start getting updates.`;
}

export function subscribeAction(ctx) {
  const { db, form, now } = ctx;
  const ip = clientIp(ctx);
  const choice = readChoice(form);
  const email = String(form.get('email') || '').trim();
  const limit = takeSubscribeAttempt(db, ip, now);
  if (!limit.allowed) {
    const minutes = Math.max(1, Math.ceil(limit.retryAfterMs / 60000));
    ctx.res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
    const body = `<h1>Subscribe to ${esc(ctx.settings.page_name)}</h1>${subscribeForm(ctx, { email, all: choice.allComponents, ids: choice.componentIds })}`;
    ctx.noStore = true;
    return ctx.html(
      layout(ctx, {
        title: 'Subscribe',
        body,
        alert: `Too many subscribe attempts from your network: we allow ${RATE_LIMIT} an hour. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      }),
      429,
    );
  }
  // Honeypot: people never see this field. A filled-in value gets the same answer and nothing happens.
  if (String(form.get(HONEYPOT_FIELD) || '').trim()) {
    return ctx.ok(genericThanks(email || 'that address'), '/subscribe?sent=1');
  }
  try {
    const { subscriber } = requestSubscription(db, { email, allComponents: choice.allComponents, componentIds: choice.componentIds, ip, now });
    return ctx.ok(genericThanks(subscriber.email), '/subscribe?sent=1');
  } catch (err) {
    if (!(err instanceof RuleError)) throw err;
    const q = new URLSearchParams({ prefill: '1', email });
    if (choice.allComponents) q.set('all_components', '1');
    for (const id of choice.componentIds) q.append('components', id);
    return ctx.fail(err.message, `/subscribe?${q}`);
  }
}

export function confirmPage(ctx, token) {
  const { result, subscriber } = confirmSubscription(ctx.db, token, { now: ctx.now });
  if (result === 'invalid') {
    return page(ctx, 'Link not valid', `<h1>This confirmation link is not valid</h1>
<div class="alert" role="alert">It was already used, replaced by a newer link, or the subscription was cancelled.</div>
<p><a class="button" href="/subscribe">Subscribe again</a></p>`, 404);
  }
  if (result === 'expired') {
    return page(ctx, 'Link expired', `<h1>This confirmation link has expired</h1>
<div class="alert" role="alert">Confirmation links work for ${CONFIRM_DAYS} days. Subscribe again to get a new one; you won't get a duplicate subscription.</div>
<p><a class="button primary" href="/subscribe?email=${encodeURIComponent(subscriber.email)}">Subscribe again</a></p>`, 410);
  }
  const names = choiceNames(ctx.db, subscriber);
  return page(ctx, 'Subscription confirmed', `<h1>${result === 'already' ? "You're already subscribed" : "You're subscribed"}</h1>
<p class="notice" role="status">${esc(subscriber.email)} will get ${esc(ctx.settings.page_name)} emails for: <strong class="subscription-components">${esc(names.join(', '))}</strong>.</p>
<p><a class="button" href="/subscription/${esc(subscriber.manage_token)}">Manage your subscription</a> <a class="button" href="/">Back to the status page</a></p>`);
}

function loadOr404(ctx, token) {
  const s = getSubscriberByManageToken(ctx.db, token);
  if (!s) {
    page(ctx, 'Link not valid', `<h1>This subscription link is not valid</h1>
<div class="alert" role="alert">The subscription may have been removed. You can subscribe again at any time.</div>
<p><a class="button" href="/subscribe">Subscribe</a></p>`, 404);
    return null;
  }
  return s;
}

export function managePage(ctx, token) {
  const s = loadOr404(ctx, token);
  if (!s) return;
  const state = subscriberState(s);
  const base = `/subscription/${esc(s.manage_token)}`;
  let content;
  if (state === 'unsubscribed') {
    content = `<p class="notice" role="status">${esc(s.email)} is unsubscribed and gets no emails.</p>
<form method="post" action="${base}"><input type="hidden" name="action" value="resubscribe">
<button type="submit" class="primary">Subscribe again</button></form>`;
  } else {
    content = `${
      state === 'pending'
        ? `<p class="notice" role="status">${esc(s.email)} is not confirmed yet, so it gets no emails. Open the confirmation link we emailed you.</p>
<form method="post" action="${base}" class="actions"><input type="hidden" name="action" value="resend"><button type="submit">Send the confirmation email again</button></form>`
        : `<p>Emails go to <strong>${esc(s.email)}</strong> for: <strong class="subscription-components">${esc(choiceNames(ctx.db, s).join(', '))}</strong>.</p>`
    }
<div class="card"><form method="post" action="${base}">
  <input type="hidden" name="action" value="update">
  ${componentChoices(ctx, { all: !!s.all_components, ids: s.component_ids }, 'manage')}
  <div class="actions"><button type="submit" class="primary">Save components</button></div>
</form></div>
<form method="post" action="${base}"><input type="hidden" name="action" value="unsubscribe">
<button type="submit" class="danger">Unsubscribe from all emails</button></form>`;
  }
  const body = `<h1>Manage your subscription</h1>
<p class="small muted">Status: <span class="subscription-state" data-state="${state}">${STATE_LABELS[state]}</span>${
    s.confirmed_at && state === 'confirmed' ? ` · confirmed ${esc(formatDateTime(fromIso(s.confirmed_at), ctx.settings.time_zone))}` : ''
  }</p>
${content}`;
  return page(ctx, 'Manage subscription', body);
}

export function manageAction(ctx, token) {
  const s = loadOr404(ctx, token);
  if (!s) return;
  const back = `/subscription/${s.manage_token}`;
  const action = String(ctx.form.get('action') || 'update');
  try {
    if (action === 'unsubscribe') {
      unsubscribe(ctx.db, s.manage_token, { now: ctx.now, method: 'manage page' });
      return ctx.ok(`${s.email} is unsubscribed. You won't get any more emails.`, back);
    }
    if (action === 'resubscribe' || action === 'resend') {
      if (action === 'resend' || !s.confirmed_at) {
        const limit = takeSubscribeAttempt(ctx.db, clientIp(ctx), ctx.now);
        if (!limit.allowed) return ctx.fail(`Too many attempts: we allow ${RATE_LIMIT} an hour. Try again later.`, back);
      }
      const r = resubscribe(ctx.db, s.manage_token, { now: ctx.now });
      return ctx.ok(r.outcome === 'active' ? `${s.email} is subscribed again.` : `We sent a new confirmation link to ${s.email}.`, back);
    }
    const after = updateChoice(ctx.db, s.manage_token, { ...readChoice(ctx.form), now: ctx.now });
    return ctx.ok(`Saved. Emails go to ${after.email} for: ${choiceNames(ctx.db, after).join(', ')}.`, back);
  } catch (err) {
    if (!(err instanceof RuleError)) throw err;
    return ctx.fail(err.message, back);
  }
}

// One click from the email link (GET), and RFC 8058 one-click POST from mail apps (List-Unsubscribe-Post).
export function unsubscribeLink(ctx, token) {
  const s = loadOr404(ctx, token);
  if (!s) return;
  const after = unsubscribe(ctx.db, s.manage_token, { now: ctx.now, method: ctx.req.method === 'POST' ? 'one-click (mail app)' : 'email link' });
  return page(ctx, 'Unsubscribed', `<h1>You're unsubscribed</h1>
<p class="notice" role="status">${esc(after.email)} won't get any more emails from ${esc(ctx.settings.page_name)}.</p>
<form method="post" action="/subscription/${esc(after.manage_token)}"><input type="hidden" name="action" value="resubscribe">
<p>Unsubscribed by mistake? <button type="submit">Subscribe again</button></p></form>
<p><a href="/">Back to the status page</a></p>`);
}
