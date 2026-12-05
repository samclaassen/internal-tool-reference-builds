'use strict';
// HTTP application: admin screens under /admin on the same server as the short
// domain's public paths (the redirect, the not-found page and the root redirect).
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('./db');
const { createClock } = require('./clock');
const { getSettings, companyDomain, qrTarget } = require('./store');
const { seed, resetToSeed, TEAM_TZ } = require('./seed');
const { nineAmOnDayOf, parseLocalDateTime, toLocalInput, DAY_MS, HOUR_MS } = require('./time');
const auth = require('./auth');
const R = require('./rules');
const L = require('./links');
const A = require('./admin');
const V = require('./views');
const PUB = require('./redirect');
const REP = require('./reports');
const QR = require('./qr');
const QRR = require('./qr-render');
const JOBS = require('./jobs');

const ASSETS = {
  'app.css': { type: 'text/css; charset=utf-8', body: fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css')) },
  'app.js': { type: 'text/javascript; charset=utf-8', body: fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js')) },
};

function createApp(opts = {}) {
  const env = opts.env ?? process.env.NODE_ENV ?? 'development';
  const isDev = env !== 'production';
  const port = Number(opts.port ?? process.env.PORT ?? 3100);
  const dbPath = opts.dbPath ?? process.env.DB_PATH ?? path.join(__dirname, '..', 'data', 'link-shortener.db');
  const db = openDb(dbPath);
  const clock = createClock(db, { enabled: isDev });
  const app = {
    env, isDev, port, db, clock, quiet: !!opts.quiet,
    appName: opts.appName ?? process.env.APP_NAME ?? 'Northwind links',
    // Section 10: the daily job endpoint needs this secret in a header.
    cronSecret: opts.cronSecret ?? process.env.CRON_SECRET ?? '',
    // R7: trust X-Forwarded-For only behind a proxy you run (TRUST_PROXY=1).
    trustProxy: opts.trustProxy ?? process.env.TRUST_PROXY === '1',
    // Country comes from the host's geolocation header when it sends one.
    countryHeaders: (opts.countryHeaders ?? (process.env.GEO_COUNTRY_HEADER ? process.env.GEO_COUNTRY_HEADER.split(',') : PUB.DEFAULT_COUNTRY_HEADERS))
      .map((h) => h.trim().toLowerCase()).filter(Boolean),
    baseUrl() {
      const configured = opts.appUrl ?? process.env.APP_URL;
      if (configured) return configured.replace(/\/+$/, '');
      if (isDev) return `http://localhost:${this.port}`;
      return `https://${getSettings(db).short_domain}`;
    },
  };
  app.hasher = PUB.createVisitorHasher();
  app.recorder = PUB.createRecorder(app);
  // First start: load the seed (section 14) so there is an admin to sign in.
  if (!getSettings(db)) {
    const seedNow = nineAmOnDayOf(new Date(), TEAM_TZ);
    seed(db, seedNow);
    if (isDev) clock.setTo(seedNow);
  }
  app.handler = (req, res) => {
    handle(app, req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) sendText(res, 500, 'Something went wrong.');
      else res.end();
    });
  };
  return app;
}

// ---- HTTP helpers ------------------------------------------------------------------

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'");
}

function sendHtml(res, status, body, req) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(req && req.method === 'HEAD' ? undefined : String(body));
}
function sendText(res, status, text) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(text);
}
function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}
function redirect(res, location, status = 303) {
  res.statusCode = status;
  res.setHeader('Location', location);
  res.end();
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}

function cookie(app, name, value, { maxAge } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/admin', 'HttpOnly', 'SameSite=Lax'];
  if (!app.isDev) parts.push('Secure');
  if (maxAge != null) parts.push(`Max-Age=${maxAge}`);
  return parts.join('; ');
}

function addCookie(res, c) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : [c]);
}

function setFlash(app, res, text, kind = 'ok') {
  addCookie(res, cookie(app, 'ls_flash', Buffer.from(JSON.stringify({ text, kind })).toString('base64url'), { maxAge: 60 }));
}

