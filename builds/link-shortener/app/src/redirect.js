'use strict';
// Section 7: the public redirect, the not-found page and the root redirect,
// with R5 (expiry), R6 (counting) and R7 (privacy).
//
// The redirect does one indexed lookup (links.slug is UNIQUE) and answers with
// a 302. The click is recorded after the response: it goes on an in-memory
// queue that is written to the database on the next turn of the event loop.
// Redirect responses never set cookies, and IP addresses only ever exist in
// memory long enough to compute the visitor hash.
const crypto = require('node:crypto');
const { tx, newId } = require('./db');
const { getSettings, writeEvent } = require('./store');
const { tzParts } = require('./time');
const { html } = require('./html');
const { RESERVED_SLUGS } = require('./rules');

// Section 7: link-preview user agents (checked first, since "Slackbot" also contains "bot").
const PREVIEW_AGENTS = ['slackbot', 'twitterbot', 'linkedinbot', 'facebookexternalhit', 'whatsapp', 'discordbot', 'telegrambot', 'applebot'];
const BOT_WORDS = ['bot', 'crawler', 'spider'];
const REPEAT_WINDOW_MS = 30 * 1000; // R6

const DEFAULT_COUNTRY_HEADERS = ['cf-ipcountry', 'x-vercel-ip-country', 'cloudfront-viewer-country', 'x-appengine-country', 'x-country-code'];

// 'preview' | 'bot' | 'person'. Matching ignores case. No user agent is a person.
function classifyAgent(ua) {
  const s = String(ua || '').toLowerCase();
  if (!s) return 'person';
  if (PREVIEW_AGENTS.some((p) => s.includes(p))) return 'preview';
  if (BOT_WORDS.some((w) => s.includes(w))) return 'bot';
  return 'person';
}

