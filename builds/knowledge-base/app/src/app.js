// HTTP application: routing, sign-in, Search (src/search-pages.js), the card screens (src/card-pages.js),
// Insights and Export (src/insights-pages.js), the admin screens and the development toolbar.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { openDb, getSettings, tx, getMeta, setMeta } from './db.js';
import { createClock } from './clock.js';
import { loadSeed } from './seed.js';
import { signedInEmail, resolvePerson, makeDevCookieValue, DEV_COOKIE } from './auth.js';
import { page, html, raw, esc, alertBox, okBox, devToolbar } from './html.js';
import { isDateString, isTimeString } from './time.js';
import * as ops from './admin-ops.js';
import { createCardScreens } from './card-pages.js';
import { createSearchScreens } from './search-pages.js';
import { createInsightScreens } from './insights-pages.js';
import { createOutboxScreens } from './outbox-pages.js';
import { configureNotifications } from './notifications.js';
import { createMailer, createOutbox } from './outbox.js';
import { runScheduledJob, cronAuthorized, describeJobRun } from './job.js';
import { handleSlackCommand, slackSignature, linkSlackAccounts, describeLinkResult } from './slack.js';

const { UserError } = ops;

const NOTICES = {
  'person-added': 'Person added.',
  'person-saved': 'Person saved.',
  'person-deactivated': 'Person deactivated.',
  'person-reactivated': 'Person reactivated.',
  'team-added': 'Team added.',
  'team-renamed': 'Team renamed.',
  'team-deleted': 'Team deleted.',
  'collection-created': 'Collection created. Add its editors below.',
  'collection-saved': 'Collection saved.',
  'collection-deleted': 'Collection deleted.',
  'editor-added': 'Editor added.',
  'editor-removed': 'Editor removed.',
};

const DEV_OUTPUT_KEY = 'dev_last_output';
export const UNLINKED_SLACK_USER = 'U0NOBODY';

/**
 * deps (optional, for tests): { mailer } replaces the email provider built from config.email
 * (null means none is configured); { fetchImpl } replaces fetch for the Slack Web API.
 */