async function readBody(req) {
  if (req.method !== 'POST') return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw Object.assign(new Error('Request too large'), { status: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const type = String(req.headers['content-type'] || '');
  if (type.includes('application/json')) {
    try { const o = JSON.parse(text || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

const safeReturn = (p) => (typeof p === 'string' && p.startsWith('/admin') && !p.startsWith('//') ? p : '/admin/links');

// ---- Request handling ------------------------------------------------------------------

async function handle(app, req, res) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return sendText(res, 400, 'Bad request.'); }
  const p = url.pathname;

  if (p === '/health') return sendText(res, 200, 'ok');
  // Section 10: the daily job, for a scheduler. "api" is a reserved slug, so this never hides a short link.
  if (p === '/api/cron/daily') return cronRoute(app, req, res);
  // Public short-domain paths: section 7. No cookies, no session lookup.
  if (p !== '/admin' && !p.startsWith('/admin/')) return PUB.handlePublic(app, req, res, url);
  securityHeaders(res);

  const asset = /^\/admin\/assets\/([a-z.]+)$/.exec(p);
  if (asset && ASSETS[asset[1]]) {
    res.setHeader('Content-Type', ASSETS[asset[1]].type);
    res.setHeader('Cache-Control', 'no-cache');
    return res.end(ASSETS[asset[1]].body);
  }

  const cookies = parseCookies(req.headers.cookie);
  const sess = auth.loadSession(app, cookies.ls_session);
  const settings = getSettings(app.db);
  let flash = null;
  if (cookies.ls_flash) {
    try { flash = JSON.parse(Buffer.from(cookies.ls_flash, 'base64url').toString('utf8')); } catch { flash = null; }
    addCookie(res, cookie(app, 'ls_flash', '', { maxAge: 0 }));
  }
  const ctx = {
    app, req, res, url, settings, flash,
    path: p + url.search,
    companyDomain: companyDomain(settings),
    user: sess?.user || null,
    session: sess?.session || null,
    csrf: sess?.session?.csrf || null,
    rawSession: cookies.ls_session,
  };
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  let body;
  try { body = await readBody(req); } catch (err) { return sendText(res, err.status || 400, err.message); }
  ctx.body = body;

  try {
    // Development tools.
    if (p.startsWith('/admin/dev/')) {
      if (!app.isDev || method !== 'POST') return sendHtml(res, 404, V.errorPage(ctx, 404, 'Not found.'), req);
      return devRoute(app, ctx, p, body);
    }

    // Sign-in routes (no session needed).
    if (p === '/admin/sign-in') {
      if (method === 'GET') {
        if (ctx.user && ctx.user.active) return redirect(res, '/admin/links');
        return sendHtml(res, 200, V.signInPage(ctx), req);
      }
      if (method === 'POST') {
        const email = String(body.email || '').trim().toLowerCase();
        const r = auth.requestSignIn(app, email);
        if (!r.ok) return sendHtml(res, 403, V.signInPage(ctx, { email, message: r.message }), req);
        return sendHtml(res, 200, V.signInPage(ctx, { email, sent: true }), req);
      }
    }
    if (p === '/admin/sign-in/verify') {
      if (method === 'GET') {
        const token = url.searchParams.get('token') || '';
        const row = auth.peekToken(app, token);
        return sendHtml(res, row ? 200 : 400, V.verifyPage(ctx, row ? { email: row.email, token } : { error: 'This sign-in link has expired or was already used. Request a new one.' }), req);
      }
      if (method === 'POST') {
        const r = auth.consumeToken(app, body.token);
        if (r.error) return sendHtml(res, r.error === auth.NOT_A_USER ? 403 : 400, V.verifyPage(ctx, { error: r.error }), req);
        auth.destroySession(app, ctx.rawSession);
        addCookie(res, cookie(app, 'ls_session', auth.createSession(app, r.user.id), { maxAge: auth.SESSION_TTL_MS / 1000 }));
        return redirect(res, '/admin/links');
      }
    }
    if (p === '/admin/sign-out' && method === 'POST') {
      auth.destroySession(app, ctx.rawSession);
      addCookie(res, cookie(app, 'ls_session', '', { maxAge: 0 }));
      return redirect(res, '/admin/sign-in');
    }

    // Outbox: a development tool in development (no sign-in needed); admins only in production.
    if (p === '/admin/outbox' && method === 'GET' && app.isDev && !(ctx.user && ctx.user.active)) {
      const filters = outboxFilters(url);
      return sendHtml(res, 200, V.outboxPage(ctx, { rows: A.listOutbox(app.db, filters), redact: false, filters, scope: 'all',
        kinds: A.outboxKinds(app.db) }), req);
    }

    // Everything else needs a signed-in, active user.
    if (!ctx.session) {
      if (url.pathname === '/admin/links/preview') return sendJson(res, 401, { error: 'Sign in first.' });
      return method === 'GET' ? redirect(res, '/admin/sign-in', 302) : sendHtml(res, 401, V.signInPage(ctx, { message: 'Sign in first.' }), req);
    }
    if (!ctx.user || !ctx.user.active) {
      return sendHtml(res, 403, V.notAUserPage(ctx, auth.NOT_A_USER), req);
    }
    if (method !== 'GET') {
      const token = body._csrf || req.headers['x-csrf-token'];
      if (token !== ctx.csrf) return sendHtml(res, 403, V.errorPage(ctx, 403, 'This form expired. Go back, reload the page and try again.'), req);
    }
    return await appRoute(app, ctx, method, p, body);
  } catch (err) {
    if (err.status === 403 || err.status === 404 || err.status === 409) {
      if (p === '/admin/links/preview') return sendJson(res, err.status, { error: err.message });
      return sendHtml(res, err.status, V.errorPage(ctx, err.status, err.message), req);
    }
    throw err;
  }
}

// POST (or GET, which is what Vercel Cron sends) /api/cron/daily with the
// CRON_SECRET header. Responds with a JSON summary of what was sent.
function cronRoute(app, req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: 'Use GET or POST.' });
  }
  const check = JOBS.checkCronSecret(app.cronSecret, req.headers);
  if (!check.ok) return sendJson(res, check.status, { error: check.error });
  req.resume(); // the body is not used
  const summary = JOBS.runDailyJob(app, { trigger: 'cron', actor: 'system' });
  return sendJson(res, 200, { ok: true, ...summary });
}

function devRoute(app, ctx, p, body) {
  const { res } = ctx;
  const back = safeReturn(body.return_to);
  if (p === '/admin/dev/sign-in-as') {
    const user = app.db.prepare('SELECT * FROM users WHERE id = ?').get(String(body.user_id || ''));
    if (!user) return redirect(res, back);
    auth.destroySession(app, ctx.rawSession);
    addCookie(res, cookie(app, 'ls_session', auth.createSession(app, user.id), { maxAge: auth.SESSION_TTL_MS / 1000 }));
    setFlash(app, res, `Signed in as ${user.name}${user.active ? '' : ' (inactive)'}.`);
    return redirect(res, back.startsWith('/admin/sign-in') ? '/admin/links' : back);
  }
  if (p === '/admin/dev/clock') {
    const tz = ctx.settings.time_zone;
    if (body.action === 'set') {
      const d = parseLocalDateTime(body.at, tz);
      if (!d) { setFlash(app, res, 'Enter a date and time to set the clock.', 'error'); return redirect(res, back); }
      app.clock.setTo(d);
    } else {
      const m = /^(\d+)([hd])$/.exec(String(body.amount || ''));
      if (!m || Number(m[1]) <= 0) { setFlash(app, res, 'Choose how far to move the clock.', 'error'); return redirect(res, back); }
      app.clock.forward(Number(m[1]) * (m[2] === 'h' ? HOUR_MS : DAY_MS));
    }
    setFlash(app, res, `Clock set to ${toLocalInput(app.clock.now(), tz).replace('T', ' ')} (${tz}).`);
    return redirect(res, back);
  }
  if (p === '/admin/dev/run-daily-job') {
    const summary = JOBS.runDailyJob(app, { trigger: 'dev', actor: ctx.user?.id || 'system' });
    setFlash(app, res, JOBS.summaryText(summary));
    return redirect(res, back);
  }
  if (p === '/admin/dev/reset') {
    const seedNow = resetToSeed(app);
    setFlash(app, res, `Reset to seed data. Clock set to ${toLocalInput(seedNow, TEAM_TZ).replace('T', ' ')} (${TEAM_TZ}).`);
    return redirect(res, back);
  }
  return sendHtml(res, 404, V.errorPage(ctx, 404, 'Not found.'), ctx.req);
}

const FILTER_KEYS = ['q', 'campaign', 'owner', 'source', 'medium', 'status'];
const outboxFilters = (url) => ({ kind: url.searchParams.get('kind') || '', status: url.searchParams.get('status') || '', q: url.searchParams.get('q') || '' });
const linkFilters = (url) => Object.fromEntries(FILTER_KEYS.map((k) => [k, url.searchParams.get(k) || '']));

function defaultExportRange(app, tz) {
  const w = REP.lastNDays(app.clock.now(), tz, 30);
  return { from: w.from, to: w.to };
}

function sendCsv(ctx, filename, csv) {
  const { res, req } = ctx;
  const body = Buffer.from(csv, 'utf8');
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', String(body.length));
  res.end(req.method === 'HEAD' ? undefined : body);
}

function linkOptions(db) {
  return {
    campaigns: A.listCampaigns(db),
    users: A.listUsers(db),
    sources: A.listUtmValues(db, 'source'),
    mediums: A.listUtmValues(db, 'medium'),
    presets: A.listPresets(db),
  };
}

const LINK_INPUT_FIELDS = ['title', 'base_url', 'slug', 'preset_id', 'utm_source', 'utm_medium', 'campaign_id', 'utm_term', 'utm_content', 'expires_at', 'notes', 'owner_id', 'confirm_destination'];
const pickLinkInput = (body) => Object.fromEntries(LINK_INPUT_FIELDS.map((f) => [f, body[f] == null ? '' : String(body[f])]));

function linkToValues(link, tz) {
  return { ...link, preset_id: '', utm_term: link.utm_term || '', utm_content: link.utm_content || '', expires_at_local: toLocalInput(link.expires_at, tz) };
}

function previewFrom(ctx, ev) {
  const slug = ev.values.slug;
  const okSlug = !!slug && !R.slugFormatError(slug);
  return {
    destination: ev.destination,
    short: slug ? `${ctx.settings.short_domain}/${slug}` : '',
    qr: okSlug ? qrTarget(ctx.settings, slug) : '',
    qrUrl: okSlug ? `/admin/qr.svg?slug=${encodeURIComponent(slug)}` : '',
  };
}

// Section 12: a QR code (level M) for the short link with ?qr=1, as SVG or a 1,024-pixel PNG.
function sendQr(ctx, slug, format, download) {
  const { res, req } = ctx;
  const qr = QR.encode(qrTarget(ctx.settings, slug));
  const body = format === 'png' ? QRR.toPng(qr, { pixels: 1024 }) : Buffer.from(QRR.toSvg(qr, { pixels: 1024 }));
  res.statusCode = 200;
  res.setHeader('Content-Type', format === 'png' ? 'image/png' : 'image/svg+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', String(body.length));
  if (download) res.setHeader('Content-Disposition', `attachment; filename="${slug}-qr.${format}"`);
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function appRoute(app, ctx, method, p, body) {
  const { db } = app;
  const { res, req, user } = ctx;
  const tz = ctx.settings.time_zone;
  let m;

  // R5: links whose expiry has passed become expired before any screen reads them.
  PUB.expireDueLinks(app);

  if (p === '/admin' || p === '/admin/') return redirect(res, '/admin/links', 302);

  // Screen 1: Links
  if (p === '/admin/links' && method === 'GET') {
    const filters = linkFilters(ctx.url);
    return sendHtml(res, 200, V.linksPage(ctx, { rows: L.listLinks(app, filters), filters, options: linkOptions(db),
      exportRange: defaultExportRange(app, tz) }), req);
  }

  // Section 12: CSV exports (any signed-in user; the Links filters apply).
  if (p === '/admin/exports/links.csv' && method === 'GET') {
    const rows = L.listLinks(app, linkFilters(ctx.url));
    return sendCsv(ctx, `links-${REP.dayKey(app.clock.now(), tz)}.csv`, REP.linksCsv(app, rows));
  }
  if (p === '/admin/exports/clicks.csv' && method === 'GET') {
    const filters = linkFilters(ctx.url);
    const from = ctx.url.searchParams.get('from') || '';
    const to = ctx.url.searchParams.get('to') || '';
    const r = REP.exportRange(app, from, to);
    if (r.error) {
      return sendHtml(res, 400, V.linksPage(ctx, { rows: L.listLinks(app, filters), filters, options: linkOptions(db),
        exportRange: { from, to, error: r.error } }), req);
    }
    const anyFilter = Object.values(filters).some(Boolean);
    const linkIds = anyFilter ? L.listLinks(app, filters).map((l) => l.id) : null;
    return sendCsv(ctx, `clicks-${r.window.from}-to-${r.window.to}.csv`, REP.clicksCsv(app, r.window, linkIds));
  }

  // Live preview (JSON) for New link and Edit link.
  if (p === '/admin/links/preview' && method === 'POST') {
    let existing = null;
    if (body.link_id) {
      existing = L.getLink(db, String(body.link_id));
      if (!existing) throw new L.NotFound("This link doesn't exist.");
      if (!L.canEditLink(user, existing)) throw new L.Forbidden('You can only edit your own links.');
    }
    const ev = L.evaluateLink(app, user, pickLinkInput(body), existing);
    const pv = previewFrom(ctx, ev);
    const qr = existing ? L.qrConfirmation(app, existing, ev.destination) : null;
    const warnings = qr ? [...ev.warnings, `${qr.message} Saving will ask you to confirm the move to ${qr.to_domain}.`] : ev.warnings;
    return sendJson(res, 200, {
      destination: ev.destination, short: pv.short, warnings, errors: ev.errors, qr_confirmation: qr,
      suggested_slug: ev.suggestedSlug, slug_locked: ev.slugLocked, qr: pv.qr, qr_url: pv.qrUrl,
    });
  }

  // Screen 2: New link
  if (p === '/admin/links/new' && method === 'GET') {
    const values = { owner_id: user.id, base_url: ctx.url.searchParams.get('base_url') || '' };
    return sendHtml(res, 200, V.linkFormPage(ctx, { mode: 'new', values, preview: {}, options: linkOptions(db) }), req);
  }
  if (p === '/admin/links' && method === 'POST') {
    const input = pickLinkInput(body);
    const values = { ...input, expires_at_local: input.expires_at, owner_id: input.owner_id || user.id };
    if (body.intent === 'preview') {
      const ev = L.evaluateLink(app, user, input, null);
      return sendHtml(res, 200, V.linkFormPage(ctx, { mode: 'new', values: { ...values, slug: ev.values.slug }, errors: ev.errors, warnings: ev.warnings,
        preview: { ...previewFrom(ctx, ev), showErrors: true }, options: linkOptions(db) }), req);
    }
    const r = L.createLink(app, user, input);
    if (!r.ok) {
      return sendHtml(res, 422, V.linkFormPage(ctx, { mode: 'new', values, errors: r.errors, warnings: r.warnings,
        preview: { ...previewFrom(ctx, r), showErrors: true }, options: linkOptions(db) }), req);
    }
    setFlash(app, res, `Created ${ctx.settings.short_domain}/${r.link.slug}.${r.warnings.length ? ' The URL already had UTM tags; they were replaced.' : ''}`);
    return redirect(res, '/admin/links');
  }

  // QR preview for New link / Edit link (any valid slug, signed-in users).
  if ((m = /^\/admin\/qr\.(svg|png)$/.exec(p)) && method === 'GET') {
    const slug = R.normalizeSlug(ctx.url.searchParams.get('slug'));
    if (!slug || R.slugFormatError(slug)) return sendText(res, 400, 'Enter a valid slug.');
    return sendQr(ctx, slug, m[1], false);
  }

  // Screen 3 (Phase 2 part): the Link page with QR downloads and change history (R4).
  if ((m = /^\/admin\/links\/([^/]+)$/.exec(p)) && method === 'GET' && m[1] !== 'new' && m[1] !== 'preview') {
    const link = L.getLinkDetail(app, decodeURIComponent(m[1]));
    if (!link) throw new L.NotFound("This link doesn't exist.");
    const changes = L.listChanges(db, link.id);
    const report = REP.linkReport(app, link.id, ctx.url.searchParams.get('days') || 30);
    return sendHtml(res, 200, V.linkPage(ctx, { link, changes, canEdit: L.canEditLink(user, link), lookups: linkOptions(db), report,
      deleteBlocker: L.deleteBlocker(db, link) }), req);
  }
  if ((m = /^\/admin\/links\/([^/]+)\/qr\.(svg|png)$/.exec(p)) && method === 'GET') {
    const link = L.getLink(db, decodeURIComponent(m[1]));
    if (!link) throw new L.NotFound("This link doesn't exist.");
    return sendQr(ctx, link.slug, m[2], ctx.url.searchParams.get('download') === '1');
  }

  // Screen 2: Edit link (R8 enforced here and in L.updateLink)
  if ((m = /^\/admin\/links\/([^/]+)\/edit$/.exec(p)) && method === 'GET') {
    const link = L.getLink(db, decodeURIComponent(m[1]));
    if (!link) throw new L.NotFound("This link doesn't exist.");
    if (!L.canEditLink(user, link)) throw new L.Forbidden('You can only edit your own links.');
    const ev = L.evaluateLink(app, user, { ...linkToValues(link, tz), expires_at: toLocalInput(link.expires_at, tz) }, link);
    return sendHtml(res, 200, V.linkFormPage(ctx, { mode: 'edit', link, values: linkToValues(link, tz), warnings: ev.warnings,
      preview: { ...previewFrom(ctx, { destination: link.destination_url, values: { slug: link.slug } }) }, options: linkOptions(db), slugLocked: ev.slugLocked }), req);
  }
  if ((m = /^\/admin\/links\/([^/]+)$/.exec(p)) && method === 'POST') {
    const link = L.getLink(db, decodeURIComponent(m[1]));
    if (!link) throw new L.NotFound("This link doesn't exist.");
    if (!L.canEditLink(user, link)) throw new L.Forbidden('You can only edit your own links.');
    const input = pickLinkInput(body);
    if (user.role !== 'admin' && !input.owner_id) input.owner_id = link.owner_id;
    const values = { ...input, expires_at_local: input.expires_at };
    if (body.intent === 'preview') {
      const ev = L.evaluateLink(app, user, input, link);
      return sendHtml(res, 200, V.linkFormPage(ctx, { mode: 'edit', link, values, errors: ev.errors, warnings: ev.warnings,
        preview: { ...previewFrom(ctx, ev), showErrors: true }, options: linkOptions(db), slugLocked: ev.slugLocked }), req);
    }
    const r = L.updateLink(app, user, link.id, input);
    if (!r.ok && r.needsConfirmation) {
      return sendHtml(res, 409, V.linkFormPage(ctx, { mode: 'edit', link, values, warnings: r.warnings, confirmation: { ...r.needsConfirmation, destination: r.destination },
        preview: { ...previewFrom(ctx, r) }, options: linkOptions(db), slugLocked: r.slugLocked }), req);
    }
    if (!r.ok) {
      return sendHtml(res, 422, V.linkFormPage(ctx, { mode: 'edit', link, values, errors: r.errors, warnings: r.warnings,
        preview: { ...previewFrom(ctx, r), showErrors: true }, options: linkOptions(db), slugLocked: r.slugLocked }), req);
    }
    setFlash(app, res, r.changed.length ? `Saved ${ctx.settings.short_domain}/${r.link.slug}.` : 'No changes to save.');
    return redirect(res, `/admin/links/${encodeURIComponent(r.link.id)}`);
  }

  // R8: archive, restore and delete (members: own links only; admins: any link).
  if ((m = /^\/admin\/links\/([^/]+)\/(archive|restore|delete)$/.exec(p)) && method === 'POST') {
    const id = decodeURIComponent(m[1]);
    const short = (l) => `${ctx.settings.short_domain}/${l.slug}`;
    if (m[2] === 'archive') {
      const r = L.archiveLink(app, user, id);
      setFlash(app, res, r.changed ? `Archived ${short(r.link)}. It now shows the not-found page; its history and counts are kept.` : `${short(r.link)} was already archived.`);
      return redirect(res, `/admin/links/${encodeURIComponent(r.link.id)}`);
    }
    if (m[2] === 'restore') {
      const r = L.restoreLink(app, user, id);
      setFlash(app, res, r.changed ? `Restored ${short(r.link)} (${r.link.status}).` : `${short(r.link)} isn't archived.`);
      return redirect(res, `/admin/links/${encodeURIComponent(r.link.id)}`);
    }
    const r = L.deleteLink(app, user, id);
    setFlash(app, res, `Deleted ${short(r.link)}.`);
    return redirect(res, '/admin/links');
  }
  if ((m = /^\/admin\/links\/([^/]+)$/.exec(p)) && method === 'DELETE') {
    const r = L.deleteLink(app, user, decodeURIComponent(m[1]));
    return sendJson(res, 200, { ok: true, deleted: r.link.id });
  }

  // Campaigns (members can create; admins or the owner can archive)
  if (p === '/admin/campaigns' && method === 'GET') {
    const report = REP.campaignReport(app, ctx.url.searchParams.get('period') || '30');
    return sendHtml(res, 200, V.campaignsPage(ctx, { report }), req);
  }
  if (p === '/admin/campaigns' && method === 'POST') {
    const r = A.createCampaign(app, user, body);
    if (!r.ok) return sendHtml(res, 422, V.campaignsPage(ctx, { report: REP.campaignReport(app, '30'), errors: r.errors, values: r.values }), req);
    setFlash(app, res, 'Campaign added.');
    return redirect(res, '/admin/campaigns');
  }
  if ((m = /^\/admin\/campaigns\/([^/]+)\/(archive|restore)$/.exec(p)) && method === 'POST') {
    A.setCampaignArchived(app, user, decodeURIComponent(m[1]), m[2] === 'archive');
    setFlash(app, res, m[2] === 'archive' ? 'Campaign archived.' : 'Campaign restored.');
    return redirect(res, '/admin/campaigns');
  }

  // Outbox: admins see every email; members see the emails sent to them
  // (everyone sees every email in development).
  if (p === '/admin/outbox' && method === 'GET') {
    const all = app.isDev || user.role === 'admin';
    const filters = outboxFilters(ctx.url);
    return sendHtml(res, 200, V.outboxPage(ctx, { rows: A.listOutbox(db, { ...filters, to: all ? '' : user.email }), redact: !app.isDev,
      filters, scope: all ? 'all' : 'mine', kinds: A.outboxKinds(db) }), req);
  }

  // ---- Admin-only screens (screen 5) ----
  const adminScreens = ['/admin/utm', '/admin/presets', '/admin/users', '/admin/settings'];
  if (adminScreens.some((s) => p === s || p.startsWith(s + '/'))) A.requireAdmin(user);

  if (p === '/admin/utm' && method === 'GET') {
    return sendHtml(res, 200, V.utmPage(ctx, { sources: A.listUtmValues(db, 'source'), mediums: A.listUtmValues(db, 'medium') }), req);
  }
  if (p === '/admin/utm' && method === 'POST') {
    const r = A.addUtmValue(app, user, body);
    if (!r.ok) {
      return sendHtml(res, 422, V.utmPage(ctx, { sources: A.listUtmValues(db, 'source'), mediums: A.listUtmValues(db, 'medium'),
        errors: r.errors, values: { kind: String(body.kind || ''), ...r.values } }), req);
    }
    setFlash(app, res, 'Added.');
    return redirect(res, '/admin/utm');
  }
  if ((m = /^\/admin\/utm\/([^/]+)\/(activate|deactivate)$/.exec(p)) && method === 'POST') {
    A.setUtmValueActive(app, user, decodeURIComponent(m[1]), m[2] === 'activate');
    setFlash(app, res, m[2] === 'activate' ? 'Activated.' : 'Deactivated. Existing links keep it; new links can’t use it.');
    return redirect(res, '/admin/utm');
  }

  if (p === '/admin/presets' && method === 'GET') {
    return sendHtml(res, 200, V.presetsPage(ctx, { presets: A.listPresets(db), sources: A.listUtmValues(db, 'source'),
      mediums: A.listUtmValues(db, 'medium'), editId: ctx.url.searchParams.get('edit') }), req);
  }
  if ((m = /^\/admin\/presets(?:\/([^/]+))?$/.exec(p)) && method === 'POST') {
    const id = m[1] ? decodeURIComponent(m[1]) : null;
    const r = A.savePreset(app, user, id, body);
    if (!r.ok) {
      return sendHtml(res, 422, V.presetsPage(ctx, { presets: A.listPresets(db), sources: A.listUtmValues(db, 'source'),
        mediums: A.listUtmValues(db, 'medium'), errors: r.errors, values: r.values, editId: id }), req);
    }
    setFlash(app, res, 'Preset saved.');
    return redirect(res, '/admin/presets');
  }
  if ((m = /^\/admin\/presets\/([^/]+)\/delete$/.exec(p)) && method === 'POST') {
    A.deletePreset(app, user, decodeURIComponent(m[1]));
    setFlash(app, res, 'Preset deleted.');
    return redirect(res, '/admin/presets');
  }

  if (p === '/admin/users' && method === 'GET') {
    return sendHtml(res, 200, V.usersPage(ctx, { users: A.listUsers(db), editId: ctx.url.searchParams.get('edit') }), req);
  }
  if (p === '/admin/users' && method === 'POST') {
    const r = A.addUser(app, user, body);
    if (!r.ok) return sendHtml(res, 422, V.usersPage(ctx, { users: A.listUsers(db), errors: r.errors, values: r.values }), req);
    setFlash(app, res, 'User added. They were emailed (see the Outbox).');
    return redirect(res, '/admin/users');
  }
  if ((m = /^\/admin\/users\/([^/]+)$/.exec(p)) && method === 'POST') {
    const id = decodeURIComponent(m[1]);
    const r = A.updateUser(app, user, id, body);
    if (!r.ok) return sendHtml(res, 422, V.usersPage(ctx, { users: A.listUsers(db), errors: r.errors, values: r.values, editId: id }), req);
    setFlash(app, res, 'User saved.');
    return redirect(res, '/admin/users');
  }

  if (p === '/admin/settings' && method === 'GET') {
    return sendHtml(res, 200, V.settingsPage(ctx, { values: ctx.settings }), req);
  }
  if (p === '/admin/settings' && method === 'POST') {
    const r = A.updateSettings(app, user, body);
    if (!r.ok) return sendHtml(res, 422, V.settingsPage(ctx, { values: { ...body, ...r.values }, errors: r.errors }), req);
    setFlash(app, res, 'Settings saved.');
    return redirect(res, '/admin/settings');
  }

  return sendHtml(res, 404, V.errorPage(ctx, 404, 'Not found.'), req);
}

module.exports = { createApp };
