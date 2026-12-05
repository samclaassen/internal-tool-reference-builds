// HTTP layer: routing, sessions, form/JSON handling. Business rules live in services.js.
import { createServices } from './services.js';
import { loadSeed, isSeeded } from './seed.js';
import { HOUR_MS, DAY_MS } from './clock.js';
import { AppError, ADMIN_ONLY_PAGE, NOT_ON_TEAM, dateInZone, STATUS_LABELS } from './rules.js';
import * as V from './views.js';
import * as TV from './theme-views.js';
import * as FV from './followup-views.js';

const MAX_BODY = 2 * 1024 * 1024;

export function createApp({
  db, clock, dev = true, inboundSecret = 'dev-inbound-secret', cronSecret = dev ? 'dev-cron-secret' : null, appUrl = null, quiet = false, mailer,
}) {
  const svc = createServices(db, clock, { quiet, appUrl, mailer });
  if (!isSeeded(db)) loadSeed(db, clock);
  const secureCookies = !!(appUrl && appUrl.startsWith('https://'));
  const routes = [];
  const route = (method, pattern, handler, opts = {}) => routes.push({ method, pattern, handler, ...opts });

  // ---------- request helpers ----------
  function parseCookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }
  function cookie(name, value, { maxAge } = {}) {
    let c = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax`;
    if (maxAge !== undefined) c += `; Max-Age=${maxAge}`;
    if (secureCookies) c += '; Secure';
    return c;
  }
  async function readRaw(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new AppError(413, 'That request is too large.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  async function readBody(req) {
    if (req.method === 'GET' || req.method === 'HEAD') return {};
    const raw = await readRaw(req);
    const type = String(req.headers['content-type'] || '');
    if (!raw) return {};
    if (type.includes('application/json')) {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch {
        throw new AppError(400, 'The request body is not valid JSON.');
      }
    }
    const out = {};
    for (const [k, v] of new URLSearchParams(raw)) {
      if (k in out) out[k] = [].concat(out[k], v);
      else out[k] = v;
    }
    return out;
  }
  const one = (v) => (Array.isArray(v) ? v[v.length - 1] : v);
  const wantsJson = (req) => String(req.headers.accept || '').includes('application/json')
    || String(req.headers['content-type'] || '').includes('application/json');

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(body);
  }
  function sendJson(res, status, obj, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(obj));
  }
  function redirect(res, location, extraCookies = []) {
    res.writeHead(303, { Location: location, 'Set-Cookie': extraCookies, 'Cache-Control': 'no-store' });
    res.end();
  }
  const flashCookie = (message, type = 'ok') => cookie('flash', JSON.stringify({ message, type }), { maxAge: 60 });
  const safeBack = (v) => {
    const s = String(one(v) || '/');
    return s.startsWith('/') && !s.startsWith('//') ? s : '/';
  };

  function baseCtx(req, url, person) {
    const cookies = parseCookies(req);
    let flash = null;
    if (cookies.flash) { try { flash = JSON.parse(cookies.flash); } catch { /* ignore */ } }
    return {
      person,
      dev,
      path: url.pathname + url.search,
      settings: svc.getSettings(),
      flash,
      allPeople: dev ? svc.listPeople() : [],
      pendingFollowUps: person && person.active ? svc.countPendingFollowUps() : 0,
      nowIso: clock.nowIso(),
      clockOffsetMs: clock.offsetMs(),
    };
  }

  function sendPage(res, ctx, status, html) {
    const headers = ctx.flash ? { 'Set-Cookie': cookie('flash', '', { maxAge: 0 }) } : {};
    send(res, status, html, headers);
  }

  // ---------- routes: auth ----------
  route('GET', '/sign-in', ({ res, ctx }) => {
    if (ctx.person && ctx.person.active) return redirect(res, '/');
    sendPage(res, ctx, 200, V.signInPage(ctx));
  }, { public: true });

  route('POST', '/sign-in', ({ req, res, ctx, body, json }) => {
    const base = appUrl || `http://${req.headers.host}`;
    try {
      const { person, link } = svc.requestSignIn(one(body.email), base);
      if (json) return sendJson(res, 200, { ok: true, sent_to: person.email, ...(dev ? { dev_link: link } : {}) });
      sendPage(res, ctx, 200, V.signInPage(ctx, { sentTo: person.email, devLink: dev ? link : '' }));
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      if (json) return sendJson(res, err.status, { error: err.message });
      sendPage(res, ctx, err.status, V.signInPage(ctx, { email: one(body.email), error: err.message }));
    }
  }, { public: true });

  route('GET', '/auth/verify', ({ res, ctx, url }) => {
    try {
      const sid = svc.verifySignInToken(url.searchParams.get('token'));
      redirect(res, '/', [cookie('sid', sid, { maxAge: 30 * 86400 })]);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      if (err.message === NOT_ON_TEAM) return sendPage(res, ctx, 403, V.notOnTeamPage(ctx));
      sendPage(res, ctx, err.status, V.signInPage(ctx, { error: err.message }));
    }
  }, { public: true });

  route('POST', '/sign-out', ({ req, res }) => {
    svc.endSession(parseCookies(req).sid);
    redirect(res, '/sign-in', [cookie('sid', '', { maxAge: 0 })]);
  }, { public: true });

  // ---------- routes: Inbox (section 9, screen 1) ----------
  const inboxFilters = (url) => ({
    tab: svc.TABS.includes(url.searchParams.get('tab')) ? url.searchParams.get('tab') : 'inbox',
    source: String(url.searchParams.get('source') || ''),
    customer_id: String(url.searchParams.get('customer') || ''),
    q: String(url.searchParams.get('q') || '').trim().slice(0, 200),
  });

  route('GET', '/', ({ res, ctx, url, json }) => {
    const filters = inboxFilters(url);
    let list;
    try {
      list = svc.listFeedback(filters);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      filters.source = '';
      list = svc.listFeedback(filters);
    }
    if (json) return sendJson(res, 200, list);
    const allCustomers = svc.listCustomers();
    sendPage(res, ctx, 200, V.inboxPage(ctx, {
      list, filters, allCustomers, activeCustomers: allCustomers.filter((c) => !c.archived), themes: svc.listThemes(),
    }));
  });
  route('GET', '/inbox', ({ res, url }) => redirect(res, `/${url.search}`));

  const todayInZone = () => dateInZone(clock.now(), svc.getSettings().time_zone);
  route('GET', '/feedback/new', ({ res, ctx }) => {
    sendPage(res, ctx, 200, V.capturePage(ctx, { customers: svc.listCustomers({ includeArchived: false }), today: todayInZone() }));
  });

  const captureValues = (body) => {
    const v = {};
    for (const k of ['customer_id', 'source', 'from_name', 'from_email', 'quote', 'received_at']) v[k] = one(body[k]);
    return v;
  };
  route('POST', '/feedback', ({ res, ctx, body, json, actor }) => {
    const values = captureValues(body);
    try {
      const f = svc.captureFeedback(actor, values);
      if (json) return sendJson(res, 201, { feedback: f });
      redirect(res, '/', [flashCookie(`Captured feedback from ${f.customer_name}. It's in the Inbox tab.`)]);
    } catch (err) {
      if (!(err instanceof AppError) || json || err.status === 401 || err.status === 403) throw err;
      sendPage(res, ctx, err.status, V.capturePage(ctx, {
        customers: svc.listCustomers({ includeArchived: false }), values, error: err.message, today: todayInZone(),
      }));
    }
  });

  // Triage actions. Forms redirect back with a message; JSON callers get the row or { error } with a status code.
  // expected_theme_id is what the person saw, so a change made by someone else in the meantime is refused.
  const expected = (body) => (body.expected_theme_id === undefined ? undefined : String(one(body.expected_theme_id) ?? ''));
  function triage(pattern, run) {
    route('POST', pattern, ({ res, params, body, json, actor }) => {
      const back = safeBack(body.back);
      try {
        const { result, message } = run(actor, params[0], body);
        if (json) return sendJson(res, 200, result);
        redirect(res, back, [flashCookie(message)]);
      } catch (err) {
        if (!(err instanceof AppError) || json || err.status === 401) throw err;
        redirect(res, back, [flashCookie(err.message, 'err')]);
      }
    });
  }
  const who = (f) => f.customer_name ?? 'Unknown sender';

  triage(/^\/feedback\/([\w-]+)\/link$/, (actor, id, body) => {
    const r = svc.linkFeedback(actor, id, {
      theme_id: one(body.theme_id), new_theme_name: one(body.new_theme_name), expected_theme_id: expected(body),
    });
    const verb = r.fromThemeName ? `Moved ${who(r.feedback)}'s feedback from ${r.fromThemeName} to` : `Linked ${who(r.feedback)}'s feedback to`;
    return {
      result: { feedback: r.feedback, theme: r.theme, created_theme: r.createdTheme },
      message: `${verb} ${r.theme.name}${r.createdTheme ? ' (a new theme)' : ''}. It's on the Linked tab.${r.addedToFollowUps ? ` ${who(r.feedback)} was added to the ${r.theme.name} follow-up list.` : ''}`,
    };
  });
  triage(/^\/feedback\/([\w-]+)\/unlink$/, (actor, id, body) => {
    const r = svc.unlinkFeedback(actor, id, { expected_theme_id: expected(body) });
    return { result: { feedback: r.feedback }, message: `Unlinked ${who(r.feedback)}'s feedback from ${r.fromThemeName}. It's back in the Inbox tab.` };
  });
  triage(/^\/feedback\/([\w-]+)\/assign$/, (actor, id, body) => {
    const f = svc.assignCustomer(actor, id, one(body.customer_id));
    return { result: { feedback: f }, message: `Assigned the feedback to ${f.customer_name}. It's in the Inbox tab.` };
  });
  triage(/^\/feedback\/([\w-]+)\/dismiss$/, (actor, id, body) => {
    const f = svc.dismissFeedback(actor, id, { reason: one(body.reason) });
    return { result: { feedback: f }, message: `Dismissed ${who(f)}'s feedback. It's on the Dismissed tab.` };
  });
  triage(/^\/feedback\/([\w-]+)\/restore$/, (actor, id) => {
    const f = svc.restoreFeedback(actor, id);
    return { result: { feedback: f }, message: `Restored ${who(f)}'s feedback to the ${f.customer_id ? 'Inbox' : 'Needs customer'} tab.` };
  });

  // Delete (Admin, R14). The server refuses non-admins; the button is only shown to admins.
  triage(/^\/feedback\/([\w-]+)\/delete$/, (actor, id) => {
    const r = svc.deleteFeedback(actor, id);
    return { result: { deleted: r }, message: `Deleted the feedback${r.customer_name ? ` from ${r.customer_name}` : ''}. Its words and sender are gone from every list.` };
  });

  // ---------- routes: Themes, Theme and Roadmap (section 9, screens 2 to 4) ----------
  // Metrics and ranking are computed on the server from current rows on every request (section 6).
  const themesView = (ctx, sort, extra = {}) => TV.themesPage(ctx, { list: svc.listThemesRanked({ sort }), ...extra });

  route('GET', '/themes', ({ res, ctx, url, json }) => {
    const sort = String(url.searchParams.get('sort') || 'evidence');
    if (json) return sendJson(res, 200, svc.listThemesRanked({ sort }));
    sendPage(res, ctx, 200, themesView(ctx, sort));
  });

  route('POST', '/themes', ({ res, ctx, body, json, actor }) => {
    const values = { name: one(body.name), description: one(body.description) };
    try {
      const t = svc.createTheme(actor, values);
      if (json) return sendJson(res, 201, { theme: svc.themeWithMetrics(t.id) });
      redirect(res, `/themes/${t.id}`, [flashCookie(`Created the theme ${t.name}. Link feedback to it from the Inbox.`)]);
    } catch (err) {
      if (!(err instanceof AppError) || json || err.status === 401 || err.status === 403) throw err;
      sendPage(res, ctx, err.status, themesView(ctx, 'evidence', { values, error: err.message }));
    }
  });

  route('GET', '/roadmap', ({ res, ctx, json }) => {
    const lanes = svc.roadmap();
    if (json) return sendJson(res, 200, { lanes });
    sendPage(res, ctx, 200, TV.roadmapPage(ctx, { lanes }));
  });

  route('GET', /^\/themes\/([\w-]+)$/, ({ res, ctx, params, json, actor }) => {
    const detail = svc.getThemeDetail(params[0]);
    const canManage = svc.canManage(actor, detail.theme);
    const followUps = svc.followUpsForTheme(detail.theme.id);
    if (json) return sendJson(res, 200, { ...detail, can_manage: canManage, follow_ups: followUps });
    sendPage(res, ctx, 200, TV.themePage(ctx, {
      detail, canManage, followUps, themes: svc.listThemes(), customers: svc.listCustomers(), people: svc.listPeople(),
    }));
  });

  // Theme actions. Forms redirect back to the Theme screen with a message; JSON callers get the result or { error }.
  function themeAction(pattern, run) {
    route('POST', pattern, ({ res, params, body, json, actor }) => {
      const back = body.back === undefined ? `/themes/${params[0]}` : safeBack(body.back);
      try {
        const { result, message } = run(actor, params, body);
        if (json) return sendJson(res, 200, result);
        redirect(res, back, [flashCookie(message)]);
      } catch (err) {
        if (!(err instanceof AppError) || json || err.status === 401 || err.status === 404) throw err;
        redirect(res, back, [flashCookie(err.message, 'err')]);
      }
    });
  }
  themeAction(/^\/themes\/([\w-]+)\/votes$/, (actor, [id], body) => {
    const r = svc.recordVote(actor, id, one(body.customer_id));
    return { result: r, message: `Recorded a vote from ${r.customer.name} for ${r.theme.name}.${r.added_to_follow_ups ? ` ${r.customer.name} was added to its follow-up list.` : ''}` };
  });
  themeAction(/^\/themes\/([\w-]+)\/votes\/([\w-]+)\/remove$/, (actor, [id, customerId]) => {
    const r = svc.removeVote(actor, id, customerId);
    return { result: r, message: `Removed ${r.customer.name}'s vote for ${r.theme.name}.` };
  });
  themeAction(/^\/themes\/([\w-]+)\/promote$/, (actor, [id], body) => {
    const r = svc.promoteTheme(actor, id, { owner_id: one(body.owner_id) });
    return { result: r, message: `Promoted ${r.theme.name} to the roadmap with ${r.owner.name} as owner. It's in the Under review lane.` };
  });
  themeAction(/^\/themes\/([\w-]+)\/status$/, (actor, [id], body) => {
    const r = svc.changeStatus(actor, id, {
      status: one(body.status), note: one(body.note),
      expected_status: body.expected_status === undefined ? undefined : one(body.expected_status),
    });
    const created = r.follow_ups_created === undefined ? ''
      : ` ${r.follow_ups_created} account${r.follow_ups_created === 1 ? ' is' : 's are'} on its follow-up list.`;
    const cancelled = r.follow_ups_cancelled ? ` Cancelled ${r.follow_ups_cancelled} pending follow-up${r.follow_ups_cancelled === 1 ? '' : 's'}.` : '';
    return { result: r, message: `Moved ${r.theme.name} to ${STATUS_LABELS[r.to]}.${cancelled}${created}` };
  });
  themeAction(/^\/themes\/([\w-]+)\/owner$/, (actor, [id], body) => {
    const r = svc.changeOwner(actor, id, { owner_id: one(body.owner_id) });
    return { result: r, message: `${r.owner.name} now owns ${r.theme.name}.` };
  });

  // ---------- routes: Follow-ups (section 9, screen 5; R9 to R11) ----------
  route('GET', '/follow-ups', ({ res, ctx, json, actor }) => {
    const pending = svc.listPendingFollowUps();
    const done = svc.listDoneOnCurrentShipments();
    if (json) return sendJson(res, 200, { pending, done });
    sendPage(res, ctx, 200, FV.followUpsPage(ctx, { pending, done, canWork: (fu) => svc.canWorkFollowUps(actor, fu) }));
  });

  function followUpAction(pattern, run) {
    route('POST', pattern, ({ res, params, body, json, actor }) => {
      const back = safeBack(body.back ?? '/follow-ups');
      try {
        const { result, message } = run(actor, params[0], body);
        if (json) return sendJson(res, 200, result);
        redirect(res, back, [flashCookie(message)]);
      } catch (err) {
        if (!(err instanceof AppError) || json || err.status === 401) throw err;
        redirect(res, back, [flashCookie(err.message, 'err')]);
      }
    });
  }
  followUpAction(/^\/follow-ups\/([\w-]+)\/send$/, (actor, id) => {
    const r = svc.sendUpdate(actor, id);
    const n = r.sent_to.length;
    return { result: r, message: `Queued ${n} email${n === 1 ? '' : 's'} to ${r.sent_to.join(', ')}. ${r.followUp.customer_name} is marked Emailed by ${actor.name}.` };
  });
  followUpAction(/^\/follow-ups\/([\w-]+)\/contacted$/, (actor, id, body) => {
    const r = svc.markContacted(actor, id, { note: one(body.note) });
    return { result: r, message: `${r.followUp.customer_name} is marked Contacted by ${actor.name}.` };
  });

  // ---------- routes: CSV export (any member) ----------
  function sendCsv(res, filename, csv) {
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${filename}"`,
    });
    res.end(csv);
  }
  route('GET', '/export/themes.csv', ({ res, url, actor }) => {
    const csv = svc.exportThemesCsv(actor, { sort: String(url.searchParams.get('sort') || 'evidence') });
    sendCsv(res, `themes-${svc.exportFileDate()}.csv`, csv);
  });
  route('GET', '/export/feedback.csv', ({ res, actor }) => {
    sendCsv(res, `feedback-${svc.exportFileDate()}.csv`, svc.exportFeedbackCsv(actor));
  });

  // ---------- routes: scheduled job (section 10) ----------
  // An hourly cron calls this with the CRON_SECRET, as "Authorization: Bearer <secret>" or "X-Cron-Secret: <secret>".
  // GET is accepted too, because some cron services (Vercel Cron) only send GET.
  const cronJob = ({ req, res }) => {
    if (!cronSecret) return sendJson(res, 503, { error: 'CRON_SECRET is not configured.' });
    const header = req.headers['x-cron-secret'] ? `Bearer ${req.headers['x-cron-secret']}` : req.headers.authorization;
    if (!svc.inboundAuthorized(header, cronSecret)) {
      return sendJson(res, 401, { error: 'Missing or wrong cron secret.' }, { 'WWW-Authenticate': 'Bearer' });
    }
    sendJson(res, 200, { ok: true, ...svc.runRetryJob() });
  };
  route('POST', '/api/cron/retry-notifications', cronJob, { public: true, rawBody: true });
  route('GET', '/api/cron/retry-notifications', cronJob, { public: true, rawBody: true });

  // ---------- routes: inbound endpoint (section 11) ----------
  // Public (no session) but protected by the INBOUND_SECRET bearer token, checked before the body is read.
  route('POST', '/api/inbound', async ({ req, res }) => {
    try {
      if (!svc.inboundAuthorized(req.headers.authorization, inboundSecret)) {
        return sendJson(res, 401, { error: 'Missing or wrong inbound secret.' }, { 'WWW-Authenticate': 'Bearer' });
      }
      const raw = await readRaw(req);
      let body;
      try { body = raw ? JSON.parse(raw) : null; } catch { throw new AppError(400, 'The request body is not valid JSON.'); }
      const r = svc.receiveInbound(body);
      sendJson(res, r.created ? 201 : 200, { id: r.feedback.id, duplicate: !r.created });
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      sendJson(res, err.status, { error: err.message });
    }
  }, { public: true, rawBody: true });

  // ---------- routes: Activity (section 9, screen 9) ----------
  route('GET', '/activity', ({ res, ctx, url, json }) => {
    const themeId = String(url.searchParams.get('theme') || '');
    const activity = svc.listActivity({ theme_id: themeId, page: url.searchParams.get('page') });
    if (json) return sendJson(res, 200, activity);
    sendPage(res, ctx, 200, V.activityPage(ctx, { activity, themes: svc.listThemes(), themeId, lookups: svc.activityLookups() }));
  });

  route('GET', '/healthz', ({ res }) => sendJson(res, 200, { ok: true, now: clock.nowIso(), dev }), { public: true });

  // ---------- routes: Admin: Customers ----------
  const customerValues = (body) => ({ name: one(body.name), domains: one(body.domains), mrr: one(body.mrr) });
  const customersPage = (ctx, extra = {}) => V.customersPage(ctx, { customers: svc.listCustomers(), totalCents: svc.totalMrrCents(), ...extra });

  route('GET', '/admin/customers', ({ res, ctx, json }) => {
    if (json) return sendJson(res, 200, { customers: svc.listCustomers(), total_mrr_cents: svc.totalMrrCents() });
    sendPage(res, ctx, 200, customersPage(ctx));
  }, { admin: true });

  route('POST', '/admin/customers', ({ res, ctx, body, json, actor }) => {
    try {
      const c = svc.createCustomer(actor, customerValues(body));
      if (json) return sendJson(res, 201, { customer: c });
      redirect(res, '/admin/customers', [flashCookie(`Added ${c.name}.`)]);
    } catch (err) {
      if (!(err instanceof AppError) || json || err.status === 403) throw err;
      sendPage(res, ctx, err.status, customersPage(ctx, { error: err.message, values: customerValues(body) }));
    }
  }, { admin: true });

  route('GET', '/admin/customers/import', ({ res, ctx }) => sendPage(res, ctx, 200, V.importPage(ctx, {})), { admin: true });

  route('POST', '/admin/customers/import/preview', ({ res, ctx, body, json, actor }) => {
    const csv = String(one(body.csv) ?? '');
    try {
      const preview = svc.previewImport(actor, csv);
      if (json) return sendJson(res, 200, preview);
      sendPage(res, ctx, 200, V.importPage(ctx, { csv, preview }));
    } catch (err) {
      if (!(err instanceof AppError) || json || err.status === 403) throw err;
      sendPage(res, ctx, err.status, V.importPage(ctx, { csv, error: err.message }));
    }
  }, { admin: true });

  route('POST', '/admin/customers/import', ({ res, ctx, body, json, actor }) => {
    const csv = String(one(body.csv) ?? '');
    try {
      const result = svc.commitImport(actor, csv);
      if (json) return sendJson(res, 201, result);
      const names = result.created.map((c) => c.name).join(', ');
      const skipped = result.skipped.length ? ` Skipped ${result.skipped.length} row${result.skipped.length === 1 ? '' : 's'} with problems.` : '';
      redirect(res, '/admin/customers', [flashCookie(`Imported ${result.created.length} customer${result.created.length === 1 ? '' : 's'}: ${names}.${skipped}`)]);
    } catch (err) {
      if (!(err instanceof AppError) || json || err.status === 403) throw err;
      let preview = null;
      try { preview = svc.previewImport(actor, csv); } catch { /* show the error only */ }
      sendPage(res, ctx, err.status, V.importPage(ctx, { csv, error: err.message, preview }));
    }
  }, { admin: true });

  route('GET', /^\/admin\/customers\/([\w-]+)$/, ({ res, ctx, params, json }) => {
    const customer = svc.getCustomer(params[0]);
    if (!customer) throw new AppError(404, 'That customer does not exist.');
    if (json) return sendJson(res, 200, { customer });
    sendPage(res, ctx, 200, V.customerEditPage(ctx, { customer }));
  }, { admin: true });

  route('POST', /^\/admin\/customers\/([\w-]+)$/, ({ res, ctx, params, body, json, actor }) => {
    // Partial updates are allowed for API callers: only the fields sent are changed.
    const input = {};
    for (const k of ['name', 'domains', 'mrr', 'mrr_cents']) if (body[k] !== undefined) input[k] = one(body[k]);
    try {
      const c = svc.updateCustomer(actor, params[0], input);
      if (json) return sendJson(res, 200, { customer: c });
      redirect(res, '/admin/customers', [flashCookie(`Saved ${c.name}.`)]);
    } catch (err) {
      if (!(err instanceof AppError) || json || err.status === 403 || err.status === 404) throw err;
      const customer = svc.getCustomer(params[0]);
      sendPage(res, ctx, err.status, V.customerEditPage(ctx, { customer, error: err.message, values: customerValues(body) }));
    }
  }, { admin: true });

  route('POST', /^\/admin\/customers\/([\w-]+)\/archive$/, ({ res, params, body, json, actor }) => {
    const archived = String(one(body.archived) ?? '1') !== '0' && one(body.archived) !== false;
    const c = svc.setCustomerArchived(actor, params[0], archived);
    if (json) return sendJson(res, 200, { customer: c });
    redirect(res, '/admin/customers', [flashCookie(`${c.archived ? 'Archived' : 'Unarchived'} ${c.name}.`)]);
  }, { admin: true });

  // ---------- routes: Admin: People ----------
  const personValues = (body, extra = {}) => ({
    name: one(body.name), email: one(body.email),
    is_admin: body.is_admin === undefined ? undefined : one(body.is_admin),
    active: body.active === undefined ? undefined : one(body.active), ...extra,
  });
  const truthyish = (v) => v === true || v === '1' || v === 'on' || v === 'true';

  route('GET', '/admin/people', ({ res, ctx, json }) => {
    if (json) return sendJson(res, 200, { people: svc.listPeople() });
    sendPage(res, ctx, 200, V.peoplePage(ctx, { people: svc.listPeople() }));
  }, { admin: true });

  route('POST', '/admin/people', ({ res, ctx, body, json, actor }) => {
    try {
      const p = svc.createPerson(actor, personValues(body));
      if (json) return sendJson(res, 201, { person: p });
      redirect(res, '/admin/people', [flashCookie(`Added ${p.name}. They can sign in with ${p.email}.`)]);
    } catch (err) {
      if (!(err instanceof AppError) || json || err.status === 403) throw err;
      const v = personValues(body);
      sendPage(res, ctx, err.status, V.peoplePage(ctx, { people: svc.listPeople(), error: err.message, values: { ...v, is_admin: truthyish(v.is_admin) } }));
    }
  }, { admin: true });

  route('GET', /^\/admin\/people\/([\w-]+)$/, ({ res, ctx, params, json }) => {
    const person = svc.getPerson(params[0]);
    if (!person) throw new AppError(404, 'That person does not exist.');
    if (json) return sendJson(res, 200, { person });
    sendPage(res, ctx, 200, V.personEditPage(ctx, { person }));
  }, { admin: true });

  route('POST', /^\/admin\/people\/([\w-]+)$/, ({ res, ctx, params, body, json, actor }) => {
    try {
      const p = svc.updatePerson(actor, params[0], personValues(body));
      if (json) return sendJson(res, 200, { person: p });
      redirect(res, '/admin/people', [flashCookie(`Saved ${p.name}.`)]);
    } catch (err) {
      if (!(err instanceof AppError) || json || err.status === 403 || err.status === 404) throw err;
      const person = svc.getPerson(params[0]);
      const v = personValues(body);
      sendPage(res, ctx, err.status, V.personEditPage(ctx, { person, error: err.message, values: { ...v, is_admin: truthyish(v.is_admin), active: truthyish(v.active) } }));
    }
  }, { admin: true });

  // ---------- routes: Admin: Settings ----------
  const timeZones = Intl.supportedValuesOf('timeZone');
  route('GET', '/admin/settings', ({ res, ctx, json }) => {
    if (json) return sendJson(res, 200, { settings: svc.getSettings() });
    sendPage(res, ctx, 200, V.settingsPage(ctx, { values: svc.getSettings(), timeZones }));
  }, { admin: true });

  route('POST', '/admin/settings', ({ res, ctx, body, json, actor }) => {
    const input = {};
    for (const k of ['company_name', 'time_zone', 'follow_up_template']) if (body[k] !== undefined) input[k] = one(body[k]);
    try {
      const s = svc.updateSettings(actor, input);
      if (json) return sendJson(res, 200, { settings: s });
      redirect(res, '/admin/settings', [flashCookie('Settings saved.')]);
    } catch (err) {
      if (!(err instanceof AppError) || json || err.status === 403) throw err;
      const values = { ...svc.getSettings(), ...input };
      sendPage(res, ctx, err.status, V.settingsPage(ctx, { values, error: err.message, timeZones }));
    }
  }, { admin: true });

  // ---------- routes: Admin: Outbox (section 9, screen 8) ----------
  route('GET', '/admin/outbox', ({ res, ctx, json, actor }) => {
    const notifications = svc.listOutbox(actor);
    if (json) return sendJson(res, 200, { notifications });
    sendPage(res, ctx, 200, V.outboxPage(ctx, { notifications }));
  }, { admin: true });

  route('GET', /^\/admin\/outbox\/([\w-]+)$/, ({ res, ctx, params, json, actor }) => {
    const n = svc.getNotification(actor, params[0]);
    if (json) return sendJson(res, 200, { notification: n });
    sendPage(res, ctx, 200, V.notificationPage(ctx, { n }));
  }, { admin: true });

  // ---------- routes: development controls (only when dev is on) ----------
  route('POST', '/dev/sign-in-as', ({ res, body, json, req }) => {
    const personId = String(one(body.person_id) || '');
    const old = parseCookies(req).sid;
    svc.endSession(old);
    if (!personId) {
      if (json) return sendJson(res, 200, { ok: true, signed_in: null }, { 'Set-Cookie': cookie('sid', '', { maxAge: 0 }) });
      return redirect(res, '/sign-in', [cookie('sid', '', { maxAge: 0 })]);
    }
    const person = svc.getPerson(personId) || svc.findPersonByEmail(personId);
    if (!person) throw new AppError(404, 'That person does not exist.');
    const sid = svc.createSession(person.id);
    const set = cookie('sid', sid, { maxAge: 30 * 86400 });
    if (json) return sendJson(res, 200, { ok: true, signed_in: person }, { 'Set-Cookie': set });
    redirect(res, safeBack(body.back), [set]);
  }, { public: true, devOnly: true });

  route('POST', '/dev/clock', ({ res, body, json }) => {
    const advance = String(one(body.advance) || '');
    if (advance === 'reset') clock.resetOffset();
    else if (advance === '1h') clock.advance(HOUR_MS);
    else if (advance === '1d') clock.advance(DAY_MS);
    else if (advance === '7d') clock.advance(7 * DAY_MS);
    else {
      const days = Number(one(body.days));
      const hours = Number(one(body.hours) || 0);
      const ms = (Number.isFinite(days) ? days : 0) * DAY_MS + (Number.isFinite(hours) ? hours : 0) * HOUR_MS;
      if (!(ms > 0) || ms > 3650 * DAY_MS) throw new AppError(422, 'Enter how many days (1 to 3,650) to move the clock forward.');
      clock.advance(ms);
    }
    if (json) return sendJson(res, 200, { ok: true, now: clock.nowIso(), offset_ms: clock.offsetMs() });
    redirect(res, safeBack(body.back), [flashCookie(`Clock moved. App time is now ${clock.nowIso()}.`)]);
  }, { public: true, devOnly: true });

  // Development only: run the hourly retry job now, without the secret.
  route('POST', '/dev/run-job', ({ res, body, json }) => {
    const r = svc.runRetryJob();
    if (json) return sendJson(res, 200, { ok: true, ...r });
    const msg = r.found === 0 ? 'Ran the retry job: no failed notifications to retry.'
      : `Ran the retry job: retried ${r.retried} (${r.sent + r.logged} delivered, ${r.failed} still failing)${r.gave_up ? `, ${r.gave_up} skipped after ${svc.MAX_RETRIES} retries` : ''}.`;
    redirect(res, safeBack(body.back), [flashCookie(msg)]);
  }, { public: true, devOnly: true });

  route('POST', '/dev/reset', ({ req, res, body, json }) => {
    // Keep whoever is signed in signed in (by email) across the reset when possible.
    const current = svc.sessionPerson(parseCookies(req).sid).person;
    loadSeed(db, clock);
    const again = current ? svc.findPersonByEmail(current.email) : null;
    const cookies = [];
    if (again) cookies.push(cookie('sid', svc.createSession(again.id), { maxAge: 30 * 86400 }));
    if (json) return sendJson(res, 200, { ok: true, now: clock.nowIso() }, cookies.length ? { 'Set-Cookie': cookies } : {});
    redirect(res, again ? safeBack(body.back) : '/sign-in', [...cookies, flashCookie('Reset to seed data.')]);
  }, { public: true, devOnly: true });

  // ---------- dispatcher ----------
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const json = wantsJson(req);
    let ctx;
    try {
      const sid = parseCookies(req).sid;
      const session = svc.sessionPerson(sid);
      ctx = baseCtx(req, url, session.person || null);

      let match = null;
      let params = [];
      let methodMismatch = false;
      for (const r of routes) {
        const m = typeof r.pattern === 'string' ? (r.pattern === url.pathname ? [] : null) : url.pathname.match(r.pattern);
        if (!m) continue;
        if (r.method !== req.method && !(r.method === 'GET' && req.method === 'HEAD')) { methodMismatch = true; continue; }
        match = r;
        params = Array.isArray(m) ? m.slice(1) : [];
        break;
      }
      if (!match || (match.devOnly && !dev)) {
        if (methodMismatch && !(match && match.devOnly)) throw new AppError(405, 'That action is not allowed here.');
        throw new AppError(404, 'Page not found.');
      }

      if (!match.public) {
        if (session.notOnTeam) {
          if (json) return sendJson(res, 403, { error: NOT_ON_TEAM });
          return sendPage(res, ctx, 403, V.notOnTeamPage(ctx));
        }
        if (!session.person) {
          if (json || req.method !== 'GET') return sendJson(res, 401, { error: 'Sign in first.' });
          return redirect(res, '/sign-in');
        }
        if (match.admin && !session.person.is_admin) {
          // R13: admin screens and actions are refused on the server, not just hidden.
          if (json || req.method !== 'GET') {
            if (json) return sendJson(res, 403, { error: req.method === 'GET' ? ADMIN_ONLY_PAGE : 'Only admins can do this.' });
            return sendPage(res, ctx, 403, V.forbiddenPage(ctx, 'Only admins can do this.'));
          }
          return sendPage(res, ctx, 403, V.forbiddenPage(ctx, ADMIN_ONLY_PAGE));
        }
      }

      const body = match.rawBody ? {} : await readBody(req);
      await match.handler({ req, res, url, ctx, params, body, json, actor: session.person || null });
    } catch (err) {
      const status = err instanceof AppError ? err.status : 500;
      const message = err instanceof AppError ? err.message : 'Something went wrong.';
      if (!(err instanceof AppError)) console.error(err);
      if (res.headersSent) return res.end();
      if (json || !ctx) return sendJson(res, status, { error: message });
      if (status === 403 && message === NOT_ON_TEAM) return sendPage(res, ctx, 403, V.notOnTeamPage(ctx));
      if (status === 403) return sendPage(res, ctx, 403, V.forbiddenPage(ctx, message));
      return sendPage(res, ctx, status, V.messagePage(ctx, status === 404 ? 'Not found' : 'Something went wrong', message));
    }
  };
}
