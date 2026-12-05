'use strict';
const crypto = require('node:crypto');
const { openDb, dropAll } = require('./db');
const { createClock } = require('./clock');
const { createService, AppError } = require('./service');
const { seed } = require('./seed');
const rules = require('./rules');
const views = require('./views');
const { parseLocalDateTime, fmtDateTime, fmtDate } = require('./time');

const DEFAULT_SEED_NOW = '2026-10-15T10:00'; // Thursday, company time zone

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new AppError(413, 'The request is too large.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseBody(raw, contentType) {
  if (!raw) return {};
  if (String(contentType || '').includes('application/json')) {
    try { const o = JSON.parse(raw); return o && typeof o === 'object' ? o : {}; } catch { throw new AppError(400, 'The request body is not valid JSON.'); }
  }
  const out = {};
  for (const [k, v] of new URLSearchParams(raw)) out[k] = v;
  return out;
}

// Stable pseudo-random shuffle (seeded by review id) for anonymous peer feedback.
function seededShuffle(items, seedStr) {
  const a = items.slice();
  let h = crypto.createHash('sha256').update(seedStr).digest().readUInt32LE(0) || 1;
  for (let i = a.length - 1; i > 0; i--) {
    h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0;
    const j = h % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createApp({ dbPath = './data.db', env = process.env, realNow } = {}) {
  const isDev = env.NODE_ENV !== 'production';
  const port = Number(env.PORT || 3000);
  const appUrl = env.APP_URL || `http://localhost:${port}`;
  const companyDomain = (env.COMPANY_DOMAIN || 'pinecrest.example').toLowerCase();
  const db = openDb(dbPath);
  const clock = createClock(db, realNow ? { realNow } : {});
  const svc = createService(db, clock, { companyDomain, appUrl });
  const googleEnabled = !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

  function seedAnchor() {
    const s = env.SEED_NOW || DEFAULT_SEED_NOW;
    if (s === 'real') return new Date((realNow || Date.now)());
    const d = parseLocalDateTime(s);
    if (!d) throw new Error(`SEED_NOW "${s}" is not a valid date-time`);
    return d;
  }

  function reset() {
    dropAll(db);
    clock.setTo(seedAnchor());
    seed(db, clock);
  }

  // First start: load the seed in development; in production optionally create one admin.
  const personCount = db.prepare('SELECT COUNT(*) AS n FROM persons').get().n;
  if (personCount === 0) {
    if (isDev) reset();
    else if (env.BOOTSTRAP_ADMIN_EMAIL) {
      svc.createPerson({ id: null }, {
        name: env.BOOTSTRAP_ADMIN_NAME || 'People operations', email: env.BOOTSTRAP_ADMIN_EMAIL,
        role: 'admin', start_date: clock.today(), active: '1',
      });
    }
  }

  // ---------- response helpers ----------
  const secureCookie = !isDev ? '; Secure' : '';
  function send(res, status, html, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', ...headers });
    res.end(html);
  }
  function sendJson(res, status, obj, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(obj));
  }
  function redirect(res, location, headers = {}) {
    res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', ...headers });
    res.end();
  }
  const sessionCookie = (sid) => `sid=${sid}; Path=/; HttpOnly; SameSite=Lax${secureCookie}`;
  const clearCookie = 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
  const wantsJson = (req) => String(req.headers.accept || '').includes('application/json');
  function safeBack(req, fallback = '/') {
    try {
      const ref = new URL(req.headers.referer || '', 'http://x');
      if (ref.host === (req.headers.host || '') && ref.pathname.startsWith('/') && !ref.pathname.startsWith('/dev/')) return ref.pathname + ref.search;
    } catch { /* ignore */ }
    return fallback;
  }

  function makeCtx(user) {
    return { user, isDev, now: clock.now(), allPeople: isDev ? svc.listPeople() : [], companyDomain };
  }

  function requireAdmin(user) {
    if (!user || user.role !== 'admin') throw new AppError(403, 'Only people operations (admins) can open this page.');
  }

  // ---------- review page data (R2 enforced here: only visible parts are loaded) ----------
  function reviewData(viewer, reviewId) {
    const o = svc.openReview(viewer, reviewId);
    const { review, cycle, vis } = o;
    const isEmployee = vis.role === 'employee';
    const selfAnswers = (isEmployee || vis.selfSection) ? svc.answersFor(review.id, 'self') : [];
    // The employee never gets the manager's overall answer (it is the rating before calibration); they see the final rating.
    const managerAnswers = vis.managerSection
      ? svc.answersFor(review.id, 'manager').filter((a) => !(isEmployee && a.question_id === rules.OVERALL_QUESTION_ID))
      : [];
    const peerRequests = (vis.peerRequestList || isEmployee) ? svc.peerRequestsForReview(review.id) : [];
    const submittedPeers = new Set(svc.peerRequestsForReview(review.id).filter((p) => p.status === 'submitted').map((p) => p.peer_id));
    let peerAnswers = [];
    let anonymousPeerBlocks = [];
    if (vis.peerAllNamed || vis.peerSharedAnonymous) {
      peerAnswers = svc.answersFor(review.id, 'peer').filter((a) => submittedPeers.has(a.author_id));
    }
    if (vis.peerSharedAnonymous) {
      const by = {};
      for (const a of peerAnswers) (by[a.author_id] = by[a.author_id] || []).push({ question_id: a.question_id, text: a.text, rating: a.rating });
      anonymousPeerBlocks = seededShuffle(Object.values(by), review.id);
      peerAnswers = [];
    }
    const st = rules.selfEditState(review, cycle, viewer);
    const mst = rules.managerEditState(review, cycle, viewer);
    const order = rules.managerOrderState(review, cycle, o.employee, clock.now());
    const isAdminViewer = viewer.role === 'admin' && !!viewer.active && !isEmployee;
    const reopen = {
      self: isAdminViewer && rules.reopenState(review, cycle, 'self').ok,
      manager: isAdminViewer && rules.reopenState(review, cycle, 'manager').ok,
    };
    const ack = rules.acknowledgeState(review, viewer, o.employee);
    return {
      ...o, now: clock.now(), selfAnswers, managerAnswers, peerRequests, peerAnswers, anonymousPeerBlocks,
      selfEditable: isEmployee && st.ok, selfLockedReason: st.reason,
      managerEditable: vis.role === 'manager' && mst.ok, managerOrder: order, reopen, canAcknowledge: ack.ok,
    };
  }

  // JSON view of a review page: only the parts R2 lets this viewer see.
  function reviewJson(d) {
    const { review, cycle, employee, manager, vis } = d;
    const isEmployee = vis.role === 'employee';
    const ans = (rows) => rows.map((a) => ({ question_id: a.question_id, text: a.text, rating: a.rating }));
    const out = {
      ok: true, id: review.id, cycle: cycle.name, employee: employee.name, manager: manager ? manager.name : null, viewer_role: vis.role,
      self_status: review.self_status, released_at: review.released_at, acknowledged_at: review.acknowledged_at,
      acknowledgement_comment: review.acknowledgement_comment,
      self: (isEmployee || vis.selfSection) ? ans(d.selfAnswers) : null,
      manager_review: vis.managerSection ? ans(d.managerAnswers) : null,
      final_rating: vis.finalRating ? rules.finalRating(review) : null,
    };
    if (!isEmployee) {
      out.manager_status = review.manager_status;
      out.overall_rating = vis.managerSection ? review.overall_rating : null;
    }
    if (vis.calibration) out.calibration = { calibrated_rating: review.calibrated_rating, calibration_reason: review.calibration_reason, rating_before_calibration: review.calibrated_rating != null ? review.overall_rating : null };
    if (vis.peerAllNamed) out.peer_feedback = d.peerAnswers.map((a) => ({ peer_id: a.author_id, question_id: a.question_id, text: a.text }));
    else if (vis.peerSharedAnonymous) out.peer_feedback = d.anonymousPeerBlocks.map((b) => b.map((a) => ({ question_id: a.question_id, text: a.text })));
    return out;
  }

  // Render the review page with an error (422 validation or 403 refusal) and the submitted values.
  function renderReviewError(req, res, user, reviewId, e, extra = {}) {
    if (wantsJson(req)) return sendJson(res, e.status, { ok: false, error: e.message, errors: (e.errors || []).map((x) => x.message || x) });
    const d = reviewData(user, reviewId);
    if (e.errors && e.errors.length) { d.errors = e.errors; d.errorTitle = e.message; } else d.error = e.message;
    Object.assign(d, extra);
    return send(res, e.status, views.reviewPage(makeCtx(user), d));
  }

  // ---------- template form parsing ----------
  function parseTemplateForm(body, existing) {
    const count = Math.min(Number(body.question_count) || 0, 100);
    const questions = [];
    const used = new Set((existing ? existing.questions : []).map((q) => q.id));
    const slug = (s) => String(s).toLowerCase().replace(/\{name\}/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'q';
    for (let i = 0; i < count; i++) {
      const text = String(body[`q${i}_text`] || '').trim();
      let id = String(body[`q${i}_id`] || '').trim();
      if (body[`q${i}_remove`]) continue;
      if (!id && !text) continue;
      if (!id) {
        let base = slug(text); id = base; let n = 2;
        while (used.has(id) || id === rules.OVERALL_QUESTION_ID) id = `${base}_${n++}`;
      }
      used.add(id);
      questions.push({ id, text, kind: body[`q${i}_kind`] === 'rating' ? 'rating' : 'text', audience: ['self', 'manager', 'both', 'peer'].includes(body[`q${i}_audience`]) ? body[`q${i}_audience`] : 'both', required: !!body[`q${i}_required`] });
    }
    const overall = (existing && existing.questions.find(rules.isOverallQuestion)) || { id: rules.OVERALL_QUESTION_ID, text: 'Overall rating', kind: 'rating', audience: 'manager', required: true };
    const peerStart = questions.findIndex((q) => q.audience === 'peer');
    if (peerStart === -1) questions.push(overall); else questions.splice(peerStart, 0, overall);
    return questions;
  }

  // ---------- routes ----------
  const routes = [];
  const route = (method, pattern, handler, { auth = true } = {}) => routes.push({ method, pattern, handler, auth });

  route('GET', /^\/healthz$/, (req, res) => sendJson(res, 200, { ok: true, now: clock.nowIso() }), { auth: false });

  route('GET', /^\/login$/, (req, res, { user }) => {
    if (user) return redirect(res, '/');
    send(res, 200, views.loginPage(makeCtx(null), { googleEnabled }));
  }, { auth: false });

  route('POST', /^\/logout$/, (req, res, { cookies }) => {
    svc.deleteSession(cookies.sid);
    redirect(res, '/login', { 'Set-Cookie': clearCookie });
  }, { auth: false });

  // Google sign-in limited to the company domain (enabled when GOOGLE_CLIENT_ID/SECRET are set).
  route('GET', /^\/auth\/google$/, (req, res) => {
    if (!googleEnabled) throw new AppError(404, 'Google sign-in is not configured.');
    const state = crypto.randomBytes(16).toString('base64url');
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.search = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${appUrl}/auth/google/callback`, response_type: 'code', scope: 'openid email', state, hd: companyDomain, prompt: 'select_account' }).toString();
    redirect(res, u.toString(), { 'Set-Cookie': `oauth_state=${state}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=600${secureCookie}` });
  }, { auth: false });

  route('GET', /^\/auth\/google\/callback$/, async (req, res, { url, cookies }) => {
    if (!googleEnabled) throw new AppError(404, 'Google sign-in is not configured.');
    const fail = (msg) => send(res, 403, views.loginPage(makeCtx(null), { googleEnabled, error: msg }));
    if (!url.searchParams.get('state') || url.searchParams.get('state') !== cookies.oauth_state) return fail('Sign-in expired. Please try again.');
    let email = '';
    try {
      const r = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code: url.searchParams.get('code') || '', client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: `${appUrl}/auth/google/callback`, grant_type: 'authorization_code' }),
      });
      const tok = await r.json();
      // The ID token comes straight from Google's token endpoint over TLS, so its claims can be read directly.
      const claims = JSON.parse(Buffer.from(String(tok.id_token || '').split('.')[1] || '', 'base64url').toString('utf8') || '{}');
      const issOk = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
      if (r.ok && issOk && claims.aud === env.GOOGLE_CLIENT_ID && claims.email_verified && claims.exp * 1000 > Date.now()) email = String(claims.email || '');
    } catch { email = ''; }
    const chk = svc.signInCheck(email);
    if (!chk.ok) return fail(chk.message);
    const sid = svc.createSession(chk.person.id);
    redirect(res, '/', { 'Set-Cookie': sessionCookie(sid) });
  }, { auth: false });

  // ---------- development-only endpoints ----------
  function devOnly() { if (isDev) return; throw new AppError(404, 'Not found.'); }

  route('POST', /^\/dev\/login$/, (req, res, { body, cookies }) => {
    devOnly();
    const chk = svc.signInCheck(body.email);
    if (!chk.ok) {
      if (wantsJson(req)) return sendJson(res, 403, { ok: false, error: chk.message });
      return send(res, 403, views.loginPage(makeCtx(null), { googleEnabled, error: chk.message }));
    }
    if (cookies.sid) svc.deleteSession(cookies.sid);
    const sid = svc.createSession(chk.person.id);
    const headers = { 'Set-Cookie': sessionCookie(sid) };
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, person: { id: chk.person.id, name: chk.person.name, email: chk.person.email } }, headers);
    redirect(res, '/', headers);
  }, { auth: false });

  route('POST', /^\/dev\/clock$/, (req, res, { body, user }) => {
    devOnly();
    if (body.to != null && String(body.to).trim() !== '') {
      const d = parseLocalDateTime(body.to);
      if (!d) throw new AppError(400, 'Clock value must be a date-time like 2026-10-23T09:00 (company time zone).');
      clock.setTo(d);
    } else if (body.days != null && String(body.days).trim() !== '') {
      const n = Number(body.days);
      if (!Number.isFinite(n)) throw new AppError(400, 'Days must be a number.');
      clock.advanceDays(n);
    } else {
      throw new AppError(400, 'Send "to" (a date-time) or "days" (a number).');
    }
    svc.logEvent(user ? user.id : null, 'dev.clock_set', { now: clock.nowIso() });
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, now: clock.nowIso(), today: clock.today(), display: fmtDateTime(clock.nowIso()) });
    redirect(res, safeBack(req));
  }, { auth: false });

  route('POST', /^\/dev\/reset$/, (req, res, { user }) => {
    devOnly();
    const email = user ? user.email : null;
    reset();
    let headers = { 'Set-Cookie': clearCookie };
    let back = '/login';
    if (email) {
      const p = svc.getPersonByEmail(email);
      if (p && p.active) { headers = { 'Set-Cookie': sessionCookie(svc.createSession(p.id)) }; back = '/'; }
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, now: clock.nowIso(), today: clock.today() }, headers);
    redirect(res, back, headers);
  }, { auth: false });

  // ---------- My reviews ----------
  route('GET', /^\/$/, (req, res, { user, url }) => {
    const cycle = svc.activeCycle();
    let myReview = null, myPeers = [], reports = [];
    if (cycle) {
      myReview = svc.reviewForEmployee(cycle.id, user.id) || null;
      myPeers = myReview ? svc.peerRequestsForReview(myReview.id) : [];
      reports = svc.reviewsManagedBy(cycle.id, user.id);
    }
    const waiting = svc.peerRequestsWaitingFor(user.id);
    const pastReviews = db.prepare(`SELECT r.id, c.name AS cycle_name FROM reviews r JOIN cycles c ON c.id = r.cycle_id
       WHERE r.employee_id = ? AND c.status = 'closed' AND r.released_at IS NOT NULL ORDER BY c.release_on DESC`).all(user.id);
    const notice = url.searchParams.get('notice') || '';
    const reportPeers = Object.fromEntries(reports.map((r) => [r.id, svc.peerRequestsForReview(r.id)]));
    send(res, 200, views.myReviewsPage(makeCtx(user), { cycle, myReview, myPeers, waiting, reports, reportPeers, now: clock.now(), pastReviews, notice }));
  });

  // ---------- Review page ----------
  route('GET', /^\/reviews\/([^/]+)$/, (req, res, { user, params, url }) => {
    const d = reviewData(user, params[0]);
    if (wantsJson(req)) return sendJson(res, 200, reviewJson(d));
    const saved = url.searchParams.get('saved');
    d.notice = saved === 'submitted' ? 'Your self review is submitted.' : saved === 'draft' ? 'Draft saved.'
      : saved === 'manager_submitted' ? 'Your manager review is submitted.' : saved === 'manager_draft' ? 'Draft saved.'
        : saved === 'acknowledged' ? 'You acknowledged your review.' : (url.searchParams.get('notice') || '');
    send(res, 200, views.reviewPage(makeCtx(user), d));
  });

  // ---------- Phase 3: manager review (R4), reopen, acknowledgement (R8) ----------
  route('POST', /^\/reviews\/([^/]+)\/manager$/, (req, res, { user, params, body }) => {
    const submit = body.action === 'submit';
    const input = {};
    for (const [k, v] of Object.entries(body)) if (k.startsWith('q_')) input[k.slice(2)] = v;
    try {
      svc.saveManager(user, params[0], input, { submit });
    } catch (e) {
      if (e instanceof AppError && (e.status === 422 || e.status === 403)) {
        // Refused or invalid: show the review page again with what was typed (nothing is saved).
        let canOpen = true;
        try { svc.openReview(user, params[0]); } catch { canOpen = false; }
        if (!canOpen) throw e;
        return renderReviewError(req, res, user, params[0], e, { managerValues: e.values });
      }
      throw e;
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, manager_status: svc.getReview(params[0]).manager_status });
    redirect(res, `/reviews/${encodeURIComponent(params[0])}?saved=${submit ? 'manager_submitted' : 'manager_draft'}`);
  });

  route('POST', /^\/reviews\/([^/]+)\/reopen$/, (req, res, { user, params, body }) => {
    const section = String(body.section || '');
    let r;
    try {
      r = svc.reopenSection(user, params[0], section, body.reason);
    } catch (e) {
      if (e instanceof AppError && (e.status === 422 || e.status === 403)) {
        let canOpen = true;
        try { svc.openReview(user, params[0]); } catch { canOpen = false; }
        if (!canOpen) throw e;
        return renderReviewError(req, res, user, params[0], e, { reopenValues: e.values || {} });
      }
      throw e;
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, section, self_status: r.review.self_status, manager_status: r.review.manager_status });
    const msg = `The ${section} review was reopened. ${r.author.name} was emailed the reason.`;
    redirect(res, `/reviews/${encodeURIComponent(params[0])}?notice=${encodeURIComponent(msg)}`);
  });

  route('POST', /^\/reviews\/([^/]+)\/acknowledge$/, (req, res, { user, params, body }) => {
    try {
      svc.acknowledge(user, params[0], body.comment);
    } catch (e) {
      if (e instanceof AppError && (e.status === 422 || e.status === 403)) {
        let canOpen = true;
        try { svc.openReview(user, params[0]); } catch { canOpen = false; }
        if (!canOpen) throw e;
        return renderReviewError(req, res, user, params[0], e, { ackValue: e.values ? e.values.comment : body.comment });
      }
      throw e;
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, acknowledged_at: svc.getReview(params[0]).acknowledged_at });
    redirect(res, `/reviews/${encodeURIComponent(params[0])}?saved=acknowledged`);
  });

  // ---------- Phase 3: calibration (R6) and release (R7), from the Cycle dashboard ----------
  function dashboardError(req, res, user, cycleId, e, extra = {}) {
    if (wantsJson(req)) return sendJson(res, e.status, { ok: false, error: e.message, errors: (e.errors || []).map((x) => x.message || x) });
    const errs = e.errors && e.errors.length ? [e.message, ...e.errors.map((x) => x.message)] : [e.message];
    return renderCycle(res, user, cycleId, { errors: errs, ...extra }, e.status);
  }

  route('POST', /^\/reviews\/([^/]+)\/calibrate$/, (req, res, { user, params, body }) => {
    requireAdmin(user);
    const review = svc.getReview(params[0]);
    if (!review) throw new AppError(404, 'That review does not exist.');
    let r;
    try {
      r = svc.calibrate(user, params[0], { rating: body.calibrated_rating, reason: body.reason });
    } catch (e) {
      if (e instanceof AppError && (e.status === 422 || e.status === 403)) return dashboardError(req, res, user, review.cycle_id, e, { calibrationValues: e.values || {} });
      throw e;
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, overall_rating: r.review.overall_rating, calibrated_rating: r.review.calibrated_rating, final_rating: rules.finalRating(r.review) });
    const msg = `Calibrated ${r.employee.name}'s overall rating from ${r.from} to ${r.to}. ${r.manager.name} was emailed the reason.`;
    redirect(res, `/cycles/${encodeURIComponent(review.cycle_id)}?notice=${encodeURIComponent(msg)}#calibration`);
  });

  route('POST', /^\/reviews\/([^/]+)\/release$/, (req, res, { user, params }) => {
    requireAdmin(user);
    const review = svc.getReview(params[0]);
    if (!review) throw new AppError(404, 'That review does not exist.');
    let r;
    try {
      r = svc.releaseReview(user, params[0]);
    } catch (e) {
      if (e instanceof AppError && (e.status === 403 || e.status === 409)) return dashboardError(req, res, user, review.cycle_id, e);
      throw e;
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, released_at: r.review.released_at });
    const msg = `Released ${r.employee.name}'s review. ${r.employee.name} was emailed.`;
    redirect(res, `/cycles/${encodeURIComponent(review.cycle_id)}?notice=${encodeURIComponent(msg)}#release`);
  });

  route('POST', /^\/cycles\/([^/]+)\/release$/, (req, res, { user, params }) => {
    requireAdmin(user);
    let r;
    try {
      r = svc.releaseAll(user, params[0]);
    } catch (e) {
      if (e instanceof AppError && (e.status === 403 || e.status === 409)) return dashboardError(req, res, user, params[0], e);
      throw e;
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, released: r.released.length, review_ids: r.released });
    const n = r.released.length;
    const msg = `Released ${n} review${n === 1 ? '' : 's'}; each employee was emailed.${r.notReady ? ` ${r.notReady} review${r.notReady === 1 ? ' is' : 's are'} not released because the manager review isn't submitted.` : ''}`;
    redirect(res, `/cycles/${encodeURIComponent(params[0])}?notice=${encodeURIComponent(msg)}#release`);
  });

  route('POST', /^\/reviews\/([^/]+)\/self$/, (req, res, { user, params, body }) => {
    const submit = body.action === 'submit';
    const input = {};
    for (const [k, v] of Object.entries(body)) if (k.startsWith('q_')) input[k.slice(2)] = v;
    try {
      svc.saveSelf(user, params[0], input, { submit });
    } catch (e) {
      if (e instanceof AppError && e.status === 422) {
        const d = reviewData(user, params[0]);
        d.errors = e.errors; d.errorTitle = e.message; d.formValues = e.values;
        if (wantsJson(req)) return sendJson(res, 422, { ok: false, error: e.message, errors: e.errors });
        return send(res, 422, views.reviewPage(makeCtx(user), d));
      }
      throw e;
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, self_status: svc.getReview(params[0]).self_status });
    redirect(res, `/reviews/${encodeURIComponent(params[0])}?saved=${submit ? 'submitted' : 'draft'}`);
  });

  // ---------- Peers (section 9, screen 3) and peer feedback (R5) ----------
  function peersData(user) {
    const cycle = svc.activeCycle();
    if (!cycle) return { cycle: null, mine: null, reports: [], now: clock.now() };
    const now = clock.now();
    const myReview = svc.reviewForEmployee(cycle.id, user.id);
    const mine = myReview ? {
      review: myReview, requests: svc.peerRequestsForReview(myReview.id), candidates: svc.peerCandidates(myReview),
      slotsLeft: svc.peerSlotsLeft(myReview.id), window: rules.peerWindowState(myReview, cycle, now),
    } : null;
    const reports = svc.reviewsManagedBy(cycle.id, user.id).map((r) => ({ review: r, requests: svc.peerRequestsForReview(r.id) }));
    return { cycle, mine, reports, now };
  }
  function renderPeers(res, user, extra = {}, status = 200) {
    send(res, status, views.peersPage(makeCtx(user), { ...peersData(user), ...extra }));
  }
  function failJsonOr(req, res, e, render) {
    if (wantsJson(req)) return sendJson(res, e.status, { ok: false, error: e.message, errors: (e.errors || []).map((x) => x.message || x) });
    return render();
  }

  route('GET', /^\/peers$/, (req, res, { user, url }) => {
    renderPeers(res, user, { notice: url.searchParams.get('notice') || '' });
  });

  // Propose peers: fields peer_1, peer_2, peer_3 (person ids) or peer_id (one id, a comma-separated list, or a JSON array).
  route('POST', /^\/reviews\/([^/]+)\/peers$/, (req, res, { user, params, body }) => {
    let ids = [body.peer_1, body.peer_2, body.peer_3];
    if (Array.isArray(body.peer_id)) ids = ids.concat(body.peer_id);
    else if (body.peer_id) ids = ids.concat(String(body.peer_id).split(','));
    ids = ids.map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
    let created;
    try {
      created = svc.proposePeers(user, params[0], ids);
    } catch (e) {
      if (!(e instanceof AppError) || (e.status !== 422 && e.status !== 403)) throw e;
      return failJsonOr(req, res, e, () => renderPeers(res, user, { errors: e.errors, errorTitle: e.errors ? e.message : '', error: e.errors ? '' : e.message, proposeValues: [body.peer_1, body.peer_2, body.peer_3] }, e.status));
    }
    const names = created.map((r) => svc.getPerson(r.peer_id).name);
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, peer_requests: created.map((r) => ({ id: r.id, peer_id: r.peer_id, status: r.status })) });
    redirect(res, `/peers?notice=${encodeURIComponent(`Proposed ${names.join(' and ')}. Your manager will approve or decline.`)}`);
  });

  route('POST', /^\/peer-requests\/([^/]+)\/(approve|decline)$/, (req, res, { user, params, body }) => {
    const approve = params[1] === 'approve';
    let r;
    try {
      r = svc.decidePeer(user, params[0], { approve, reason: body.reason });
    } catch (e) {
      if (!(e instanceof AppError) || ![403, 409, 422].includes(e.status)) throw e;
      return failJsonOr(req, res, e, () => renderPeers(res, user, { errors: e.errors, errorTitle: e.errors ? e.message : '', error: e.errors ? '' : e.message, declineValues: e.values || {} }, e.status));
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, status: r.request.status });
    const msg = approve
      ? `Approved ${r.peer.name} for ${r.employee.name}. ${r.peer.name} was emailed a request.`
      : `Declined ${r.peer.name} for ${r.employee.name}. ${r.employee.name} was emailed the reason.`;
    redirect(res, `/peers?notice=${encodeURIComponent(msg)}`);
  });

  function renderPeerFeedback(res, user, reviewId, extra = {}, status = 200) {
    const d = svc.openPeerFeedback(user, reviewId);
    send(res, status, views.peerFeedbackPage(makeCtx(user), { ...d, ...extra }));
  }
  route('GET', /^\/reviews\/([^/]+)\/peer$/, (req, res, { user, params, url }) => {
    const saved = url.searchParams.get('saved');
    const notice = saved === 'submitted' ? 'Your peer feedback is submitted.' : saved === 'draft' ? 'Draft saved.' : saved === 'declined' ? 'You declined to give feedback.' : '';
    if (wantsJson(req)) {
      const d = svc.openPeerFeedback(user, params[0]);
      return sendJson(res, 200, { ok: true, status: d.request.status, open: d.state.ok, reason: d.state.ok ? null : d.state.reason, answers: d.answers.map((a) => ({ question_id: a.question_id, text: a.text })) });
    }
    renderPeerFeedback(res, user, params[0], { notice });
  });
  route('POST', /^\/reviews\/([^/]+)\/peer$/, (req, res, { user, params, body }) => {
    const submit = body.action === 'submit';
    const input = {};
    for (const [k, v] of Object.entries(body)) if (k.startsWith('q_')) input[k.slice(2)] = v;
    try {
      svc.savePeerFeedback(user, params[0], input, { submit });
    } catch (e) {
      if (e instanceof AppError && (e.status === 422 || e.status === 403)) {
        if (wantsJson(req)) return sendJson(res, e.status, { ok: false, error: e.message, errors: e.errors || [] });
        if (e.status === 403) {
          // Still show the (closed) form state with the refusal; refuse entirely if they are not a peer.
          let ok = true;
          try { svc.openPeerFeedback(user, params[0]); } catch { ok = false; }
          if (!ok) throw e;
          return renderPeerFeedback(res, user, params[0], { error: e.message }, 403);
        }
        return renderPeerFeedback(res, user, params[0], { errors: e.errors, errorTitle: e.message, formValues: e.values }, 422);
      }
      throw e;
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, status: svc.peerRequestFor(params[0], user.id).status });
    redirect(res, `/reviews/${encodeURIComponent(params[0])}/peer?saved=${submit ? 'submitted' : 'draft'}`);
  });
  route('POST', /^\/reviews\/([^/]+)\/peer\/decline$/, (req, res, { user, params, body }) => {
    try {
      svc.peerDecline(user, params[0], body.reason);
    } catch (e) {
      if (e instanceof AppError && (e.status === 422 || e.status === 403)) {
        if (wantsJson(req)) return sendJson(res, e.status, { ok: false, error: e.message, errors: (e.errors || []).map((x) => x.message) });
        let ok = true;
        try { svc.openPeerFeedback(user, params[0]); } catch { ok = false; }
        if (!ok) throw e;
        return renderPeerFeedback(res, user, params[0], e.status === 422 ? { errors: e.errors, errorTitle: e.message, declineValue: e.declineValue } : { error: e.message }, e.status);
      }
      throw e;
    }
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, status: 'peer_declined' });
    redirect(res, `/reviews/${encodeURIComponent(params[0])}/peer?saved=declined`);
  });

  // ---------- Phase 4: reminder job (R9), overdue list, History, CSV export ----------
  function withNotice(path, msg, hash = '') {
    const u = new URL(path, 'http://x');
    u.searchParams.set('notice', msg);
    return u.pathname + u.search + hash;
  }
  function reminderNotice(r) {
    const when = fmtDate(r.date);
    if (!r.plans.length) return `Reminder job ran for ${when}: no due date is today or in 3 days, so no reminders were sent.`;
    const names = r.sent.map((s) => s.name);
    let msg = `Reminder job ran for ${when}: ${r.sent.length} reminder email${r.sent.length === 1 ? '' : 's'} sent${names.length ? ` (${names.join(', ')})` : ''}.`;
    if (r.already_sent) msg += ` ${r.already_sent} ${r.already_sent === 1 ? 'was' : 'were'} already sent earlier and ${r.already_sent === 1 ? 'was' : 'were'} not sent again.`;
    return msg;
  }
  const reminderJson = (r) => ({
    ok: true, date: r.date, sent: r.sent.length, already_sent: r.already_sent,
    emails: r.sent.map((s) => ({ to: s.to, step: s.step, reminder: s.reminder, subject: s.subject, items: s.items })),
    steps: r.plans.map((p) => ({ cycle_id: p.cycle_id, step: p.step, reminder: p.when, due: p.due })),
  });

  // Admin UI button "Run reminder job now" (Cycle dashboard and Outbox).
  route('POST', /^\/reminders\/run$/, (req, res, { user }) => {
    requireAdmin(user);
    const r = svc.runReminderJob(user.id, { source: 'admin' });
    if (wantsJson(req)) return sendJson(res, 200, reminderJson(r));
    const active = svc.activeCycle();
    const back = safeBack(req, active ? `/cycles/${encodeURIComponent(active.id)}` : '/outbox');
    redirect(res, withNotice(back, reminderNotice(r), back.startsWith('/cycles/') ? '#reminders' : ''));
  });

  // Dev tools button "Run reminder job now".
  route('POST', /^\/dev\/reminders$/, (req, res, { user }) => {
    devOnly();
    const r = svc.runReminderJob(user ? user.id : null, { source: 'dev' });
    if (wantsJson(req)) return sendJson(res, 200, reminderJson(r));
    redirect(res, withNotice(safeBack(req), reminderNotice(r)));
  }, { auth: false });

  // Scheduled daily at 09:00 America/Chicago by an external scheduler. Protected by the
  // CRON_SECRET environment variable, sent in the X-Cron-Secret header (or "Authorization: Bearer <secret>").
  function cronSecretOk(req) {
    const secret = String(env.CRON_SECRET || '');
    if (!secret) throw new AppError(403, 'The reminder job endpoint is turned off: CRON_SECRET is not set.');
    const auth = String(req.headers.authorization || '');
    const got = String(req.headers['x-cron-secret'] || req.headers['cron-secret'] || req.headers.cron_secret
      || (auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''));
    const h = (s) => crypto.createHash('sha256').update(s).digest();
    if (!got || !crypto.timingSafeEqual(h(got), h(secret))) throw new AppError(403, 'Refused: the X-Cron-Secret header is missing or wrong.');
  }
  const cronHandler = (req, res) => {
    cronSecretOk(req);
    sendJson(res, 200, reminderJson(svc.runReminderJob(null, { source: 'cron' })));
  };
  route('POST', /^\/cron\/reminders$/, cronHandler, { auth: false });
  route('GET', /^\/cron\/reminders$/, cronHandler, { auth: false });

  // R9: the overdue list on its own (it is also on the Cycle dashboard).
  route('GET', /^\/cycles\/([^/]+)\/overdue$/, (req, res, { user, params }) => {
    requireAdmin(user);
    const cycle = svc.getCycle(params[0]);
    if (!cycle) throw new AppError(404, 'That cycle does not exist.');
    const overdue = svc.overdueList(cycle.id);
    if (wantsJson(req)) {
      return sendJson(res, 200, { ok: true, cycle: cycle.name, today: clock.today(), overdue: overdue.map((o) => ({
        step: o.step, kind: o.kind, label: o.label, review_id: o.review_id, person: o.owner_name, person_id: o.owner_id,
        employee: o.employee_name, peer: o.peer_name || null, status: o.status || null, due: o.due, days_overdue: o.days_overdue,
      })) });
    }
    send(res, 200, views.overduePage(makeCtx(user), { cycle, overdue }));
  });

  // Section 12: CSV export of a cycle (admins).
  route('GET', /^\/cycles\/([^/]+)\/export\.csv$/, (req, res, { user, params }) => {
    requireAdmin(user);
    const r = svc.exportCycleCsv(user, params[0]);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${r.filename}"`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    });
    res.end(r.csv);
  });

  // Section 9 screen 5: History. /history is my own; /people/<id>/history is a person's (admins; managers see the reviews they manage).
  function historyJson(h) {
    const base = { ok: true, mode: h.mode, person: { id: h.person.id, name: h.person.name } };
    if (h.mode === 'own') return { ...base, reviews: h.reviews, in_progress: h.inProgress };
    return { ...base, reviews: h.reviews.map((r) => ({
      id: r.id, cycle: r.cycle_name, cycle_status: r.cycle_status, manager: r.manager_name,
      self_status: r.self_status, self_submitted_at: r.self_submitted_at, peers_approved: r.peers.approved, peers_submitted: r.peers.submitted,
      manager_status: r.manager_status, manager_submitted_at: r.manager_submitted_at,
      overall_rating: r.manager_status === 'submitted' ? r.overall_rating : null,
      calibrated_rating: r.manager_status === 'submitted' ? r.calibrated_rating : null,
      final_rating: r.manager_status === 'submitted' ? rules.finalRating(r) : null,
      released_at: r.released_at, acknowledged_at: r.acknowledged_at, acknowledgement_comment: r.acknowledgement_comment,
    })) };
  }
  function renderHistory(req, res, user, personId, url) {
    const h = svc.historyView(user, personId);
    if (wantsJson(req)) return sendJson(res, 200, historyJson(h));
    send(res, 200, views.historyPage(makeCtx(user), { ...h, notice: url.searchParams.get('notice') || '' }));
  }
  route('GET', /^\/history$/, (req, res, { user, url }) => renderHistory(req, res, user, user.id, url));
  route('GET', /^\/people\/([^/]+)\/history$/, (req, res, { user, params, url }) => renderHistory(req, res, user, params[0], url));

  // ---------- Outbox (admin) ----------
  route('GET', /^\/outbox$/, (req, res, { user, url }) => {
    requireAdmin(user);
    const filter = { to: url.searchParams.get('to') || '', kind: url.searchParams.get('kind') || '' };
    const rows = svc.listOutbox(filter);
    if (wantsJson(req)) return sendJson(res, 200, { ok: true, emails: rows.map(({ seq, ...n }) => n) });
    send(res, 200, views.outboxPage(makeCtx(user), { rows, kinds: svc.outboxKinds(), filter, notice: url.searchParams.get('notice') || '' }));
  });

  // ---------- People (admin) ----------
  route('GET', /^\/people$/, (req, res, { user, url }) => {
    requireAdmin(user);
    send(res, 200, views.peoplePage(makeCtx(user), { people: svc.listPeople(), notice: url.searchParams.get('notice') }));
  });
  route('GET', /^\/people\/new$/, (req, res, { user }) => {
    requireAdmin(user);
    send(res, 200, views.personForm(makeCtx(user), { people: svc.listPeople(), isNew: true, person: { role: 'member', active: 1, pronouns: 'they', start_date: clock.today() } }));
  });
  route('POST', /^\/people$/, (req, res, { user, body }) => {
    requireAdmin(user);
    try {
      const p = svc.createPerson(user, body);
      redirect(res, `/people?notice=${encodeURIComponent(`${p.name} was added.`)}`);
    } catch (e) {
      if (e.status !== 422) throw e;
      send(res, 422, views.personForm(makeCtx(user), { people: svc.listPeople(), isNew: true, person: e.values, errors: e.errors }));
    }
  });
  route('GET', /^\/people\/([^/]+)\/edit$/, (req, res, { user, params }) => {
    requireAdmin(user);
    const p = svc.getPerson(params[0]);
    if (!p) throw new AppError(404, 'That person does not exist.');
    send(res, 200, views.personForm(makeCtx(user), { people: svc.listPeople(), person: p }));
  });
  route('POST', /^\/people\/([^/]+)$/, (req, res, { user, params, body }) => {
    requireAdmin(user);
    try {
      const p = svc.updatePerson(user, params[0], body);
      redirect(res, `/people?notice=${encodeURIComponent(`${p.name} was saved.`)}`);
    } catch (e) {
      if (e.status !== 422) throw e;
      send(res, 422, views.personForm(makeCtx(user), { people: svc.listPeople(), person: e.values, errors: e.errors }));
    }
  });

  // ---------- Templates (admin) ----------
  route('GET', /^\/templates$/, (req, res, { user, url }) => {
    requireAdmin(user);
    const templates = svc.listTemplates();
    const inUse = Object.fromEntries(templates.map((t) => [t.id, svc.templateInUse(t.id)]));
    send(res, 200, views.templatesPage(makeCtx(user), { templates, inUse, notice: url.searchParams.get('notice') }));
  });
  route('GET', /^\/templates\/new$/, (req, res, { user }) => {
    requireAdmin(user);
    send(res, 200, views.templateForm(makeCtx(user), { isNew: true }));
  });
  route('POST', /^\/templates$/, (req, res, { user, body }) => {
    requireAdmin(user);
    const questions = parseTemplateForm(body, null);
    try {
      const t = svc.createTemplate(user, body.name, questions);
      redirect(res, `/templates/${encodeURIComponent(t.id)}?notice=${encodeURIComponent('Template created.')}`);
    } catch (e) {
      if (e.status !== 422) throw e;
      send(res, 422, views.templateForm(makeCtx(user), { isNew: true, template: { name: body.name, questions }, errors: e.errors }));
    }
  });
  route('GET', /^\/templates\/([^/]+)$/, (req, res, { user, params, url }) => {
    requireAdmin(user);
    const t = svc.getTemplate(params[0]);
    if (!t) throw new AppError(404, 'That template does not exist.');
    send(res, 200, views.templateForm(makeCtx(user), { template: t, readOnly: svc.templateInUse(t.id), notice: url.searchParams.get('notice') }));
  });
  route('POST', /^\/templates\/([^/]+)$/, (req, res, { user, params, body }) => {
    requireAdmin(user);
    const existing = svc.getTemplate(params[0]);
    if (!existing) throw new AppError(404, 'That template does not exist.');
    const questions = parseTemplateForm(body, existing);
    try {
      svc.updateTemplate(user, params[0], body.name, questions);
      redirect(res, `/templates/${encodeURIComponent(params[0])}?notice=${encodeURIComponent('Template saved.')}`);
    } catch (e) {
      if (e.status !== 422) throw e;
      send(res, 422, views.templateForm(makeCtx(user), { template: { id: params[0], name: body.name, questions }, errors: e.errors }));
    }
  });
  route('POST', /^\/templates\/([^/]+)\/duplicate$/, (req, res, { user, params }) => {
    requireAdmin(user);
    const t = svc.duplicateTemplate(user, params[0]);
    redirect(res, `/templates/${encodeURIComponent(t.id)}?notice=${encodeURIComponent('Template duplicated.')}`);
  });

  // ---------- Cycles (admin) ----------
  route('GET', /^\/cycles$/, (req, res, { user, url }) => {
    requireAdmin(user);
    const cycles = svc.listCycles();
    const templatesById = Object.fromEntries(svc.listTemplates().map((t) => [t.id, t]));
    const counts = Object.fromEntries(db.prepare('SELECT cycle_id, COUNT(*) AS n FROM reviews GROUP BY cycle_id').all().map((r) => [r.cycle_id, r.n]));
    send(res, 200, views.cyclesPage(makeCtx(user), { cycles, templatesById, counts, notice: url.searchParams.get('notice') }));
  });
  route('GET', /^\/cycles\/new$/, (req, res, { user }) => {
    requireAdmin(user);
    send(res, 200, views.cycleNewPage(makeCtx(user), { templates: svc.listTemplates() }));
  });
  route('POST', /^\/cycles$/, (req, res, { user, body }) => {
    requireAdmin(user);
    try {
      const c = svc.createCycle(user, body);
      redirect(res, `/cycles/${encodeURIComponent(c.id)}?notice=${encodeURIComponent('Cycle created as a draft.')}`);
    } catch (e) {
      if (e.status !== 422) throw e;
      send(res, 422, views.cycleNewPage(makeCtx(user), { templates: svc.listTemplates(), cycle: e.values, errors: e.errors }));
    }
  });
  function renderCycle(res, user, id, extra = {}, status = 200) {
    const cycle = svc.getCycle(id);
    if (!cycle) throw new AppError(404, 'That cycle does not exist.');
    send(res, status, views.cycleDetailPage(makeCtx(user), {
      cycle, template: svc.getTemplate(cycle.template_id), templates: svc.listTemplates(),
      reviews: cycle.status === 'draft' ? [] : svc.dashboardRows(id), now: clock.now(),
      overdue: cycle.status === 'active' ? svc.overdueList(id) : [], lastReminderRun: svc.lastReminderRun(), ...extra,
    }));
  }
  route('GET', /^\/cycles\/([^/]+)$/, (req, res, { user, params, url }) => {
    requireAdmin(user);
    renderCycle(res, user, params[0], { notice: url.searchParams.get('notice') });
  });
  route('POST', /^\/cycles\/([^/]+)$/, (req, res, { user, params, body }) => {
    requireAdmin(user);
    try {
      svc.updateCycle(user, params[0], body);
      redirect(res, `/cycles/${encodeURIComponent(params[0])}?notice=${encodeURIComponent('Cycle saved.')}`);
    } catch (e) {
      if (e.status !== 422) throw e;
      renderCycle(res, user, params[0], { errors: e.errors, formValues: e.values }, 422);
    }
  });
  route('POST', /^\/cycles\/([^/]+)\/launch$/, (req, res, { user, params }) => {
    requireAdmin(user);
    try {
      const r = svc.launchCycle(user, params[0]);
      if (wantsJson(req)) return sendJson(res, 200, { ok: true, reviews: r.reviewIds.length });
      redirect(res, `/cycles/${encodeURIComponent(params[0])}?notice=${encodeURIComponent(`Launched. ${r.reviewIds.length} reviews were created and each employee was emailed.`)}`);
    } catch (e) {
      if (!(e instanceof AppError) || (e.status !== 422 && e.status !== 409)) throw e;
      if (wantsJson(req)) return sendJson(res, e.status, { ok: false, error: e.message, errors: e.errors || [e.message] });
      renderCycle(res, user, params[0], { errors: e.errors || [e.message] }, e.status);
    }
  });

  // ---------- dispatcher ----------
  async function handle(req, res) {
    let user = null;
    try {
      const url = new URL(req.url, 'http://localhost');
      const cookies = parseCookies(req.headers.cookie);
      user = svc.sessionPerson(cookies.sid);
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      let body = {};
      if (method === 'POST') body = parseBody(await readBody(req), req.headers['content-type']);
      let pathMatched = false;
      for (const r of routes) {
        const m = r.pattern.exec(url.pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== method) continue;
        if (r.auth && !user) {
          if (cookies.sid) {
            // A session whose person is no longer active.
            return send(res, 403, views.loginPage(makeCtx(null), { googleEnabled, error: 'Ask people operations to add you.' }), { 'Set-Cookie': clearCookie });
          }
          if (method === 'GET') return redirect(res, '/login');
          return send(res, 401, views.errorPage(makeCtx(null), 401, 'Sign in first.'));
        }
        return await r.handler(req, res, { url, cookies, user, body, params: m.slice(1).map(decodeURIComponent) });
      }
      throw new AppError(pathMatched ? 405 : 404, pathMatched ? 'Method not allowed.' : 'Page not found.');
    } catch (e) {
      const status = e instanceof AppError ? e.status : 500;
      if (status === 500) console.error(e);
      const message = e instanceof AppError ? e.message : 'Something went wrong.';
      if (res.headersSent) return res.end();
      if (wantsJson(req)) return sendJson(res, status, { ok: false, error: message });
      send(res, status, views.errorPage(makeCtx(user), status, message, e instanceof AppError ? e.links : []));
    }
  }

  return { db, clock, svc, handle, reset, isDev, close: () => db.close() };
}

module.exports = { createApp, DEFAULT_SEED_NOW };
