// Request handling: context, routing, sign-in, development tools.
import { getSettings, getMember, writeEvent, getBaseUrl, rememberBaseUrl } from './model.js';
import { enqueueEmail, deliverPending, providerFromEnv } from './outbox.js';
import { now as clockNow, getClockOffset, setClockTo, advanceClock } from './clock.js';
import { zonedToUtc } from './time.js';
import {
  SESSION_COOKIE,
  memberForSession,
  createSession,
  destroySession,
  sessionCookie,
  clearSessionCookie,
  createSignInToken,
  consumeSignInToken,
  can,
  allowedEmailDomain,
} from './auth.js';
import { resetToSeed } from './seed.js';
import { layout } from './views/layout.js';
import { esc } from './html.js';
import * as pub from './routes/public.js';
import * as admin from './routes/admin.js';
import * as incidents from './routes/incidents.js';
import * as maint from './routes/maintenance.js';
import * as templates from './routes/templates.js';
import * as activity from './routes/activity.js';
import * as subscribe from './routes/subscribe.js';
import * as subscribers from './routes/subscribers.js';
import * as feeds from './routes/feeds.js';
import * as automation from './routes/automation.js';
import { runEveryMinuteJob, describeJobResult } from './maintenance.js';
import crypto from 'node:crypto';

const MAX_BODY = 1024 * 1024;

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function safeReturnPath(v, fallback = '/') {
  const s = String(v || '');
  if (!s.startsWith('/') || s.startsWith('//') || s.startsWith('/\\')) return fallback;
  return s;
}

const FLASH_COOKIE = 'sp_flash';

