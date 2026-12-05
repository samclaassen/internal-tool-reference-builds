// Settings and Outbox (manager only), plus the hourly retry job endpoint.

import { timingSafeEqual } from 'node:crypto';
import { html, options } from '../html.js';
import { logEvent, tx, getSettings } from '../db.js';
import { retryFailed } from '../notify.js';
import { fmtInstant, isValidTimeZone } from '../time.js';

function settingsPage(ctx, values, errors = []) {
  const zones = Intl.supportedValuesOf('timeZone');
  if (!zones.includes(values.time_zone)) zones.unshift(values.time_zone);
  ctx.page('Settings', html`
<h1>Settings</h1>
${errors.length ? html`<div class="errors" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
<form method="post" action="/settings" class="card">
  <label for="s-name">Location name</label>
  <input id="s-name" type="text" name="location_name" value="${values.location_name}" required maxlength="80">
  <label for="s-tz">Time zone</label>
  <select id="s-tz" name="time_zone">${options(zones.map((z) => [z, z]), values.time_zone)}</select>
  <p class="hint">Shift times are entered and shown in this time zone.</p>
  <label for="s-rest">Minimum rest between shifts (minutes)</label>
  <input id="s-rest" type="number" name="min_rest_minutes" value="${values.min_rest_minutes}" min="0" max="1440" step="15" required>
  <p class="hint">600 minutes is 10 hours. Exactly the minimum is fine.</p>
  <div class="actions"><button type="submit">Save settings</button></div>
</form>`, errors.length ? 422 : 200);
}

const KIND_LABELS = {
  week_published: 'Week published',
  shift_changed: 'Shift changed',
  open_shift: 'Open shift',
  request_cancelled: 'Request cancelled',
  time_off_decided: 'Time off decided',
};

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function register({ route }) {
  route('GET', '/settings', 'manager', (ctx) => settingsPage(ctx, getSettings(ctx.db)));

  route('POST', '/settings', 'manager', (ctx) => {
    const { db } = ctx;
    const before = getSettings(db);
    const values = {
      location_name: String(ctx.form.get('location_name') ?? '').trim(),
      time_zone: String(ctx.form.get('time_zone') ?? '').trim(),
      min_rest_minutes: String(ctx.form.get('min_rest_minutes') ?? '').trim(),
    };
    const errors = [];
    if (!values.location_name || values.location_name.length > 80) errors.push('Enter a location name (up to 80 characters).');
    if (!values.time_zone || !isValidTimeZone(values.time_zone)) errors.push('Choose a valid time zone.');
    if (!/^\d{1,4}$/.test(values.min_rest_minutes) || Number(values.min_rest_minutes) > 1440) errors.push('Minimum rest must be a whole number of minutes from 0 to 1440.');
    if (errors.length) return settingsPage(ctx, values, errors);
    const next = { ...values, min_rest_minutes: Number(values.min_rest_minutes) };
    tx(db, () => {
      db.prepare('UPDATE settings SET location_name = ?, time_zone = ?, min_rest_minutes = ? WHERE id = 1').run(next.location_name, next.time_zone, next.min_rest_minutes);
      const changes = {};
      for (const k of Object.keys(next)) if (before[k] !== next[k]) changes[k] = { from: before[k], to: next[k] };
      if (Object.keys(changes).length) logEvent(db, { actor_id: ctx.person.id, type: 'settings.changed', data: changes });
    });
    ctx.redirect('/settings', { type: 'ok', msg: 'Settings saved.' });
  });

  route('GET', '/outbox', 'manager', (ctx) => {
    const { db } = ctx;
    const kind = String(ctx.url.searchParams.get('kind') || '');
    const to = String(ctx.url.searchParams.get('to') || '').trim().toLowerCase();
    const where = [];
    const args = [];
    if (kind) {
      where.push('kind = ?');
      args.push(kind);
    }
    if (to) {
      where.push('to_email LIKE ?');
      args.push(`%${to}%`);
    }
    const sql = `SELECT * FROM notification ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, rowid DESC LIMIT 500`;
    const rows = db.prepare(sql).all(...args);
    const total = db.prepare(`SELECT COUNT(*) n FROM notification ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`).get(...args).n;
    const kinds = db.prepare('SELECT kind, COUNT(*) n FROM notification GROUP BY kind ORDER BY kind').all();
    const provider = process.env.EMAIL_WEBHOOK_URL ? 'An email provider is configured.' : 'No email provider is configured, so emails are logged here, not sent.';
    const label = (k) => KIND_LABELS[k] || k;
    ctx.page('Outbox', html`
<h1>Outbox</h1>
<p class="muted">${provider} Failed emails are retried every hour. Every email is written here first, then sent.</p>
<form method="get" action="/outbox" class="row" style="margin-bottom:1rem">
  <div style="flex:0 1 16rem"><label for="ob-kind">Kind</label><select id="ob-kind" name="kind">${options([['', `All kinds`], ...kinds.map((k) => [k.kind, `${label(k.kind)} (${k.n})`])], kind)}</select></div>
  <div style="flex:0 1 16rem"><label for="ob-to">To</label><input id="ob-to" type="text" name="to" value="${to}" placeholder="e.g. lee@"></div>
  <div style="flex:0 0 auto"><button type="submit" class="secondary">Filter</button> ${kind || to ? html`<a href="/outbox">Clear</a>` : ''}</div>
</form>
<p class="small muted">${total} ${total === 1 ? 'email' : 'emails'}${kind || to ? ' match' : ''}. Newest first.</p>
${rows.length ? html`<table class="list"><thead><tr><th>Written</th><th>To</th><th>Subject</th><th>Kind</th><th>Status</th></tr></thead><tbody>
${rows.map((n) => html`<tr>
  <td data-label="Written" class="small">${fmtInstant(n.created_at, ctx.tz)}</td>
  <td data-label="To">${n.to_email}</td>
  <td data-label="Subject"><details><summary><b>${n.subject}</b></summary><pre class="body">${n.body}</pre></details></td>
  <td data-label="Kind" class="small">${label(n.kind)}</td>
  <td data-label="Status"><span class="badge ${n.status === 'failed' ? 'err' : n.status === 'sent' ? 'ok' : n.status === 'logged' ? 'info' : 'warn'}">${n.status}</span>${n.error ? html`<br><span class="small">${n.error}</span>` : ''}</td>
</tr>`)}
</tbody></table>` : html`<p class="card">No emails${kind || to ? ' match' : ' yet'}.</p>`}`);
  });

  // Hourly job: retry failed emails. Protected by the CRON_SECRET header.
  route('POST', '/jobs/retry-notifications', 'public', async (ctx) => {
    const secret = ctx.env.CRON_SECRET;
    const given = ctx.req.headers['x-cron-secret'] || String(ctx.req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!secret || !given || !safeEqual(secret, given)) return ctx.json({ error: 'Not allowed.' }, 401);
    const result = await retryFailed(ctx.db);
    ctx.json({ ok: true, ...result });
  });
}