export function createApp(config, deps = {}) {
  const db = openDb(config.databasePath);
  const clock = createClock(db, { dev: config.dev });
  configureNotifications(db, { appUrl: config.appUrl });
  const mailer = 'mailer' in deps ? deps.mailer : createMailer(config.email);
  const outbox = createOutbox({ db, clock, mailer });
  const flushOutbox = () => { outbox.flush().catch((err) => console.error('Outbox:', err)); };
  const cardScreens = createCardScreens({ db, clock, reply, redirect, notFound, send, afterCommit: flushOutbox });
  const outboxScreens = createOutboxScreens({ db, clock, reply, notFound, providerName: outbox.providerName });
  const searchScreens = createSearchScreens({ db, clock, reply });
  const insightScreens = createInsightScreens({ db, clock, reply, send });

  // First start on an empty database.
  if (!db.prepare('SELECT 1 FROM settings WHERE id = 1').get()) {
    if (config.dev) {
      loadSeed(db);
    } else {
      tx(db, () => {
        db.prepare("INSERT INTO settings (id, company_name, time_zone) VALUES (1, ?, 'America/New_York')").run(config.companyName);
        const hasPeople = db.prepare('SELECT 1 FROM person LIMIT 1').get();
        if (config.bootstrapAdmin && !hasPeople) {
          const teamId = randomUUID();
          db.prepare('INSERT INTO team (id, name) VALUES (?, ?)').run(teamId, 'General');
          db.prepare('INSERT INTO person (id, name, email, team_id, is_admin, active) VALUES (?, ?, ?, ?, 1, 1)')
            .run(randomUUID(), config.bootstrapAdmin.name.slice(0, 80), config.bootstrapAdmin.email, teamId);
        }
      });
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Something went wrong.');
      } else {
        res.end();
      }
    });
  });

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method === 'HEAD' ? 'GET' : req.method;

    // Refuse cross-site form posts (the browser always sends Origin on cross-site POSTs).
    if (method === 'POST' && req.headers.origin) {
      let originHost = null;
      try { originHost = new URL(req.headers.origin).host; } catch { /* ignore */ }
      if (originHost !== req.headers.host) return send(res, 403, 'text/plain', 'Cross-site request refused.');
    }

    if (path === '/healthz') return send(res, 200, 'text/plain', 'ok');

    // The scheduled job (section 13): GET or POST with Authorization: Bearer <CRON_SECRET>.
    if (path === '/api/cron/tick') {
      if (method !== 'GET' && method !== 'POST') return send(res, 405, 'text/plain', 'Use GET or POST.');
      if (!cronAuthorized(req.headers.authorization, config.cronSecret)) return send(res, 401, 'text/plain', 'Unauthorized');
      const summary = await runScheduledJob({ db, clock, outbox });
      return send(res, 200, 'application/json', JSON.stringify({ ok: true, ...summary }));
    }

    // The /kb Slack command (section 12). Slack signs the raw body; nothing runs before the check.
    if (path === '/api/slack/command') {
      if (method !== 'POST') return send(res, 405, 'text/plain', 'Use POST.');
      const rawBody = await readRaw(req);
      const out = handleSlackCommand({ db, clock, secret: config.slackSigningSecret, headers: req.headers, rawBody });
      if (out.status !== 200) return send(res, out.status, 'text/plain', 'Unauthorized');
      return send(res, 200, 'application/json', JSON.stringify(out.json));
    }

    // Development toolbar endpoints: they do not exist in production.
    if (path === '/dev' || path.startsWith('/dev/')) {
      if (!config.dev) return send(res, 404, 'text/plain', 'Not found');
      return handleDev(req, res, path, method);
    }

    const email = signedInEmail(req, config);
    const person = resolvePerson(db, email, config);
    const ctx = { req, res, url, path, method, email, person, settings: getSettings(db) };
    ctx.devToolbar = config.dev ? renderDevToolbar(ctx) : null;
    ctx.wantsJson = /application\/json/.test(req.headers.accept || '');

    if (!person) {
      if (!email) {
        const msg = config.dev
          ? 'You are signed out. Pick a person under Development tools to sign in.'
          : 'Sign in through your company sign-in page.';
        return reply(ctx, 401, { title: 'Sign in', body: html`<h1>Sign in</h1><p>${msg}</p>`, json: { error: msg } });
      }
      const msg = 'Ask an admin to add you.';
      return reply(ctx, 403, { title: 'Ask an admin to add you', body: html`<h1>${msg}</h1><p class="muted">You are signed in as ${email}, which isn't an active person in the knowledge base.</p>`, json: { error: msg } });
    }

    if (method === 'POST') ctx.form = await readForm(req);

    // ----- Routes -----
    if (method === 'GET' && path === '/') return searchScreens.home(ctx);
    if (path === '/collections' || path.startsWith('/collections/') || path === '/my-cards' || path.startsWith('/cards/')) {
      if (cardScreens.route(ctx)) return;
      return notFound(ctx);
    }
    if (method === 'GET' && path === '/insights') {
      if (!requireAdmin(ctx)) return;
      return insightScreens.insightsPage(ctx);
    }

    if (path === '/admin' || path.startsWith('/admin/')) {
      if (!requireAdmin(ctx)) return;
      return adminRoutes(ctx);
    }

    return notFound(ctx);
  }

  // ---------- helpers ----------

  function send(res, status, type, body, headers = {}) {
    res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', ...headers });
    res.end(body);
  }

  function reply(ctx, status, { title, body, active = '', json }) {
    if (ctx.wantsJson && json) return send(ctx.res, status, 'application/json', JSON.stringify(json));
    return send(ctx.res, status, 'text/html', page(ctx, { title, body: String(body), active }));
  }

  function redirect(res, location, headers = {}) {
    res.writeHead(303, { location, 'cache-control': 'no-store', ...headers });
    res.end();
  }

  function notFound(ctx) {
    return reply(ctx, 404, { title: 'Not found', body: html`<h1>Not found</h1>`, json: { error: 'Not found' } });
  }

  function requireAdmin(ctx) {
    if (ctx.person.is_admin) return true;
    reply(ctx, 403, { title: 'Admins only', active: 'admin', body: html`<h1>Admins only</h1><p class="muted">Ask an admin if you need something changed here.</p>`, json: { error: 'Admins only' } });
    return false;
  }

  function readRaw(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > 1_000_000) { reject(new Error('Body too large')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function readForm(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > 1_000_000) { reject(new Error('Body too large')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const type = req.headers['content-type'] || '';
        if (type.includes('application/json')) {
          try { resolve(JSON.parse(text || '{}')); } catch { resolve({}); }
          return;
        }
        const out = {};
        for (const [k, v] of new URLSearchParams(text)) {
          if (k in out) out[k] = [].concat(out[k], v);
          else out[k] = v;
        }
        resolve(out);
      });
      req.on('error', reject);
    });
  }

  function safeBack(v) {
    const s = typeof v === 'string' ? v : '/';
    return s.startsWith('/') && !s.startsWith('//') ? s : '/';
  }

  function renderDevToolbar(ctx) {
    const people = db.prepare('SELECT name, email, active, is_admin, slack_user_id FROM person ORDER BY name').all();
    let lastOutput = null;
    try { lastOutput = JSON.parse(getMeta(db, DEV_OUTPUT_KEY) || 'null'); } catch { lastOutput = null; }
    return String(devToolbar({
      people,
      signedInEmail: ctx.email,
      nowMs: clock.nowMs(),
      timeZone: clock.timeZone(),
      back: ctx.url.pathname + ctx.url.search,
      lastOutput,
      unlinkedSlackUser: UNLINKED_SLACK_USER,
    }));
  }

  /** Development: send a real, signed request to our own /api/slack/command (section 13). */
  async function slackTest(form) {
    const userId = String(form.user_id || UNLINKED_SLACK_USER);
    const text = String(form.text ?? '');
    const mode = ['signed', 'wrong', 'old'].includes(form.mode) ? form.mode : 'signed';
    const secret = config.slackSigningSecret || 'dev-signing-secret';
    const timestamp = String(Math.floor(clock.nowMs() / 1000) - (mode === 'old' ? 600 : 0));
    const rawBody = new URLSearchParams({
      token: 'deprecated-verification-token', team_id: 'T0DEVTEST', team_domain: 'pinecrest-dev',
      channel_id: 'C0DEVTEST', channel_name: 'dev-test', user_id: userId, user_name: userId.toLowerCase(),
      command: '/kb', text, api_app_id: 'A0DEVTEST',
      response_url: 'https://hooks.slack.com/commands/T0DEVTEST/0/dev-tester', trigger_id: '0.0.dev',
    }).toString();
    const signature = slackSignature(mode === 'wrong' ? `${secret}-wrong` : secret, timestamp, rawBody);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/slack/command`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signature },
      body: rawBody,
    });
    const bodyText = await res.text();
    let json = null;
    try { json = JSON.parse(bodyText); } catch { json = null; }
    return { status: res.status, json, body: bodyText, user_id: userId, text, mode };
  }

  // ---------- development toolbar ----------

  function wantsJson(req) {
    return /application\/json/.test(req.headers.accept || '');
  }

  async function handleDev(req, res, path, method) {
    if (method !== 'POST') return send(res, 405, 'text/plain', 'Use POST.');
    const form = await readForm(req);
    const back = safeBack(form.back);
    const cookieOpts = 'Path=/; HttpOnly; SameSite=Lax';
    switch (path) {
      case '/dev/sign-in': {
        const email = String(form.email || '').trim().toLowerCase();
        if (!email) return redirect(res, back, { 'set-cookie': `${DEV_COOKIE}=; ${cookieOpts}; Max-Age=0` });
        return redirect(res, back, { 'set-cookie': `${DEV_COOKIE}=${encodeURIComponent(makeDevCookieValue(email, config.sessionSecret))}; ${cookieOpts}` });
      }
      case '/dev/sign-out':
        return redirect(res, back, { 'set-cookie': `${DEV_COOKIE}=; ${cookieOpts}; Max-Age=0` });
      case '/dev/clock': {
        const date = String(form.date || '');
        const time = String(form.time || '').slice(0, 5);
        if (!isDateString(date) || !isTimeString(time)) return send(res, 400, 'text/plain', 'Pick a date and a time.');
        clock.setLocal(date, time);
        return redirect(res, back);
      }
      case '/dev/clock/plus-day':
        clock.plusDay();
        return redirect(res, back);
      case '/dev/reset':
        loadSeed(db);
        return redirect(res, back);
      case '/dev/run-job': {
        // The same job as /api/cron/tick, with the development clock.
        const summary = await runScheduledJob({ db, clock, outbox });
        const line = describeJobRun(summary, clock.timeZone());
        setMeta(db, DEV_OUTPUT_KEY, JSON.stringify({ title: 'Run scheduled job now', text: line }));
        if (wantsJson(req)) return send(res, 200, 'application/json', JSON.stringify({ ok: true, ...summary, message: line }));
        return redirect(res, back);
      }
      case '/dev/slack-test': {
        const r = await slackTest(form);
        const modeLabel = { signed: 'Signed', wrong: 'Wrong signature', old: 'Timestamp 10 minutes old' }[r.mode];
        const shown = r.json
          ? `response_type: ${r.json.response_type}\n\n${r.json.text}\n\nJSON: ${JSON.stringify(r.json)}`
          : r.body;
        const text = `${modeLabel} request as ${r.user_id}: /kb ${r.text}\nHTTP ${r.status}\n${shown}`;
        setMeta(db, DEV_OUTPUT_KEY, JSON.stringify({ title: 'Slack command tester', text }));
        if (wantsJson(req)) return send(res, 200, 'application/json', JSON.stringify({ status: r.status, reply: r.json, body: r.body }));
        return redirect(res, back);
      }
      default:
        return send(res, 404, 'text/plain', 'Not found');
    }
  }

  // ---------- pages ----------

  function adminNav(on) {
    const items = [['people', '/admin/people', 'People'], ['collections', '/admin/collections', 'Collections'], ['outbox', '/admin/outbox', 'Outbox'], ['export', '/admin/export', 'Export']];
    return html`<nav class="sub" aria-label="Admin">${items.map(([k, href, label]) => html`<a href="${href}"${k === on ? raw(' class="on" aria-current="page"') : ''}>${label}</a>`)}</nav>`;
  }

  function teams() {
    return db.prepare('SELECT * FROM team ORDER BY name COLLATE NOCASE').all();
  }

  function teamOptions(selectedId) {
    return teams().map((t) => html`<option value="${t.id}"${t.id === selectedId ? raw(' selected') : ''}>${t.name}</option>`);
  }

  function slackCell(p) {
    if (p.slack_user_id) return html`${p.slack_user_id}`;
    if (p.slack_lookup_error) return html`<span class="inactive">${p.slack_lookup_error}</span>`;
    return html`<span class="muted">not linked</span>`;
  }

  function notice(ctx) {
    return okBox(NOTICES[ctx.url.searchParams.get('done')] || '');
  }

  function peoplePage(ctx, { error = '', values = {}, teamError = '', slackError = '', slackOk = '', status = 200 } = {}) {
    const people = db.prepare(`SELECT p.*, t.name AS team_name FROM person p JOIN team t ON t.id = p.team_id
      ORDER BY p.name COLLATE NOCASE`).all();
    const teamRows = teams().map((t) => ({ ...t, ...ops.teamUsage(db, t.id) }));
    const body = html`<h1>Admin</h1>
${adminNav('people')}
${notice(ctx)}
${alertBox(error)}
<h2>People</h2>
<table class="list" id="people">
<thead><tr><th>Name</th><th>Email</th><th>Team</th><th>Admin</th><th>Active</th><th>Slack</th><th></th></tr></thead>
<tbody>
${people.map((p) => html`<tr data-person="${p.email}">
  <td data-label="Name"><a href="/admin/people/${p.id}">${p.name}</a></td>
  <td data-label="Email">${p.email}</td>
  <td data-label="Team">${p.team_name}</td>
  <td data-label="Admin">${p.is_admin ? 'admin' : raw('<span class="muted">no</span>')}</td>
  <td data-label="Active">${p.active ? 'active' : raw('<span class="inactive">inactive</span>')}</td>
  <td data-label="Slack">${slackCell(p)}</td>
  <td>
    <a class="button secondary" href="/admin/people/${p.id}">Edit</a>
    <form class="inline" method="post" action="/admin/people/${p.id}/${p.active ? 'deactivate' : 'reactivate'}">
      <button type="submit" class="${p.active ? 'danger' : 'secondary'}">${p.active ? 'Deactivate' : 'Reactivate'}</button>
    </form>
  </td>
</tr>`)}
</tbody>
</table>
<p class="muted">${people.filter((p) => p.active).length} active, ${people.filter((p) => !p.active).length} inactive.</p>

<h2 id="slack">Slack</h2>
${alertBox(slackError)}
${okBox(slackOk)}
<form class="row" method="post" action="/admin/people/link-slack">
  <button type="submit" class="secondary">Link Slack accounts</button>
  <span class="muted">Looks up each active person without a Slack user ID by their email (needs SLACK_BOT_TOKEN).</span>
</form>

<h2>Add a person</h2>
<form class="panel" method="post" action="/admin/people">
  ${personFields(values)}
  <div class="row"><button type="submit">Add person</button></div>
</form>

<h2 id="teams">Teams</h2>
${alertBox(teamError)}
<table class="list">
<thead><tr><th>Team</th><th>People</th><th>Collections</th><th></th></tr></thead>
<tbody>
${teamRows.map((t) => html`<tr data-team="${t.name}">
  <td data-label="Team">
    <form class="row" method="post" action="/admin/teams/${t.id}" style="margin:0">
      <input type="text" name="name" value="${t.name}" aria-label="Team name" maxlength="40" required>
      <button type="submit" class="secondary">Rename</button>
    </form>
  </td>
  <td data-label="People">${t.people}</td>
  <td data-label="Collections">${t.collections}</td>
  <td><form class="inline" method="post" action="/admin/teams/${t.id}/delete"><button type="submit" class="danger">Delete</button></form></td>
</tr>`)}
</tbody>
</table>
<form class="row" method="post" action="/admin/teams">
  <input type="text" name="name" placeholder="New team name" aria-label="New team name" maxlength="40" required>
  <button type="submit">Add team</button>
</form>`;
    return reply(ctx, status, { title: 'Admin · People', active: 'admin', body });
  }

  function personFields(v) {
    return html`
  <label for="pf-name">Name</label>
  <input id="pf-name" type="text" name="name" value="${v.name ?? ''}" maxlength="80" required>
  <label for="pf-email">Email</label>
  <input id="pf-email" type="email" name="email" value="${v.email ?? ''}" required>
  <label for="pf-team">Team</label>
  <select id="pf-team" name="team_id" required><option value="">Pick a team</option>${teamOptions(v.team_id)}</select>
  <label class="check"><input type="checkbox" name="is_admin" value="1"${v.is_admin && v.is_admin !== '0' ? raw(' checked') : ''}> Admin</label>
  <label for="pf-slack">Slack user ID <span class="muted">(optional, e.g. U0ABC123)</span></label>
  <input id="pf-slack" type="text" name="slack_user_id" value="${v.slack_user_id ?? ''}" maxlength="21">`;
  }

  function personPage(ctx, p, { error = '', values = null, status = 200 } = {}) {
    const v = values || p;
    const body = html`<h1>Admin</h1>
${adminNav('people')}
${notice(ctx)}
${alertBox(error)}
<h2>Edit ${p.name}</h2>
<p>${p.active ? 'Active' : raw('<span class="inactive">Inactive</span>')} · Slack: ${slackCell(p)}</p>
<form class="panel" method="post" action="/admin/people/${p.id}">
  ${personFields(v)}
  <div class="row"><button type="submit">Save</button> <a href="/admin/people">Back to people</a></div>
</form>
<form method="post" action="/admin/people/${p.id}/${p.active ? 'deactivate' : 'reactivate'}">
  <button type="submit" class="${p.active ? 'danger' : 'secondary'}">${p.active ? 'Deactivate' : 'Reactivate'} ${p.name}</button>
</form>`;
    return reply(ctx, status, { title: `Admin · ${p.name}`, active: 'admin', body });
  }

  function visibilityText(c) {
    if (c.visibility === 'everyone') return 'everyone';
    const names = db.prepare(`SELECT t.name FROM collection_team ct JOIN team t ON t.id = ct.team_id
      WHERE ct.collection_id = ? ORDER BY t.name COLLATE NOCASE`).all(c.id).map((r) => r.name);
    return names.join(', ');
  }

  function editorsText(collectionId) {
    const eds = ops.collectionEditors(db, collectionId);
    if (!eds.length) return html`<span class="muted">no editors</span>`;
    return eds.map((e, i) => html`${i ? ', ' : ''}${e.name}${e.active ? '' : ' (inactive)'}`);
  }

  function collectionFields(v) {
    const selected = new Set([].concat(v.team_ids || []));
    return html`
  <label for="cf-name">Name</label>
  <input id="cf-name" type="text" name="name" value="${v.name ?? ''}" maxlength="60" required>
  <label for="cf-desc">Description <span class="muted">(optional, up to 300 characters)</span></label>
  <textarea id="cf-desc" name="description" rows="2" maxlength="300">${v.description ?? ''}</textarea>
  <fieldset>
    <legend>Who can see it</legend>
    <label class="check"><input type="radio" name="visibility" value="everyone"${v.visibility !== 'teams' ? raw(' checked') : ''}> Everyone</label>
    <label class="check"><input type="radio" name="visibility" value="teams"${v.visibility === 'teams' ? raw(' checked') : ''}> Only these teams:</label>
    <div style="padding-left:1.6rem">
      ${teams().map((t) => html`<label class="check"><input type="checkbox" name="team_ids" value="${t.id}"${selected.has(t.id) ? raw(' checked') : ''}> ${t.name}</label>`)}
    </div>
  </fieldset>`;
  }

  function collectionsPage(ctx, { error = '', values = {}, status = 200 } = {}) {
    const cols = db.prepare('SELECT * FROM collection ORDER BY name COLLATE NOCASE').all();
    const body = html`<h1>Admin</h1>
${adminNav('collections')}
${notice(ctx)}
${alertBox(error)}
<h2>Collections</h2>
<table class="list" id="collections">
<thead><tr><th>Name</th><th>Description</th><th>Visible to</th><th>Editors</th><th></th></tr></thead>
<tbody>
${cols.map((c) => html`<tr data-collection="${c.name}">
  <td data-label="Name"><a href="/admin/collections/${c.id}">${c.name}</a></td>
  <td data-label="Description">${c.description || raw('<span class="muted">–</span>')}</td>
  <td data-label="Visible to">${visibilityText(c)}</td>
  <td data-label="Editors">${editorsText(c.id)}</td>
  <td><a class="button secondary" href="/admin/collections/${c.id}">Edit</a></td>
</tr>`)}
</tbody>
</table>

<h2>New collection</h2>
<form class="panel" method="post" action="/admin/collections">
  ${collectionFields(values)}
  <div class="row"><button type="submit">Create collection</button></div>
</form>`;
    return reply(ctx, status, { title: 'Admin · Collections', active: 'admin', body });
  }

  function collectionPage(ctx, c, { error = '', values = null, status = 200 } = {}) {
    const v = values || { ...c, team_ids: ops.collectionTeamIds(db, c.id) };
    const editors = ops.collectionEditors(db, c.id);
    const editorIds = new Set(editors.map((e) => e.id));
    const candidates = db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY name COLLATE NOCASE').all().filter((p) => !editorIds.has(p.id));
    const cardCount = db.prepare('SELECT COUNT(*) AS n FROM card WHERE collection_id = ?').get(c.id).n;
    const body = html`<h1>Admin</h1>
${adminNav('collections')}
${notice(ctx)}
${alertBox(error)}
<h2>Edit ${c.name}</h2>
<form class="panel" method="post" action="/admin/collections/${c.id}">
  ${collectionFields(v)}
  <div class="row"><button type="submit">Save</button> <a href="/admin/collections">Back to collections</a></div>
</form>

<h2>Editors</h2>
<table class="list" id="editors">
<tbody>
${editors.length ? editors.map((e) => html`<tr>
  <td data-label="Editor">${e.name}${e.active ? '' : raw(' <span class="inactive">(inactive)</span>')}</td>
  <td><form class="inline" method="post" action="/admin/collections/${c.id}/editors/${e.id}/remove"><button type="submit" class="danger">Remove</button></form></td>
</tr>`) : html`<tr><td class="muted">No editors yet.</td></tr>`}
</tbody>
</table>
<form class="row" method="post" action="/admin/collections/${c.id}/editors">
  <label for="add-editor" style="margin:0">Add editor</label>
  <select id="add-editor" name="person_id" required style="width:auto">
    <option value="">Pick a person</option>
    ${candidates.map((p) => html`<option value="${p.id}">${p.name}</option>`)}
  </select>
  <button type="submit">Add editor</button>
</form>

<h2>Delete</h2>
<p class="muted">${cardCount === 1 ? '1 card is' : `${cardCount} cards are`} in this collection. Only a collection without cards can be deleted.</p>
<form method="post" action="/admin/collections/${c.id}/delete"><button type="submit" class="danger">Delete ${c.name}</button></form>`;
    return reply(ctx, status, { title: `Admin · ${c.name}`, active: 'admin', body });
  }

  /** Run an admin action; on success redirect, on a UserError re-render with the message. */
  function act(ctx, fn, { ok, onError }) {
    try {
      fn();
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      if (err.status === 404) return notFound(ctx);
      if (ctx.wantsJson) return send(ctx.res, err.status, 'application/json', JSON.stringify({ error: err.message }));
      return onError(err.message, err.status);
    }
    if (ctx.wantsJson) return send(ctx.res, 200, 'application/json', JSON.stringify({ ok: true }));
    return redirect(ctx.res, typeof ok === 'function' ? ok() : ok);
  }

  function adminRoutes(ctx) {
    const { path, method, form } = ctx;
    let m;

    if (method === 'GET' && path === '/admin') return redirect(ctx.res, '/admin/people');
    if (method === 'GET' && path === '/admin/people') return peoplePage(ctx);
    if (method === 'GET' && path === '/admin/collections') return collectionsPage(ctx);
    if (method === 'GET' && path === '/admin/export') return insightScreens.exportPage(ctx, adminNav);
    if (method === 'GET' && path === '/admin/export/cards.csv') return insightScreens.cardsCsv(ctx);

    if (method === 'GET' && path === '/admin/outbox') return outboxScreens.outboxPage(ctx, adminNav);
    if (method === 'GET' && (m = /^\/admin\/outbox\/([^/]+)$/.exec(path))) return outboxScreens.notificationPage(ctx, adminNav, m[1]);

    if (method === 'POST' && path === '/admin/people/link-slack') {
      return linkSlackAccounts({ db, token: config.slackBotToken, apiBase: config.slackApiBase, fetchImpl: deps.fetchImpl || fetch })
        .then((r) => {
          const message = describeLinkResult(r);
          if (!r.configured) {
            if (ctx.wantsJson) return send(ctx.res, 400, 'application/json', JSON.stringify({ error: message }));
            return peoplePage(ctx, { slackError: message, status: 400 });
          }
          if (ctx.wantsJson) return send(ctx.res, 200, 'application/json', JSON.stringify({ ok: true, message, linked: r.linked, failed: r.failed }));
          return peoplePage(ctx, { slackOk: message });
        });
    }

    if (method === 'POST' && path === '/admin/people') {
      return act(ctx, () => ops.addPerson(db, form), {
        ok: '/admin/people?done=person-added',
        onError: (error, status) => peoplePage(ctx, { error, values: form, status }),
      });
    }
    if ((m = /^\/admin\/people\/([^/]+)$/.exec(path))) {
      const p = ops.getPerson(db, m[1]);
      if (!p) return notFound(ctx);
      if (method === 'GET') return personPage(ctx, p);
      if (method === 'POST') {
        return act(ctx, () => ops.updatePerson(db, p.id, form), {
          ok: `/admin/people/${p.id}?done=person-saved`,
          onError: (error, status) => personPage(ctx, p, { error, values: form, status }),
        });
      }
    }
    if (method === 'POST' && (m = /^\/admin\/people\/([^/]+)\/(deactivate|reactivate)$/.exec(path))) {
      const active = m[2] === 'reactivate';
      return act(ctx, () => ops.setPersonActive(db, m[1], active), {
        ok: `/admin/people?done=person-${active ? 'reactivated' : 'deactivated'}`,
        onError: (error, status) => peoplePage(ctx, { error, status }),
      });
    }

    if (method === 'POST' && path === '/admin/teams') {
      return act(ctx, () => ops.addTeam(db, form), {
        ok: '/admin/people?done=team-added#teams',
        onError: (error, status) => peoplePage(ctx, { teamError: error, status }),
      });
    }
    if (method === 'POST' && (m = /^\/admin\/teams\/([^/]+)$/.exec(path))) {
      return act(ctx, () => ops.renameTeam(db, m[1], form), {
        ok: '/admin/people?done=team-renamed#teams',
        onError: (error, status) => peoplePage(ctx, { teamError: error, status }),
      });
    }
    if (method === 'POST' && (m = /^\/admin\/teams\/([^/]+)\/delete$/.exec(path))) {
      return act(ctx, () => ops.deleteTeam(db, m[1]), {
        ok: '/admin/people?done=team-deleted#teams',
        onError: (error, status) => peoplePage(ctx, { teamError: error, status }),
      });
    }

    if (method === 'POST' && path === '/admin/collections') {
      let created = null;
      return act(ctx, () => { created = ops.createCollection(db, form); }, {
        ok: () => `/admin/collections/${created.id}?done=collection-created`,
        onError: (error, status) => collectionsPage(ctx, { error, values: form, status }),
      });
    }
    if ((m = /^\/admin\/collections\/([^/]+)$/.exec(path))) {
      const c = ops.getCollection(db, m[1]);
      if (!c) return notFound(ctx);
      if (method === 'GET') return collectionPage(ctx, c);
      if (method === 'POST') {
        return act(ctx, () => ops.updateCollection(db, c.id, form), {
          ok: `/admin/collections/${c.id}?done=collection-saved`,
          onError: (error, status) => collectionPage(ctx, c, { error, values: form, status }),
        });
      }
    }
    if (method === 'POST' && (m = /^\/admin\/collections\/([^/]+)\/delete$/.exec(path))) {
      const c = ops.getCollection(db, m[1]);
      if (!c) return notFound(ctx);
      return act(ctx, () => ops.deleteCollection(db, c.id), {
        ok: '/admin/collections?done=collection-deleted',
        onError: (error, status) => collectionPage(ctx, c, { error, status }),
      });
    }
    if (method === 'POST' && (m = /^\/admin\/collections\/([^/]+)\/editors$/.exec(path))) {
      const c = ops.getCollection(db, m[1]);
      if (!c) return notFound(ctx);
      return act(ctx, () => ops.addEditor(db, c.id, form.person_id), {
        ok: `/admin/collections/${c.id}?done=editor-added`,
        onError: (error, status) => collectionPage(ctx, c, { error, status }),
      });
    }
    if (method === 'POST' && (m = /^\/admin\/collections\/([^/]+)\/editors\/([^/]+)\/remove$/.exec(path))) {
      const c = ops.getCollection(db, m[1]);
      if (!c) return notFound(ctx);
      return act(ctx, () => ops.removeEditor(db, c.id, m[2]), {
        ok: `/admin/collections/${c.id}?done=editor-removed`,
        onError: (error, status) => collectionPage(ctx, c, { error, status }),
      });
    }

    return notFound(ctx);
  }

  return {
    server, db, clock, config, outbox,
    close: () => new Promise((r) => {
      server.close(() => { outbox.idle().finally(() => { db.close(); r(); }); });
      server.closeAllConnections();
    }),
  };
}

export { esc };