// Route table: [method, pattern, handler, access]. access: 'public' | 'member' | permission name | 'dev'
function routes() {
  return [
    ['GET', /^\/$/, (ctx) => pub.statusPage(ctx), 'public'],
    ['GET', /^\/incidents\/([A-Za-z]+-\d+)$/, (ctx, n) => pub.incidentPage(ctx, n), 'public'],
    ['GET', /^\/history$/, (ctx) => pub.historyPage(ctx), 'public'],

    // Section 12: feed and JSON API (cross-origin reads allowed).
    ['GET', /^\/history\.atom$/, (ctx) => feeds.historyAtom(ctx), 'public'],
    ['GET', /^\/api\/v1\/status\.json$/, (ctx) => feeds.statusJson(ctx), 'public'],
    ['OPTIONS', /^\/api\/v1\/status\.json$/, (ctx) => feeds.statusJsonOptions(ctx), 'public'],

    // Screen 4: Subscribe and Manage subscription (R8).
    ['GET', /^\/subscribe$/, (ctx) => subscribe.subscribePage(ctx), 'public'],
    ['POST', /^\/subscribe$/, (ctx) => subscribe.subscribeAction(ctx), 'public'],
    ['GET', /^\/subscribe\/confirm\/([\w.]+)$/, (ctx, t) => subscribe.confirmPage(ctx, t), 'public'],
    ['GET', /^\/subscription\/(\w+)$/, (ctx, t) => subscribe.managePage(ctx, t), 'public'],
    ['POST', /^\/subscription\/(\w+)$/, (ctx, t) => subscribe.manageAction(ctx, t), 'public'],
    ['GET', /^\/unsubscribe\/(\w+)$/, (ctx, t) => subscribe.unsubscribeLink(ctx, t), 'public'],
    ['POST', /^\/unsubscribe\/(\w+)$/, (ctx, t) => subscribe.unsubscribeLink(ctx, t), 'public'],

    ['GET', /^\/sign-in$/, signInPage, 'public'],
    ['POST', /^\/sign-in$/, signInRequest, 'public'],
    ['GET', /^\/sign-in\/verify$/, signInVerify, 'public'],
    ['POST', /^\/sign-out$/, signOut, 'public'],

    ['GET', /^\/admin\/?$/, (ctx) => incidents.dashboard(ctx), 'admin.open'],
    ['POST', /^\/admin\/components\/([\w-]+)\/status$/, (ctx, id) => incidents.setStatusAction(ctx, id), 'components.status'],
    ['GET', /^\/admin\/incidents$/, (ctx) => incidents.incidentsList(ctx), 'incidents.manage'],
    ['POST', /^\/admin\/incidents$/, (ctx) => incidents.createIncidentAction(ctx), 'incidents.manage'],
    ['GET', /^\/admin\/incidents\/new$/, (ctx) => incidents.newIncidentPage(ctx), 'incidents.manage'],
    ['GET', /^\/admin\/incidents\/([A-Za-z]+-\d+)$/, (ctx, n) => incidents.editorPage(ctx, n), 'incidents.manage'],
    ['POST', /^\/admin\/incidents\/([A-Za-z]+-\d+)\/draft$/, (ctx, n) => incidents.saveDraftAction(ctx, n), 'incidents.manage'],
    ['POST', /^\/admin\/incidents\/([A-Za-z]+-\d+)\/publish$/, (ctx, n) => incidents.publishAction(ctx, n), 'incidents.manage'],
    ['POST', /^\/admin\/incidents\/([A-Za-z]+-\d+)\/updates$/, (ctx, n) => incidents.postUpdateAction(ctx, n), 'incidents.manage'],
    ['POST', /^\/admin\/incidents\/([A-Za-z]+-\d+)\/resolve$/, (ctx, n) => incidents.resolveAction(ctx, n), 'incidents.manage'],
    ['POST', /^\/admin\/incidents\/([A-Za-z]+-\d+)\/details$/, (ctx, n) => incidents.detailsAction(ctx, n), 'incidents.manage'],
    ['POST', /^\/admin\/incidents\/([A-Za-z]+-\d+)\/delete$/, (ctx, n) => incidents.deleteAction(ctx, n), 'incidents.manage'],
    ['POST', /^\/admin\/updates\/([\w-]+)\/correct$/, (ctx, id) => incidents.correctAction(ctx, id), 'incidents.correct'],
    ['GET', /^\/admin\/maintenance$/, (ctx) => maint.maintenancePage(ctx), 'maintenance.manage'],
    ['POST', /^\/admin\/maintenance$/, (ctx) => maint.scheduleAction(ctx), 'maintenance.manage'],
    ['POST', /^\/admin\/maintenance\/([A-Za-z]+-\d+)$/, (ctx, n) => maint.updateAction(ctx, n), 'maintenance.manage'],
    ['POST', /^\/admin\/maintenance\/([A-Za-z]+-\d+)\/start$/, (ctx, n) => maint.startAction(ctx, n), 'maintenance.manage'],
    ['POST', /^\/admin\/maintenance\/([A-Za-z]+-\d+)\/complete$/, (ctx, n) => maint.completeAction(ctx, n), 'maintenance.manage'],
    ['POST', /^\/admin\/maintenance\/([A-Za-z]+-\d+)\/cancel$/, (ctx, n) => maint.cancelAction(ctx, n), 'maintenance.manage'],
    ['GET', /^\/admin\/templates$/, (ctx) => templates.templatesPage(ctx), 'templates.manage'],
    ['POST', /^\/admin\/templates$/, (ctx) => templates.createTemplate(ctx), 'templates.manage'],
    ['POST', /^\/admin\/templates\/([\w-]+)$/, (ctx, id) => templates.updateTemplate(ctx, id), 'templates.manage'],
    ['POST', /^\/admin\/templates\/([\w-]+)\/delete$/, (ctx, id) => templates.deleteTemplate(ctx, id), 'templates.manage'],
    ['GET', /^\/admin\/activity$/, (ctx) => activity.activityPage(ctx), 'activity.view'],
    ['GET', /^\/admin\/subscribers$/, (ctx) => subscribers.subscribersPage(ctx), 'subscribers.manage'],
    ['GET', /^\/admin\/subscribers\.csv$/, (ctx) => subscribers.subscribersCsv(ctx), 'subscribers.manage'],
    ['POST', /^\/admin\/subscribers\/([\w-]+)\/remove$/, (ctx, id) => subscribers.removeSubscriberAction(ctx, id), 'subscribers.manage'],
    ['GET', /^\/admin\/outbox$/, (ctx) => subscribers.outboxPage(ctx), 'outbox.view'],
    ['GET', /^\/admin\/automation$/, (ctx) => automation.automationPage(ctx), 'automation.manage'],
    ['POST', /^\/admin\/automation\/([\w-]+)$/, (ctx, id) => automation.saveSettingsAction(ctx, id), 'automation.manage'],
    ['POST', /^\/admin\/automation\/([\w-]+)\/token$/, (ctx, id) => automation.regenerateTokenAction(ctx, id), 'automation.manage'],
    ['POST', /^\/admin\/incidents\/([A-Za-z]+-\d+)\/postmortem$/, (ctx, n) => incidents.postmortemAction(ctx, n), 'incidents.manage'],
    ['GET', /^\/admin\/components$/, (ctx) => admin.componentsPage(ctx), 'components.view'],
    ['POST', /^\/admin\/groups$/, (ctx) => admin.createGroup(ctx), 'components.manage'],
    ['POST', /^\/admin\/groups\/([\w-]+)$/, (ctx, id) => admin.updateGroup(ctx, id), 'components.manage'],
    ['POST', /^\/admin\/groups\/([\w-]+)\/move$/, (ctx, id) => admin.moveGroup(ctx, id), 'components.manage'],
    ['POST', /^\/admin\/groups\/([\w-]+)\/delete$/, (ctx, id) => admin.deleteGroup(ctx, id), 'components.manage'],
    ['POST', /^\/admin\/components$/, (ctx) => admin.createComponent(ctx), 'components.manage'],
    ['POST', /^\/admin\/components\/([\w-]+)$/, (ctx, id) => admin.updateComponent(ctx, id), 'components.manage'],
    ['POST', /^\/admin\/components\/([\w-]+)\/move$/, (ctx, id) => admin.moveComponent(ctx, id), 'components.manage'],
    ['POST', /^\/admin\/components\/([\w-]+)\/delete$/, (ctx, id) => admin.deleteComponent(ctx, id), 'components.manage'],
    ['GET', /^\/admin\/team$/, (ctx) => admin.teamPage(ctx), 'team.manage'],
    ['POST', /^\/admin\/team$/, (ctx) => admin.createMember(ctx), 'team.manage'],
    ['POST', /^\/admin\/team\/([\w-]+)$/, (ctx, id) => admin.updateMember(ctx, id), 'team.manage'],
    ['GET', /^\/admin\/settings$/, (ctx) => admin.settingsPage(ctx), 'settings.manage'],
    ['POST', /^\/admin\/settings$/, (ctx) => admin.saveSettings(ctx), 'settings.manage'],

    ['POST', /^\/dev\/sign-in$/, devSignIn, 'dev'],
    ['POST', /^\/dev\/clock$/, devSetClock, 'dev'],
    ['POST', /^\/dev\/clock\/advance$/, devAdvanceClock, 'dev'],
    ['POST', /^\/dev\/reset$/, devReset, 'dev'],
    ['POST', /^\/dev\/run-job$/, devRunJob, 'dev'],

    // R10 automation webhook for monitoring tools (authenticated by the X-Status-Token header).
    ['POST', /^\/api\/automation\/([\w-]+)$/, (ctx, id) => automation.webhook(ctx, id), 'automation'],

    // R7 every-minute job for an external scheduler, protected by the CRON_SECRET header.
    ['POST', /^\/api\/cron\/every-minute$/, cronEndpoint, 'public'],
    ['GET', /^\/api\/cron\/every-minute$/, cronEndpoint, 'public'],
  ];
}