// "/Spring/" -> "spring". Returns null for anything that can't be a slug.
function slugFromPath(pathname) {
  let s;
  try { s = decodeURIComponent(String(pathname || '').replace(/^\//, '')); } catch { return null; }
  s = s.replace(/\/+$/, '').toLowerCase();
  if (!/^[a-z0-9-]{1,50}$/.test(s)) return null;
  return s;
}

// R7: SHA-256 of a daily random salt + IP + user agent. The salt lives only in
// memory and is replaced (the old one dropped) when the day changes in the
// team time zone, by the app clock, so hashes can't be joined across days.
function createVisitorHasher() {
  let day = null;
  let salt = null;
  return {
    hash(ip, ua, atIso, tz) {
      const p = tzParts(new Date(atIso), tz);
      const d = `${p.year}-${p.month}-${p.day}`;
      if (d !== day) { day = d; salt = crypto.randomBytes(32); }
      return crypto.createHash('sha256').update(salt).update('\n').update(String(ip || '')).update('\n').update(String(ua || '')).digest('hex');
    },
    day: () => day,
  };
}

function clientIp(req, trustProxy) {
  let ip = '';
  if (trustProxy) ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (!ip) ip = req.socket?.remoteAddress || '';
  return ip.replace(/^::ffff:/, '');
}

function countryFrom(req, headerNames) {
  for (const h of headerNames) {
    const v = req.headers[h];
    if (v == null) continue;
    const c = String(Array.isArray(v) ? v[0] : v).trim().toUpperCase();
    return /^[A-Z]{2}$/.test(c) && c !== 'XX' ? c : '';
  }
  return '';
}

// The referring site's host name, lowercased, without "www.".
function referrerDomain(req) {
  const r = req.headers.referer || req.headers.referrer;
  if (!r) return '';
  try {
    const u = new URL(String(r));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.hostname.toLowerCase().replace(/^www\./, '').slice(0, 253);
  } catch {
    return '';
  }
}

// ---- R5: expiry ----------------------------------------------------------------

// Mark one link expired if it is active and its expiry has passed.
function markExpired(app, linkId, nowIso) {
  const { db } = app;
  return tx(db, () => {
    const link = db.prepare("SELECT id, slug, expires_at FROM links WHERE id = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?").get(linkId, nowIso);
    if (!link) return false;
    db.prepare("UPDATE links SET status = 'expired' WHERE id = ?").run(link.id);
    writeEvent(db, nowIso, 'system', 'link_expired', { link_id: link.id, slug: link.slug, expires_at: link.expires_at });
    return true;
  });
}

// Every active link whose expires_at has passed becomes expired (R5).
function expireDueLinks(app) {
  const nowIso = app.clock.nowIso();
  const due = app.db.prepare("SELECT id FROM links WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?").all(nowIso);
  let n = 0;
  for (const l of due) if (markExpired(app, l.id, nowIso)) n++;
  return n;
}

// ---- Deferred click recording (R6, R7) -------------------------------------------

function createRecorder(app) {
  const queue = [];
  let pending = null;

  function writeOne(item) {
    const { db } = app;
    const tz = getSettings(db).time_zone;
    const visitorHash = app.hasher.hash(item.ip, item.ua, item.at, tz);
    let kind;
    let counted = 0;
    if (item.expired) {
      kind = 'expired';
      if (item.expireNow) markExpired(app, item.link_id, item.at);
    } else {
      const agent = classifyAgent(item.ua);
      if (agent === 'preview') kind = 'preview';
      else if (agent === 'bot') kind = 'bot';
      else {
        kind = item.qr ? 'scan' : 'click';
        // R6: the same visitor on the same link within 30 seconds is a repeat.
        const since = new Date(new Date(item.at).getTime() - REPEAT_WINDOW_MS).toISOString();
        const repeat = db.prepare(`SELECT 1 FROM clicks WHERE link_id = ? AND visitor_hash = ? AND counted = 1
          AND kind IN ('click', 'scan') AND at > ? AND at <= ? LIMIT 1`).get(item.link_id, visitorHash, since, item.at);
        counted = repeat ? 0 : 1;
      }
    }
    db.prepare(`INSERT INTO clicks (id, link_id, at, kind, counted, country, referrer_domain, visitor_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(newId('clk'), item.link_id, item.at, kind, counted, item.country, item.referrer, visitorHash);
  }

  function flush() {
    const items = queue.splice(0);
    if (!items.length) return;
    try {
      tx(app.db, () => { for (const it of items) writeOne(it); });
    } catch (err) {
      console.error('[clicks] could not record clicks:', err);
    }
  }

  return {
    enqueue(item) {
      queue.push(item);
      if (!pending) {
        pending = new Promise((resolve) => setImmediate(() => {
          pending = null;
          flush();
          resolve();
        }));
      }
    },
    flush,
    // Resolves once every queued click has been written (used by tests).
    async idle() { while (pending) await pending; },
    size: () => queue.length,
  };
}

// ---- HTTP ------------------------------------------------------------------------

function notFoundPage(settings) {
  let host = settings.main_site_url;
  try { host = new URL(settings.main_site_url).host; } catch { /* keep the URL */ }
  return String(html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Link not found</title>
<link rel="stylesheet" href="/admin/assets/app.css">
</head>
<body class="public">
<main class="public-404">
  <h1>This link doesn't exist.</h1>
  <p>Check the address, or go to the main site.</p>
  <p><a class="button primary" href="${settings.main_site_url}">Go to ${host}</a></p>
</main>
</body>
</html>`);
}

function found(res, location) {
  res.statusCode = 302;
  res.setHeader('Location', location);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Length', '0');
  res.end();
}

// Handle a request for a public short-domain path. Returns nothing.
function handlePublic(app, req, res, url) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const method = req.method;
  if (method !== 'GET' && method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Allow', 'GET, HEAD');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('Method not allowed.');
  }
  const head = method === 'HEAD';
  const { db, clock } = app;

  if (url.pathname === '/') return found(res, getSettings(db).main_site_url);

  const slug = slugFromPath(url.pathname);
  const link = slug && !RESERVED_SLUGS.includes(slug)
    ? db.prepare('SELECT id, destination_url, status, expires_at FROM links WHERE slug = ?').get(slug)
    : null;

  if (!link || link.status === 'archived') {
    const body = notFoundPage(getSettings(db));
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; frame-ancestors 'none'");
    res.setHeader('Content-Length', String(Buffer.byteLength(body)));
    return res.end(head ? undefined : body);
  }

  const at = clock.nowIso();
  const pastExpiry = !!link.expires_at && link.expires_at <= at;
  const expired = link.status === 'expired' || pastExpiry;
  found(res, expired ? getSettings(db).expired_fallback_url : link.destination_url);
  if (head) return undefined; // HEAD: same status, nothing recorded

  app.recorder.enqueue({
    link_id: link.id,
    at,
    expired,
    expireNow: link.status === 'active' && pastExpiry,
    qr: url.searchParams.get('qr') === '1',
    ua: String(req.headers['user-agent'] || ''),
    ip: clientIp(req, app.trustProxy),
    country: countryFrom(req, app.countryHeaders),
    referrer: referrerDomain(req),
  });
  return undefined;
}

module.exports = {
  PREVIEW_AGENTS, BOT_WORDS, REPEAT_WINDOW_MS, DEFAULT_COUNTRY_HEADERS,
  classifyAgent, slugFromPath, createVisitorHasher, clientIp, countryFrom, referrerDomain,
  markExpired, expireDueLinks, createRecorder, handlePublic, notFoundPage,
};