const FORBIDDEN_MESSAGES = {
  'team.manage': 'Only admins can manage the team.',
  'settings.manage': 'Only admins can change settings.',
  'components.manage': 'Only admins can add, edit, hide or delete components and groups.',
  'templates.manage': 'Only admins can manage templates.',
  'incidents.correct': 'Only admins can correct published updates.',
  'subscribers.manage': 'Only admins can see and manage subscribers.',
  'automation.manage': 'Only admins can see automation tokens and change automation settings.',
};

export function createApp({ db, env = process.env, emailProvider = providerFromEnv(env) }) {
  const isDev = env.NODE_ENV !== 'production';
  const table = routes();
  const log = env.NODE_ENV === 'test' ? null : console;
  // Section 10: emails written by an action are sent straight after it. With no provider this is
  // synchronous (status "logged"); with a provider it runs in the background and failures are retried
  // by the every-minute job. It never blocks or undoes the action.
  const deliverSoon = () => {
    deliverPending(db, { provider: emailProvider, now: clockNow(db), log }).catch((err) => console.error('[outbox] delivery failed', err));
  };

  return async function handler(req, res) {
    const cookiesOut = [];
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const ctx = {
      db,
      env,
      req,
      res,
      url,
      path: url.pathname,
      isDev,
      cookies,
      sessionToken: cookies[SESSION_COOKIE] || null,
      returnPath: safeReturnPath(url.pathname + url.search),
      emailProvider,
      deliverSoon,
    };

    const send = (status, headers, body) => {
      if (cookiesOut.length) headers['Set-Cookie'] = cookiesOut;
      headers['X-Content-Type-Options'] = 'nosniff';
      headers['Referrer-Policy'] = 'same-origin';
      headers['X-Frame-Options'] = 'DENY';
      res.writeHead(status, headers);
      res.end(req.method === 'HEAD' ? undefined : body);
    };

    ctx.setCookie = (c) => cookiesOut.push(c);
    ctx.html = (html, status = 200) => {
      // Public pages may be cached for at most 30 seconds (section 3); never cache team views or dev mode.
      const cacheable = !isDev && !ctx.member && ctx.area !== 'admin' && !ctx.noStore && status === 200;
      send(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': cacheable ? 'public, max-age=30' : 'no-store' }, html);
    };
    ctx.redirect = (location, status = 303) => send(status, { Location: location, 'Cache-Control': 'no-store' }, '');
    ctx.flashNext = (type, message) =>
      ctx.setCookie(`${FLASH_COOKIE}=${Buffer.from(JSON.stringify({ type, message })).toString('base64url')}; Path=/; HttpOnly; SameSite=Lax`);
    ctx.ok = (message, location) => {
      ctx.flashNext('notice', message);
      return ctx.redirect(location);
    };
    ctx.fail = (message, location) => {
      ctx.flashNext('error', message);
      return ctx.redirect(location);
    };
    ctx.errorPage = (status, title, message, area = 'public') => {
      ctx.area = area;
      ctx.html(layout(ctx, { title, body: `<h1>${esc(title)}</h1>`, area, alert: message }), status);
    };
    ctx.notFound = (message = 'Page not found.') => ctx.errorPage(404, 'Not found', message, ctx.area || 'public');
    ctx.forbidden = (message) => ctx.errorPage(403, 'Not allowed', message, 'admin');

    try {
      ctx.settings = getSettings(db);
      ctx.clockOffset = getClockOffset(db);
      ctx.now = clockNow(db);
      ctx.member = memberForSession(db, ctx.sessionToken);
      // Links in emails and feeds use BASE_URL. Without it, the origin of development requests or of
      // signed-in team members is remembered (visitors can't change it with a forged Host header).
      if (!env.BASE_URL && req.headers.host && (isDev || ctx.member)) {
        const proto = req.headers['x-forwarded-proto'] === 'https' || env.COOKIE_SECURE === '1' ? 'https' : 'http';
        rememberBaseUrl(db, `${proto}://${req.headers.host}`);
      }
      ctx.baseUrl = getBaseUrl(db, env);

      if (req.method === 'GET' && cookies[FLASH_COOKIE]) {
        try {
          ctx.flash = JSON.parse(Buffer.from(cookies[FLASH_COOKIE], 'base64url').toString('utf8'));
        } catch {
          ctx.flash = null;
        }
        ctx.setCookie(`${FLASH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      }

      if (req.method === 'GET' && url.pathname === '/favicon.ico') return send(204, {}, '');

      const method = req.method === 'HEAD' ? 'GET' : req.method;
      let match = null;
      let pathMatched = false;
      for (const [m, re, fn, access] of table) {
        const found = url.pathname.match(re);
        if (!found) continue;
        pathMatched = true;
        if (m !== method) continue;
        match = { fn, access, params: found.slice(1) };
        break;
      }
      if (!match) {
        if (pathMatched) return send(405, { 'Content-Type': 'text/plain' }, 'Method not allowed');
        if (url.pathname.startsWith('/admin')) ctx.area = 'admin';
        return ctx.notFound();
      }

      if (match.access === 'dev' && !isDev) return ctx.notFound();

      if (method === 'POST') {
        // Cross-site form posts are refused (cookies are also SameSite=Lax). The automation webhook is
        // exempt: it ignores cookies and is authenticated by its X-Status-Token header.
        const origin = req.headers.origin;
        if (origin && origin !== 'null' && match.access !== 'automation') {
          let host;
          try {
            host = new URL(origin).host;
          } catch {
            host = '';
          }
          if (host !== req.headers.host) return send(403, { 'Content-Type': 'text/plain' }, 'Cross-site request refused');
        }
        const raw = await readBody(req);
        ctx.rawBody = raw;
        const type = String(req.headers['content-type'] || '');
        if (type.includes('application/json')) {
          let obj = {};
          try {
            obj = JSON.parse(raw || '{}');
          } catch {
            obj = {};
          }
          ctx.form = new URLSearchParams(Object.entries(obj).map(([k, v]) => [k, String(v)]));
        } else {
          ctx.form = new URLSearchParams(raw);
        }
      } else {
        ctx.form = new URLSearchParams();
      }

      if (match.access !== 'public' && match.access !== 'dev' && match.access !== 'automation') {
        ctx.area = 'admin';
        if (!ctx.member) {
          const next = method === 'GET' ? ctx.returnPath : '/admin';
          return ctx.redirect(`/sign-in?next=${encodeURIComponent(next)}`);
        }
        if (!can(ctx.member, match.access)) {
          return ctx.forbidden(FORBIDDEN_MESSAGES[match.access] || "You don't have permission to do that.");
        }
      }
      await match.fn(ctx, ...match.params);
      if (method === 'POST') deliverSoon();
    } catch (err) {
      if (!res.headersSent) {
        if (err.status === 413) return send(413, { 'Content-Type': 'text/plain' }, 'Request too large');
        console.error(err);
        try {
          ctx.errorPage(500, 'Something went wrong', 'Something went wrong on our side. Please try again.');
        } catch {
          send(500, { 'Content-Type': 'text/plain' }, 'Internal error');
        }
      } else {
        console.error(err);
      }
    }
  };
}

// ---------- Sign-in (built-in email links, company domain only) ----------
function signInPage(ctx) {
  if (ctx.member) return ctx.redirect(safeReturnPath(ctx.url.searchParams.get('next'), '/admin'));
  const next = safeReturnPath(ctx.url.searchParams.get('next'), '/admin');
  const domain = allowedEmailDomain(ctx.env);
  const body = `<h1>Team sign-in</h1>
<p>Status updates are posted by the ${esc(ctx.settings.company_name)} team. Visitors don't need to sign in.</p>
${ctx.url.searchParams.get('next') ? '<p class="notice">Sign in to open the admin area.</p>' : ''}
<div class="card"><form method="post" action="/sign-in">
  <input type="hidden" name="next" value="${esc(next)}">
  <label for="signin-email">Work email (@${esc(domain)})</label>
  <input id="signin-email" type="email" name="email" required autocomplete="email" placeholder="you@${esc(domain)}">
  <div class="actions"><button type="submit" class="primary">Email me a sign-in link</button></div>
</form></div>`;
  ctx.area = 'public';
  return ctx.html(layout(ctx, { title: 'Sign in', body }));
}

function signInRequest(ctx) {
  const email = String(ctx.form.get('email') || '').trim().toLowerCase();
  const next = safeReturnPath(ctx.form.get('next'), '/admin');
  const result = createSignInToken(ctx.db, email, ctx.env);
  const generic = 'If that address belongs to an active team member, a sign-in link is on its way. It works once, for 15 minutes.';
  if (!result) return ctx.ok(generic, `/sign-in?next=${encodeURIComponent(next)}`);
  const base = ctx.env.BASE_URL || `http://${ctx.req.headers.host || 'localhost'}`;
  const link = `${base}/sign-in/verify?token=${result.token}&next=${encodeURIComponent(next)}`;
  // Outbox first, then sent (section 10); with no email provider it is logged.
  enqueueEmail(ctx.db, {
    kind: 'team_sign_in',
    to: result.member.email,
    subject: `Sign in to ${ctx.settings.page_name}`,
    body: `Hi ${result.member.name},\n\nUse this link to sign in (it works once, for 15 minutes):\n${link}\n`,
    at: ctx.now,
  });
  console.log(`[sign-in] link for ${result.member.email}: ${link}`);
  if (ctx.isDev) return ctx.ok(`Development: sign-in link for ${result.member.name}: ${link}`, `/sign-in?next=${encodeURIComponent(next)}`);
  return ctx.ok(generic, `/sign-in?next=${encodeURIComponent(next)}`);
}

function signInVerify(ctx) {
  const member = consumeSignInToken(ctx.db, ctx.url.searchParams.get('token'));
  if (!member) {
    return ctx.errorPage(400, 'Sign-in link not valid', 'That sign-in link has expired or was already used. Request a new one.');
  }
  ctx.setCookie(sessionCookie(createSession(ctx.db, member.id), { secure: isSecure(ctx) }));
  writeEvent(ctx.db, { at: ctx.now, actor: member.id, type: 'team.signed_in', data: { method: 'email_link' } });
  return ctx.redirect(safeReturnPath(ctx.url.searchParams.get('next'), '/admin'));
}

function signOut(ctx) {
  destroySession(ctx.db, ctx.sessionToken);
  ctx.setCookie(clearSessionCookie());
  return ctx.ok('You are signed out.', '/');
}

function isSecure(ctx) {
  return !ctx.isDev && (ctx.req.headers['x-forwarded-proto'] === 'https' || ctx.env.COOKIE_SECURE === '1');
}

// ---------- Development tools (only when NODE_ENV is not production) ----------
function devSignIn(ctx) {
  const back = safeReturnPath(ctx.form.get('return_to'));
  const id = String(ctx.form.get('member_id') || '');
  destroySession(ctx.db, ctx.sessionToken);
  if (!id) {
    ctx.setCookie(clearSessionCookie());
    return ctx.ok('Signed out. You are browsing as a visitor.', back);
  }
  const m = getMember(ctx.db, id);
  if (!m) return ctx.fail('That team member does not exist.', back);
  if (!m.active) {
    ctx.setCookie(clearSessionCookie());
    return ctx.fail(`${m.name} is inactive and can't sign in.`, back);
  }
  ctx.setCookie(sessionCookie(createSession(ctx.db, m.id)));
  return ctx.ok(`Signed in as ${m.name} (${m.role}).`, back);
}

async function devSetClock(ctx) {
  const back = safeReturnPath(ctx.form.get('return_to'));
  const date = String(ctx.form.get('date') || '');
  const time = String(ctx.form.get('time') || '');
  const dm = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tm = time.match(/^(\d{2}):(\d{2})/);
  if (!dm || !tm) return ctx.fail('Enter a date and a time to set the clock.', back);
  const target = zonedToUtc(+dm[1], +dm[2], +dm[3], +tm[1], +tm[2], ctx.settings.time_zone);
  setClockTo(ctx.db, target);
  await runJobAfterClockMove(ctx);
  return ctx.redirect(back);
}

// Moving the development clock runs the every-minute job straight away, so maintenance starts and
// completes at the new time without waiting for the next real minute.
async function runJobAfterClockMove(ctx) {
  const r = await runScheduledWork(ctx.db, { now: clockNow(ctx.db), tz: ctx.settings.time_zone, provider: ctx.emailProvider });
  if (r.started.length || r.completed.length || r.reminders.length) ctx.flashNext('notice', describeJobResult(r));
}

// R7 job plus the outbox: queued emails are delivered and failed ones retried (section 10).
export async function runScheduledWork(db, { now, tz, provider = null, log = null }) {
  const r = runEveryMinuteJob(db, { now, tz });
  let emails;
  try {
    emails = await deliverPending(db, { provider, now, retryFailed: true, log });
  } catch (err) {
    console.error('[outbox] retry failed', err);
    emails = { error: String(err.message || err) };
  }
  return { ...r, emails };
}

async function devAdvanceClock(ctx) {
  const back = safeReturnPath(ctx.form.get('return_to'));
  const minutes = Number(ctx.form.get('minutes'));
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 60 * 24 * 366) return ctx.fail('Choose how far to move the clock.', back);
  advanceClock(ctx.db, minutes);
  await runJobAfterClockMove(ctx);
  return ctx.redirect(back);
}

function devReset(ctx) {
  const back = safeReturnPath(ctx.form.get('return_to'));
  resetToSeed(ctx.db, { baseUrl: ctx.env.BASE_URL || `http://${ctx.req.headers.host || 'localhost'}` });
  return ctx.ok('Seed data loaded and the clock set back to real time.', back);
}


async function devRunJob(ctx) {
  const back = safeReturnPath(ctx.form.get('return_to'));
  const r = await runScheduledWork(ctx.db, { now: clockNow(ctx.db), tz: ctx.settings.time_zone, provider: ctx.emailProvider });
  return ctx.ok(describeJobResult(r), back);
}

// ---------- Every-minute job endpoint ----------
// Send the secret as "X-Cron-Secret: <CRON_SECRET>" or "Authorization: Bearer <CRON_SECRET>".
// A session cookie is not enough: without the secret the request is refused with 401.
export function cronSecretMatches(env, headers) {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const auth = String(headers.authorization || '');
  const given = String(headers['x-cron-secret'] || (auth.startsWith('Bearer ') ? auth.slice(7) : ''));
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function cronEndpoint(ctx) {
  const json = (status, obj) => {
    ctx.res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    ctx.res.end(JSON.stringify(obj));
  };
  if (!ctx.env.CRON_SECRET) return json(401, { error: 'CRON_SECRET is not set on the server, so the job endpoint is disabled.' });
  if (!cronSecretMatches(ctx.env, ctx.req.headers)) return json(401, { error: 'Missing or wrong CRON_SECRET header.' });
  const r = await runScheduledWork(ctx.db, { now: clockNow(ctx.db), tz: ctx.settings.time_zone, provider: ctx.emailProvider });
  return json(200, { ok: true, ...r });
}
