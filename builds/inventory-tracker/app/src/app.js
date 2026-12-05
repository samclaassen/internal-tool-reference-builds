// The web app: routing, sessions and pages. createApp() is used by server.js and by the tests.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './db.js';
import { createClock } from './clock.js';
import { createDomain } from './domain.js';
import { createStock } from './stock.js';
import { createPurchasing, cronSecretMatches } from './purchasing.js';
import { createCounts } from './counts.js';
import { createReports, USAGE_WINDOWS } from './reports.js';
import { createOutbox, transportFromEnv } from './outbox.js';
import { createAuth, SESSION_COOKIE, STATE_COOKIE } from './auth.js';
import { createPhotoStore, checkPhoto, MAX_PHOTO_BYTES } from './photos.js';
import { resetToSeed, isSeeded, SEED_COMPANY } from './seed.js';
import { AppError, ValidationError, ForbiddenError, NotFoundError, requireAdmin } from './errors.js';
import {
  readBody, parseUrlEncoded, parseMultipart, parseCookies, cookie, sendHtml, sendJson, redirect, safeBackPath,
} from './http.js';
import * as V from './views.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(HERE, '..');
const CSS = fs.readFileSync(path.join(HERE, 'public', 'app.css'));
const JS = fs.readFileSync(path.join(HERE, 'public', 'app.js'));

export function configFromEnv(env = process.env) {
  const port = Number(env.PORT) || 3100;
  const dbPath = env.DB_PATH || path.join(APP_ROOT, 'data', 'inventory.db');
  return {
    port,
    production: env.NODE_ENV === 'production',
    dbPath,
    uploadsDir: env.UPLOADS_DIR || path.join(dbPath === ':memory:' ? path.join(APP_ROOT, 'data') : path.dirname(dbPath), 'uploads'),
    allowedDomain: (env.ALLOWED_EMAIL_DOMAIN ?? 'brightside.example').trim().toLowerCase().replace(/^@/, ''),
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
    appUrl: env.APP_URL || `http://localhost:${port}`,
    // Set only when APP_URL is given: label QR codes then use it; otherwise they use the request's host.
    publicUrl: env.APP_URL || '',
    cronSecret: env.CRON_SECRET || '',
    // Email provider (optional). Without one, emails are written to the outbox and logged, not sent.
    mailTransport: transportFromEnv(env),
  };
}

const NOTICES = {
  created: 'Item created.', saved: 'Changes saved.', archived: 'Item archived.', restored: 'Item restored from the archive.',
  person_added: 'Person added.', person_saved: 'Person saved.',
  location_added: 'Location added.', location_saved: 'Location saved.', deactivated: 'Location deactivated.', activated: 'Location reactivated.',
  supplier_added: 'Supplier added.', supplier_saved: 'Supplier saved.',
};
function devMessage(url) {
  const sp = url.searchParams;
  if (sp.get('dev') === 'job') {
    const n = Number(sp.get('reminders') || 0);
    const r = Number(sp.get('retried') || 0);
    return `Daily job ran: ${n} overdue ${n === 1 ? 'reminder' : 'reminders'} written to the outbox, ${r} failed ${r === 1 ? 'email' : 'emails'} retried.`;
  }
  return DEV_MESSAGES[sp.get('dev')] || '';
}
const DEV_MESSAGES = {
  reset: 'Seed data loaded and the clock set back to real time.',
  clock: 'Clock moved forward.',
  signedin: 'Signed in.',
};

export function createApp(config) {
  const db = openDatabase(config.dbPath);
  const clock = createClock(db);
  const photoStore = createPhotoStore(config.uploadsDir);
  const outbox = createOutbox({ db, clock, transport: config.mailTransport || null, ...(config.mailLog ? { log: config.mailLog } : {}) });
  const domain = createDomain({ db, clock, allowedDomain: config.allowedDomain, photoStore, outbox, appUrl: config.publicUrl || config.appUrl });
  const stock = createStock({ db, clock, domain, outbox });
  const auth = createAuth({ db, clock, config });
  const dev = !config.production;

  if (!isSeeded(db)) resetToSeed(db, clock, photoStore);

  const companyName = () => db.prepare(`SELECT value FROM app_setting WHERE key = 'company_name'`).get()?.value || SEED_COMPANY;
  const purchasing = createPurchasing({ db, clock, domain, outbox, appUrl: config.publicUrl || config.appUrl, companyName });
  const counts = createCounts({ db, clock, domain, outbox, appUrl: config.publicUrl || config.appUrl });
  const reports = createReports({ db, clock, domain });

  // ------------------------------------------------------------ routing
  const routes = [];
  const route = (method, pattern, handler, opts = {}) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:([a-z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    routes.push({ method, re, keys, handler, ...opts });
  };

  function makeCtx(req, url, viewer) {
    const ctx = {
      viewer,
      path: url.pathname + url.search,
      companyName: companyName(),
      allowedDomain: config.allowedDomain,
      notice: NOTICES[url.searchParams.get('notice')] || '',
      section: null,
      dev: null,
    };
    if (dev) {
      ctx.dev = {
        people: domain.listAllPeopleForDevSwitcher(),
        nowIso: clock.nowIso(),
        offsetMs: clock.offsetMs(),
        message: devMessage(url),
      };
    }
    return ctx;
  }

  const secure = config.production && config.appUrl.startsWith('https:');
  const sessionCookie = (id) => cookie(SESSION_COOKIE, id, { maxAge: 30 * 24 * 3600, secure });
  const clearSession = () => cookie(SESSION_COOKIE, '', { maxAge: 0, secure });

  function withParam(p, key, value) {
    const u = new URL(p, 'http://x');
    u.searchParams.set(key, value);
    return u.pathname + u.search;
  }

  // Where to go after a development sign-in: back to the page, or to ?next= when on the sign-in page.
  function afterSignInPath(back) {
    const p = safeBackPath(back, '/');
    const u = new URL(p, 'http://x');
    if (u.pathname === '/signin' || u.pathname.startsWith('/auth/')) return safeBackPath(u.searchParams.get('next') || '/', '/');
    return p;
  }

  async function formBody(req) {
    const ct = req.headers['content-type'] || '';
    if (ct.startsWith('application/json')) {
      const buf = await readBody(req, 256 * 1024);
      let fields;
      try { fields = buf.length ? JSON.parse(buf.toString('utf8')) : {}; } catch { throw new AppError('The request body is not valid JSON.'); }
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new AppError('The request body must be a JSON object.');
      return { fields, files: {} };
    }
    if (ct.startsWith('multipart/form-data')) {
      const buf = await readBody(req, MAX_PHOTO_BYTES + 512 * 1024);
      return parseMultipart(buf, ct);
    }
    const buf = await readBody(req, 256 * 1024);
    return { fields: parseUrlEncoded(buf), files: {} };
  }

  function denied(res, ctx, email) {
    return sendHtml(res, 403, V.deniedPage({ ...ctx, viewer: null }, { email }), { 'Set-Cookie': clearSession() });
  }

  // ------------------------------------------------------------ sign in
  route('GET', '/signin', (req, res, { ctx, url }) => {
    if (ctx.viewer) return redirect(res, safeBackPath(url.searchParams.get('next') || '/', '/'));
    const reason = url.searchParams.get('error');
    const message = reason === 'google' ? 'Google sign-in failed. Please try again.' : '';
    sendHtml(res, 200, V.signInPage(ctx, { message, googleEnabled: auth.googleEnabled(), allowedDomain: config.allowedDomain }));
  }, { public: true });

  route('GET', '/auth/google', (req, res, { url }) => {
    if (!auth.googleEnabled()) throw new NotFoundError('Google sign-in is not configured.');
    const state = crypto.randomBytes(24).toString('hex');
    const next = safeBackPath(url.searchParams.get('next') || '/', '/');
    res.writeHead(302, {
      Location: auth.googleAuthUrl(state),
      'Set-Cookie': cookie(STATE_COOKIE, `${state}|${next}`, { maxAge: 600, secure }),
    });
    res.end();
  }, { public: true });

  route('GET', '/auth/google/callback', async (req, res, { ctx, url, cookies }) => {
    if (!auth.googleEnabled()) throw new NotFoundError('Google sign-in is not configured.');
    const [state, next] = String(cookies[STATE_COOKIE] || '').split('|');
    const clearState = cookie(STATE_COOKIE, '', { maxAge: 0, secure });
    if (!state || state !== url.searchParams.get('state') || !url.searchParams.get('code')) {
      return redirect(res, '/signin?error=google', { 'Set-Cookie': clearState });
    }
    let result;
    try {
      result = await auth.googleEmailFromCode(url.searchParams.get('code'));
    } catch {
      return redirect(res, '/signin?error=google', { 'Set-Cookie': clearState });
    }
    if (result.domainMismatch) return denied(res, ctx, result.email);
    const s = auth.completeSignIn(result.email);
    if (!s.ok) return denied(res, ctx, result.email);
    res.writeHead(303, { Location: safeBackPath(next || '/', '/'), 'Set-Cookie': [sessionCookie(s.sessionId), clearState] });
    res.end();
  }, { public: true });

  route('POST', '/signout', (req, res, { cookies }) => {
    auth.signOut(cookies[SESSION_COOKIE]);
    redirect(res, '/signin', { 'Set-Cookie': clearSession() });
  }, { public: true });

  // ------------------------------------------------------------ development controls
  if (dev) {
    route('POST', '/dev/sign-in-as', async (req, res, { ctx, cookies }) => {
      const { fields } = await formBody(req);
      let email = String(fields.email || '').trim();
      if (!email && fields.person_id) {
        const p = domain.getPerson(String(fields.person_id));
        if (!p) throw new NotFoundError('That person does not exist.');
        email = p.email;
      }
      auth.signOut(cookies[SESSION_COOKIE]);
      const s = auth.completeSignIn(email);
      if (!s.ok) return denied(res, ctx, email);
      redirect(res, afterSignInPath(fields.back), { 'Set-Cookie': sessionCookie(s.sessionId) });
    }, { public: true });

    route('POST', '/dev/clock', async (req, res) => {
      const { fields } = await formBody(req);
      const days = Number(fields.days || 0);
      const hours = Number(fields.hours || 0);
      if (!Number.isFinite(days) || !Number.isFinite(hours) || days < 0 || hours < 0 || days * 24 + hours <= 0) {
        throw new AppError('Enter a number of days or hours greater than zero to move the clock forward.');
      }
      clock.advance((days * 24 + hours) * 3600 * 1000);
      redirect(res, withParam(safeBackPath(fields.back, '/'), 'dev', 'clock'));
    }, { public: true });

    // "Run daily job now": the same job as the cron endpoint, without the secret (development only).
    route('POST', '/dev/run-daily-job', async (req, res) => {
      const { fields } = await formBody(req);
      const r = await purchasing.runDailyJob({ trigger: 'devbar' });
      let back = withParam(safeBackPath(fields.back, '/'), 'dev', 'job');
      back = withParam(back, 'reminders', String(r.overdue_reminders.length));
      back = withParam(back, 'retried', String(r.retried.length));
      redirect(res, back);
    }, { public: true });

    route('POST', '/dev/reset', async (req, res) => {
      const { fields } = await formBody(req);
      resetToSeed(db, clock, photoStore);
      redirect(res, withParam(safeBackPath(fields.back, '/'), 'dev', 'reset'));
    }, { public: true });
  }

  // ------------------------------------------------------------ items
  function itemFilters(url) {
    return {
      q: url.searchParams.get('q') || '',
      location_id: url.searchParams.get('location') || '',
      supplier_id: url.searchParams.get('supplier') || '',
      low: url.searchParams.get('low') === '1',
      archived: url.searchParams.get('archived') === '1',
    };
  }

  route('GET', '/', (req, res, { ctx, url }) => {
    ctx.section = 'items';
    const filters = itemFilters(url);
    const items = domain.listItems(ctx.viewer, filters);
    sendHtml(res, 200, V.itemsListPage(ctx, { items, filters, locations: domain.listLocations(), suppliers: domain.supplierNames() }));
  });

  route('GET', '/items/new', (req, res, { ctx, url }) => {
    requireAdmin(ctx.viewer, 'add items');
    ctx.section = 'items';
    // "Create item with this barcode" from the Scan screen prefills the barcode.
    const barcode = url.searchParams.get('barcode');
    sendHtml(res, 200, V.itemFormPage(ctx, { suppliers: domain.supplierNames(), values: barcode ? { barcode } : {} }));
  });

  route('POST', '/items/new', async (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'add items');
    ctx.section = 'items';
    const { fields, files } = await formBody(req);
    try {
      const photo = checkPhoto(files.photo);
      const item = domain.createItem(ctx.viewer, fields, { photo });
      redirect(res, `/i/${encodeURIComponent(item.sku)}?notice=created`);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      sendHtml(res, 422, V.itemFormPage(ctx, { values: fields, errors: err.fields, suppliers: domain.supplierNames() }));
    }
  });

  route('GET', '/i/:sku', (req, res, { ctx, params, url }) => {
    ctx.section = 'items';
    const recordedId = url.searchParams.get('recorded');
    const recorded = recordedId ? stock.describeMovement(ctx.viewer, recordedId) || '' : '';
    sendHtml(res, 200, V.itemPage(ctx, itemPageData(ctx.viewer, params.sku, url.searchParams.get('location')), { recorded }));
  });

  // ------------------------------------------------------------ recording stock (section 6)
  // Use and Move: anyone signed in. Adjust: admins (refused on the server for staff).
  /** The item page data plus the location the Use, Move and Adjust forms start on. */
  function itemPageData(viewer, sku, locationCode = null) {
    const data = domain.itemPage(viewer, sku);
    const active = data.locations.filter((l) => l.active);
    const byCode = locationCode && active.find((l) => l.code.toUpperCase() === String(locationCode).toUpperCase());
    const own = viewer.default_location_id && active.find((l) => l.id === viewer.default_location_id);
    data.defaultLocationId = (byCode || own || active[0] || {}).id || '';
    return data;
  }

  const locCode = (id) => domain.getLocation(id)?.code || '';
  const STOCK_ACTIONS = {
    use: { run: (v, f) => stock.use(v, f), loc: (r) => r.location_id },
    move: { run: (v, f) => stock.move(v, f), loc: (r) => r.from_location_id },
    adjust: { run: (v, f) => stock.adjust(v, f), loc: (r) => r.location_id, admin: true },
  };
  const isFormProblem = (err) => err instanceof AppError && (err.status === 409 || err.status === 422);

  for (const [action, spec] of Object.entries(STOCK_ACTIONS)) {
    // From the Item page.
    route('POST', `/i/:sku/${action}`, async (req, res, { ctx, params }) => {
      if (spec.admin) requireAdmin(ctx.viewer, 'adjust stock');
      ctx.section = 'items';
      const item = domain.getItem(ctx.viewer, params.sku);
      const { fields } = await formBody(req);
      try {
        const r = spec.run(ctx.viewer, { ...fields, item: item.id });
        redirect(res, `/i/${encodeURIComponent(item.sku)}?recorded=${r.movement_ids[0]}&location=${encodeURIComponent(locCode(spec.loc(r)))}`);
      } catch (err) {
        if (!isFormProblem(err)) throw err;
        const data = itemPageData(ctx.viewer, item.sku);
        const opts = item.archived ? { error: err.message } : { forms: { [action]: { values: fields, errors: err.fields || {}, error: err.message } } };
        sendHtml(res, err.status, V.itemPage(ctx, data, opts));
      }
    });
    // From the Location page.
    route('POST', `/l/:code/${action}`, async (req, res, { ctx, params }) => {
      if (spec.admin) requireAdmin(ctx.viewer, 'adjust stock');
      const page = stock.locationPage(ctx.viewer, params.code);
      const loc = page.location;
      const { fields } = await formBody(req);
      const input = { ...fields, item: fields.item_id };
      if (action !== 'move') input.location_id = loc.id;
      try {
        if (!String(fields.item_id || '').trim()) throw new ValidationError({ item_id: 'Choose an item.' });
        const r = spec.run(ctx.viewer, input);
        redirect(res, `/l/${encodeURIComponent(loc.code)}?recorded=${r.movement_ids[0]}`);
      } catch (err) {
        if (!isFormProblem(err) && !(err instanceof NotFoundError)) throw err;
        sendHtml(res, err.status === 404 ? 422 : err.status, V.locationPage(ctx, stock.locationPage(ctx.viewer, loc.code), {
          forms: { [action]: { values: fields, errors: err.fields || {}, error: err.message } },
        }));
      }
    });
    // JSON API (same rules).
    route('POST', `/api/items/:sku/${action}`, async (req, res, { ctx, params }) => {
      if (spec.admin) requireAdmin(ctx.viewer, 'adjust stock');
      const item = domain.getItem(ctx.viewer, params.sku);
      const { fields } = await formBody(req);
      const r = spec.run(ctx.viewer, { ...fields, item: item.id });
      sendJson(res, 201, { ...r, item: domain.getItem(ctx.viewer, item.sku) });
    }, { api: true });
  }

  // ------------------------------------------------------------ location page (screen 3)
  route('GET', '/l/:code', (req, res, { ctx, params, url }) => {
    const data = stock.locationPage(ctx.viewer, params.code);
    const recordedId = url.searchParams.get('recorded');
    const recorded = recordedId ? stock.describeMovement(ctx.viewer, recordedId) || '' : '';
    sendHtml(res, 200, V.locationPage(ctx, data, { recorded }));
  });

  // ------------------------------------------------------------ scan (screen 4)
  route('GET', '/scan', (req, res, { ctx, url }) => {
    ctx.section = 'scan';
    if (!url.searchParams.has('code')) return sendHtml(res, 200, V.scanPage(ctx));
    const code = url.searchParams.get('code');
    try {
      const r = stock.resolveCode(ctx.viewer, code);
      if (r.kind === 'item') return redirect(res, `/i/${encodeURIComponent(r.sku)}`);
      if (r.kind === 'location') return redirect(res, `/l/${encodeURIComponent(r.code)}`);
      sendHtml(res, 200, V.scanPage(ctx, { code, result: r }));
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      sendHtml(res, 422, V.scanPage(ctx, { code, error: err.fields.code }));
    }
  });

  // ------------------------------------------------------------ labels (section 12)
  function publicBase(req) {
    if (config.publicUrl) return config.publicUrl.replace(/\/+$/, '');
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${config.port}`).split(',')[0].trim();
    return `${proto === 'https' ? 'https' : 'http'}://${host}`;
  }

  route('GET', '/labels', (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'print labels');
    ctx.section = 'labels';
    sendHtml(res, 200, V.labelsPage(ctx, { items: domain.listItems(ctx.viewer, {}), locations: domain.listLocations({ activeOnly: true }) }));
  });

  route('GET', '/labels/sheet', (req, res, { ctx, url }) => {
    requireAdmin(ctx.viewer, 'print labels');
    ctx.section = 'labels';
    const base = publicBase(req);
    const copies = (key) => {
      const n = Number(url.searchParams.get(key) || 1);
      return Number.isInteger(n) ? Math.min(Math.max(n, 1), 300) : 1;
    };
    const labels = [];
    const items = new Map(domain.listItems(ctx.viewer, { archived: true }).map((i) => [i.sku.toUpperCase(), i]));
    for (const sku of url.searchParams.getAll('item')) {
      const i = items.get(String(sku).toUpperCase());
      if (!i) continue;
      for (let n = 0; n < copies(`copies.${sku}`); n++) labels.push({ kind: 'item', name: i.name, sku: i.sku, url: `${base}/i/${encodeURIComponent(i.sku)}` });
    }
    const locs = new Map(domain.listLocations().map((l) => [l.code.toUpperCase(), l]));
    for (const code of url.searchParams.getAll('location')) {
      const l = locs.get(String(code).toUpperCase());
      if (!l) continue;
      for (let n = 0; n < copies(`copies.loc.${code}`); n++) labels.push({ kind: 'location', name: l.name, code: l.code, url: `${base}/l/${encodeURIComponent(l.code)}` });
    }
    if (labels.length > 3000) throw new AppError('That is too many labels for one print (3,000 at most).');
    const skip = Math.min(Math.max(Number.parseInt(url.searchParams.get('skip') || '0', 10) || 0, 0), 29);
    sendHtml(res, 200, V.labelSheetPage(ctx, { labels, skip }));
  });

  // ------------------------------------------------------------ outbox (section 10)
  route('GET', '/outbox', (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'see the outbox');
    ctx.section = 'outbox';
    sendHtml(res, 200, V.outboxPage(ctx, { notifications: outbox.list(), provider: outbox.providerName, counts: outbox.counts() }));
  });
  route('GET', '/outbox/:id', (req, res, { ctx, params }) => {
    requireAdmin(ctx.viewer, 'see the outbox');
    ctx.section = 'outbox';
    const n = outbox.get(params.id);
    if (!n) throw new NotFoundError('There is no email with that id in the outbox.');
    sendHtml(res, 200, V.outboxEmailPage(ctx, { n }));
  });

  // ------------------------------------------------------------ purchase orders (section 7, screen 5)
  // Admins do everything; anyone signed in can receive against sent and partially received orders.
  const poPath = (po, query = '') => `/purchase-orders/${encodeURIComponent(po.number)}${query}`;

  route('GET', '/purchase-orders', (req, res, { ctx, url }) => {
    ctx.section = 'pos';
    const status = url.searchParams.get('status') || '';
    const pos = purchasing.listPOs(ctx.viewer, { status: ctx.viewer.role === 'admin' ? status : '' });
    const created = (url.searchParams.get('created') || '').split(',').filter((n) => /^PO-\d+$/.test(n));
    const message = created.length ? `Draft purchase orders created: ${created.join(', ')}.` : '';
    sendHtml(res, 200, V.purchaseOrdersPage(ctx, { pos, status, message }));
  });

  route('GET', '/purchase-orders/new', (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'create purchase orders');
    ctx.section = 'pos';
    sendHtml(res, 200, V.newPurchaseOrderPage(ctx, { suppliers: domain.supplierNames() }));
  });

  route('POST', '/purchase-orders/new', async (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'create purchase orders');
    ctx.section = 'pos';
    const { fields } = await formBody(req);
    try {
      const po = purchasing.createBlank(ctx.viewer, fields);
      redirect(res, poPath(po, '?notice=created'));
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      sendHtml(res, 422, V.newPurchaseOrderPage(ctx, { suppliers: domain.supplierNames(), values: fields, errors: err.fields }));
    }
  });

  route('GET', '/purchase-orders/:number', (req, res, { ctx, params, url }) => {
    ctx.section = 'pos';
    const data = purchasing.poPage(ctx.viewer, params.number);
    const receivedId = url.searchParams.get('received');
    const received = receivedId ? purchasing.describeReceipt(ctx.viewer, receivedId) : '';
    sendHtml(res, 200, V.purchaseOrderPage(ctx, data, { noticeCode: url.searchParams.get('notice') || '', received }));
  });

  /** Run a purchase order action; on a refusal, show the order again with the message by the form. */
  function poAction(name, { admin = true, run, done }) {
    route('POST', `/purchase-orders/:number/${name}`, async (req, res, { ctx, params }) => {
      if (admin) requireAdmin(ctx.viewer, 'change purchase orders');
      ctx.section = 'pos';
      const before = purchasing.getPO(ctx.viewer, params.number);
      const { fields } = await formBody(req);
      try {
        const r = run(ctx.viewer, before, fields);
        redirect(res, done(before, r, fields));
      } catch (err) {
        if (!isFormProblem(err)) throw err;
        const formName = { lines: 'lines', 'add-line': 'add', send: 'send', receive: 'receive', cancel: 'cancel', 'close-short': 'cancel' }[name];
        sendHtml(res, err.status, V.purchaseOrderPage(ctx, purchasing.poPage(ctx.viewer, before.number), {
          forms: { [formName]: { values: fields, errors: err.fields || {}, error: err.message } },
        }));
      }
    });
  }

  const linesInput = (po, fields) => {
    const lines = {};
    for (const l of po.lines) {
      if (fields[`qty_${l.id}`] !== undefined || fields[`cost_${l.id}`] !== undefined) {
        lines[l.id] = { qty_ordered: fields[`qty_${l.id}`] ?? String(l.qty_ordered), unit_cost: fields[`cost_${l.id}`] };
      }
    }
    return lines;
  };
  poAction('lines', {
    run: (v, po, f) => (f.remove
      ? purchasing.removeLine(v, po.number, f.remove)
      : purchasing.updateLines(v, po.number, { lines: linesInput(po, f), notes: f.notes })),
    done: (po, r, f) => poPath(po, `?notice=${f.remove ? 'line_removed' : 'lines_saved'}#lines`),
  });
  poAction('add-line', { run: (v, po, f) => purchasing.addLine(v, po.number, f), done: (po) => poPath(po, '?notice=line_added#lines') });
  poAction('send', { run: (v, po, f) => purchasing.send(v, po.number, f), done: (po) => poPath(po, '?notice=sent') });
  poAction('close-short', { run: (v, po, f) => purchasing.closeShort(v, po.number, f), done: (po) => poPath(po, '?notice=closed') });
  poAction('cancel', { run: (v, po, f) => purchasing.cancel(v, po.number, f), done: (po) => poPath(po, '?notice=cancelled') });
  const receiveInput = (po, fields) => {
    const lines = {};
    for (const l of po.lines) if (fields[`receive_${l.id}`] !== undefined) lines[l.id] = fields[`receive_${l.id}`];
    return { location_id: fields.location_id, lines };
  };
  poAction('receive', {
    admin: false,
    run: (v, po, f) => purchasing.receive(v, po.number, receiveInput(po, f)),
    done: (po, r) => poPath(po, `?received=${r.event_id}`),
  });

  // ------------------------------------------------------------ reorder suggestions (R5)
  route('GET', '/reorder', (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'see reorder suggestions');
    ctx.section = 'reorder';
    sendHtml(res, 200, V.reorderPage(ctx, { groups: purchasing.suggestions(ctx.viewer) }));
  });
  route('POST', '/reorder', async (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'create purchase orders');
    ctx.section = 'reorder';
    const { fields } = await formBody(req);
    try {
      const created = purchasing.createFromSuggestions(ctx.viewer, fields.item === undefined ? [] : [].concat(fields.item));
      if (created.length === 1) return redirect(res, `/purchase-orders/${encodeURIComponent(created[0])}?notice=created`);
      redirect(res, `/purchase-orders?created=${created.join(',')}`);
    } catch (err) {
      if (!isFormProblem(err)) throw err;
      sendHtml(res, err.status, V.reorderPage(ctx, { groups: purchasing.suggestions(ctx.viewer), error: err.message }));
    }
  });

  // ------------------------------------------------------------ counts (section 9 screen 6, R7)
  // Anyone signed in starts counts and enters quantities (blind); admins review, recount or confirm, and approve.
  const countPath = (number, query = '') => `/counts/${encodeURIComponent(number)}${query}`;
  const COUNT_NOTICES = {
    started: (c) => `${c.number} started at ${c.location_name}. Count what is there and enter the numbers.`,
    saved: () => 'Counts saved.',
    added: () => 'Item added to the count.',
    submitted: (c) => `${c.number} submitted. The admins have been emailed to review it.`,
    recounted: () => 'Recount saved.',
    confirmed: () => 'Line confirmed.',
    approved: (c) => `${c.number} approved.`,
    cancelled: (c) => `${c.number} cancelled. Nothing was posted.`,
  };

  function countsListData(ctx, url) {
    const locations = domain.listLocations({ activeOnly: true });
    const code = url ? url.searchParams.get('location') : '';
    const byCode = code && locations.find((l) => l.code.toUpperCase() === String(code).toUpperCase());
    return { counts: counts.listCounts(ctx.viewer), locations, defaultLocationId: (byCode || {}).id || ctx.viewer.default_location_id || '' };
  }

  route('GET', '/counts', (req, res, { ctx, url }) => {
    ctx.section = 'counts';
    sendHtml(res, 200, V.countsPage(ctx, countsListData(ctx, url)));
  });

  route('POST', '/counts/start', async (req, res, { ctx }) => {
    ctx.section = 'counts';
    const { fields } = await formBody(req);
    try {
      const c = counts.start(ctx.viewer, fields);
      redirect(res, countPath(c.number, '?notice=started'));
    } catch (err) {
      if (!isFormProblem(err)) throw err;
      sendHtml(res, err.status, V.countsPage(ctx, { ...countsListData(ctx), values: fields, errors: err.fields || {}, error: err.message, openCount: err.openCount || '' }));
    }
  });

  route('GET', '/counts/:number', (req, res, { ctx, params, url }) => {
    ctx.section = 'counts';
    const data = counts.countPage(ctx.viewer, params.number);
    const n = COUNT_NOTICES[url.searchParams.get('notice')];
    sendHtml(res, 200, V.countPage(ctx, data, { noticeText: n ? n(data.count) : '' }));
  });

  /** Run a count action; on a refusal, show the count again with the message by the form. */
  function countAction(pattern, formName, run, done) {
    route('POST', `/counts/:number/${pattern}`, async (req, res, { ctx, params }) => {
      ctx.section = 'counts';
      const before = counts.getCount(ctx.viewer, params.number);
      const { fields } = await formBody(req);
      try {
        const r = run(ctx.viewer, before, fields, params);
        redirect(res, done(before, r, fields, params));
      } catch (err) {
        if (!isFormProblem(err)) throw err;
        const key = typeof formName === 'function' ? formName(params) : formName;
        sendHtml(res, err.status, V.countPage(ctx, counts.countPage(ctx.viewer, before.number), {
          forms: { [key]: { values: fields, errors: err.fields || {}, error: err.message } },
        }));
      }
    });
  }

  const countLinesInput = (c, fields) => {
    const lines = {};
    const orig = {};
    for (const l of c.lines) {
      if (fields[`counted_${l.item_id}`] !== undefined) lines[l.item_id] = fields[`counted_${l.item_id}`];
      if (fields[`orig_${l.item_id}`] !== undefined) orig[l.item_id] = fields[`orig_${l.item_id}`];
    }
    return { lines, orig };
  };
  countAction('lines', 'lines',
    (v, c, f) => (f.action === 'submit' ? counts.submit(v, c.number, countLinesInput(c, f)) : counts.saveCounts(v, c.number, countLinesInput(c, f))),
    (c, r, f) => countPath(c.number, f.action === 'submit' ? '?notice=submitted' : '?notice=saved#lines'));
  countAction('add-item', 'add', (v, c, f) => counts.addItem(v, c.number, f), (c) => countPath(c.number, '?notice=added#lines'));
  countAction('lines/:item/recount', (p) => `line_${p.item}`, (v, c, f, p) => counts.recount(v, c.number, p.item, f), (c) => countPath(c.number, '?notice=recounted#lines'));
  countAction('lines/:item/confirm', (p) => `line_${p.item}`, (v, c, f, p) => counts.confirm(v, c.number, p.item), (c) => countPath(c.number, '?notice=confirmed#lines'));
  countAction('approve', 'approve', (v, c) => counts.approve(v, c.number), (c) => countPath(c.number, '?notice=approved'));
  countAction('cancel', 'cancel', (v, c, f) => counts.cancel(v, c.number, f), (c) => countPath(c.number, '?notice=cancelled'));

  // JSON (same rules: expected quantities never reach staff, nor anyone while the count is open).
  route('GET', '/api/counts', (req, res, { ctx }) => {
    sendJson(res, 200, { counts: counts.listCounts(ctx.viewer) });
  }, { api: true });
  route('GET', '/api/counts/:number', (req, res, { ctx, params }) => {
    sendJson(res, 200, { count: counts.getCount(ctx.viewer, params.number) });
  }, { api: true });

  // ------------------------------------------------------------ reports (section 9 screen 7, admins)
  function reportsData(viewer, url) {
    const days = Number(url.searchParams.get('days')) || 30;
    return {
      byLocation: reports.stockValueByLocation(viewer),
      bySupplier: reports.stockValueBySupplier(viewer),
      low: reports.lowStock(viewer),
      usage: reports.usage(viewer, days),
      windows: USAGE_WINDOWS,
      movementCount: db.prepare('SELECT COUNT(*) AS n FROM movement').get().n,
    };
  }
  route('GET', '/reports', (req, res, { ctx, url }) => {
    requireAdmin(ctx.viewer, 'see reports');
    ctx.section = 'reports';
    sendHtml(res, 200, V.reportsPage(ctx, reportsData(ctx.viewer, url)));
  });
  route('GET', '/reports/movements.csv', (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'export movements');
    const { csv } = reports.movementsCsv(ctx.viewer);
    const day = clock.nowIso().slice(0, 10);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="movements-${day}.csv"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(csv);
  });
  route('GET', '/api/reports', (req, res, { ctx, url }) => {
    requireAdmin(ctx.viewer, 'see reports');
    const d = reportsData(ctx.viewer, url);
    sendJson(res, 200, { stock_value_by_location: d.byLocation, stock_value_by_supplier: d.bySupplier, low_stock: d.low, usage: d.usage });
  }, { api: true });

  // ------------------------------------------------------------ daily job (section 10)
  // Called by a scheduler once a day with the CRON_SECRET, as "Authorization: Bearer <secret>" or
  // "X-Cron-Secret: <secret>". GET and POST both work (some schedulers can only GET).
  const dailyJob = async (req, res) => {
    if (!config.cronSecret) return sendJson(res, 503, { error: 'CRON_SECRET is not set, so the daily job endpoint is disabled.' });
    const auth = String(req.headers.authorization || '');
    const given = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : String(req.headers['x-cron-secret'] || '');
    if (!cronSecretMatches(config.cronSecret, given)) return sendJson(res, 401, { error: 'Missing or wrong CRON_SECRET.' });
    sendJson(res, 200, await purchasing.runDailyJob({ trigger: 'cron' }));
  };
  route('POST', '/cron/daily', dailyJob, { public: true, api: true });
  route('GET', '/cron/daily', dailyJob, { public: true, api: true });

  // JSON API for purchase orders (same rules: no costs or totals for staff).
  route('GET', '/api/purchase-orders', (req, res, { ctx, url }) => {
    sendJson(res, 200, { purchase_orders: purchasing.listPOs(ctx.viewer, { status: url.searchParams.get('status') || '' }) });
  }, { api: true });
  route('GET', '/api/purchase-orders/:number', (req, res, { ctx, params }) => {
    sendJson(res, 200, { purchase_order: purchasing.getPO(ctx.viewer, params.number) });
  }, { api: true });
  route('POST', '/api/purchase-orders/:number/receive', async (req, res, { ctx, params }) => {
    const { fields } = await formBody(req);
    const r = purchasing.receive(ctx.viewer, params.number, fields);
    sendJson(res, 201, { ...r, purchase_order: purchasing.getPO(ctx.viewer, params.number) });
  }, { api: true });
  route('GET', '/api/reorder-suggestions', (req, res, { ctx }) => {
    sendJson(res, 200, { suppliers: purchasing.suggestions(ctx.viewer) });
  }, { api: true });

  route('GET', '/i/:sku/edit', (req, res, { ctx, params }) => {
    requireAdmin(ctx.viewer, 'edit items');
    ctx.section = 'items';
    const data = domain.itemPage(ctx.viewer, params.sku);
    sendHtml(res, 200, V.itemFormPage(ctx, { item: data.item, suppliers: domain.supplierNames(), movementCount: data.movementCount }));
  });

  route('POST', '/i/:sku/edit', async (req, res, { ctx, params }) => {
    requireAdmin(ctx.viewer, 'edit items');
    ctx.section = 'items';
    const data = domain.itemPage(ctx.viewer, params.sku);
    const { fields, files } = await formBody(req);
    try {
      const photo = checkPhoto(files.photo);
      const item = domain.updateItem(ctx.viewer, data.item.id, fields, { photo, removePhoto: fields.remove_photo === '1' });
      redirect(res, `/i/${encodeURIComponent(item.sku)}?notice=saved`);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      sendHtml(res, 422, V.itemFormPage(ctx, { item: data.item, values: fields, errors: err.fields, suppliers: domain.supplierNames(), movementCount: data.movementCount }));
    }
  });

  route('POST', '/i/:sku/archive', (req, res, { ctx, params }) => {
    requireAdmin(ctx.viewer, 'archive items');
    ctx.section = 'items';
    const item = domain.getItem(ctx.viewer, params.sku);
    try {
      domain.archiveItem(ctx.viewer, item.id);
      redirect(res, `/i/${encodeURIComponent(item.sku)}?notice=archived`);
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 409) throw err;
      sendHtml(res, 409, V.itemPage(ctx, domain.itemPage(ctx.viewer, item.sku), { error: err.message }));
    }
  });

  route('POST', '/i/:sku/unarchive', (req, res, { ctx, params }) => {
    requireAdmin(ctx.viewer, 'restore items');
    const item = domain.getItem(ctx.viewer, params.sku);
    domain.unarchiveItem(ctx.viewer, item.id);
    redirect(res, `/i/${encodeURIComponent(item.sku)}?notice=restored`);
  });

  route('GET', '/photos/:name', (req, res, { params }) => {
    const p = photoStore.resolve(params.name);
    if (!p) throw new NotFoundError('No such photo.');
    res.writeHead(200, { 'Content-Type': p.type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(p.path).pipe(res);
  });

  // ------------------------------------------------------------ people
  route('GET', '/people', (req, res, { ctx }) => {
    ctx.section = 'people';
    sendHtml(res, 200, V.peoplePage(ctx, { people: domain.listPeople(ctx.viewer) }));
  });
  route('GET', '/people/new', (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'add people');
    ctx.section = 'people';
    sendHtml(res, 200, V.personFormPage(ctx, { locations: domain.listLocations() }));
  });
  route('POST', '/people/new', async (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'add people');
    ctx.section = 'people';
    const { fields } = await formBody(req);
    const input = { ...fields, active: fields.active === '1' ? '1' : '0' };
    try {
      domain.createPerson(ctx.viewer, input);
      redirect(res, '/people?notice=person_added');
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      sendHtml(res, 422, V.personFormPage(ctx, { values: input, errors: err.fields, locations: domain.listLocations() }));
    }
  });
  route('GET', '/people/:id/edit', (req, res, { ctx, params }) => {
    requireAdmin(ctx.viewer, 'edit people');
    ctx.section = 'people';
    const person = domain.getPerson(params.id);
    if (!person) throw new NotFoundError('That person does not exist.');
    sendHtml(res, 200, V.personFormPage(ctx, { person, locations: domain.listLocations() }));
  });
  route('POST', '/people/:id/edit', async (req, res, { ctx, params }) => {
    requireAdmin(ctx.viewer, 'edit people');
    ctx.section = 'people';
    const person = domain.getPerson(params.id);
    if (!person) throw new NotFoundError('That person does not exist.');
    const { fields } = await formBody(req);
    const input = { ...fields, active: fields.active === '1' ? '1' : '0' };
    try {
      domain.updatePerson(ctx.viewer, person.id, input);
      redirect(res, '/people?notice=person_saved');
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      sendHtml(res, 422, V.personFormPage(ctx, { person, values: input, errors: err.fields, locations: domain.listLocations() }));
    }
  });

  // ------------------------------------------------------------ locations
  route('GET', '/locations', (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'manage locations');
    ctx.section = 'locations';
    sendHtml(res, 200, V.locationsPage(ctx, { locations: domain.listLocations() }));
  });
  route('GET', '/locations/new', (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'add locations');
    ctx.section = 'locations';
    sendHtml(res, 200, V.locationFormPage(ctx, {}));
  });
  route('POST', '/locations/new', async (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'add locations');
    ctx.section = 'locations';
    const { fields } = await formBody(req);
    try {
      domain.createLocation(ctx.viewer, fields);
      redirect(res, '/locations?notice=location_added');
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      sendHtml(res, 422, V.locationFormPage(ctx, { values: fields, errors: err.fields }));
    }
  });
  route('GET', '/locations/:id/edit', (req, res, { ctx, params }) => {
    requireAdmin(ctx.viewer, 'edit locations');
    ctx.section = 'locations';
    const location = domain.getLocation(params.id);
    if (!location) throw new NotFoundError('That location does not exist.');
    sendHtml(res, 200, V.locationFormPage(ctx, { location }));
  });
  route('POST', '/locations/:id/edit', async (req, res, { ctx, params }) => {
    requireAdmin(ctx.viewer, 'edit locations');
    ctx.section = 'locations';
    const location = domain.getLocation(params.id);
    if (!location) throw new NotFoundError('That location does not exist.');
    const { fields } = await formBody(req);
    try {
      domain.updateLocation(ctx.viewer, location.id, fields);
      redirect(res, '/locations?notice=location_saved');
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      sendHtml(res, 422, V.locationFormPage(ctx, { location, values: fields, errors: err.fields }));
    }
  });
  for (const action of ['deactivate', 'activate']) {
    route('POST', `/locations/:id/${action}`, (req, res, { ctx, params }) => {
      requireAdmin(ctx.viewer, 'deactivate locations');
      ctx.section = 'locations';
      try {
        domain.setLocationActive(ctx.viewer, params.id, action === 'activate');
        redirect(res, `/locations?notice=${action}d`);
      } catch (err) {
        if (!(err instanceof AppError) || err.status !== 409) throw err;
        sendHtml(res, 409, V.locationsPage(ctx, { locations: domain.listLocations(), error: err.message }));
      }
    });
  }

  // ------------------------------------------------------------ suppliers
  route('GET', '/suppliers', (req, res, { ctx }) => {
    ctx.section = 'suppliers';
    sendHtml(res, 200, V.suppliersPage(ctx, { suppliers: domain.listSuppliers(ctx.viewer) }));
  });
  route('GET', '/suppliers/new', (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'add suppliers');
    ctx.section = 'suppliers';
    sendHtml(res, 200, V.supplierFormPage(ctx, {}));
  });
  route('POST', '/suppliers/new', async (req, res, { ctx }) => {
    requireAdmin(ctx.viewer, 'add suppliers');
    ctx.section = 'suppliers';
    const { fields } = await formBody(req);
    try {
      domain.createSupplier(ctx.viewer, fields);
      redirect(res, '/suppliers?notice=supplier_added');
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      sendHtml(res, 422, V.supplierFormPage(ctx, { values: fields, errors: err.fields }));
    }
  });
  route('GET', '/suppliers/:id/edit', (req, res, { ctx, params }) => {
    ctx.section = 'suppliers';
    const supplier = domain.getSupplier(ctx.viewer, params.id);
    if (!supplier) throw new NotFoundError('That supplier does not exist.');
    sendHtml(res, 200, V.supplierFormPage(ctx, { supplier }));
  });
  route('POST', '/suppliers/:id/edit', async (req, res, { ctx, params }) => {
    ctx.section = 'suppliers';
    const supplier = domain.getSupplier(ctx.viewer, params.id);
    if (!supplier) throw new NotFoundError('That supplier does not exist.');
    const { fields } = await formBody(req);
    try {
      domain.updateSupplier(ctx.viewer, supplier.id, fields);
      redirect(res, '/suppliers?notice=supplier_saved');
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      sendHtml(res, 422, V.supplierFormPage(ctx, { supplier, values: fields, errors: err.fields }));
    }
  });

  // ------------------------------------------------------------ JSON API (same rules as the screens)
  route('GET', '/api/me', (req, res, { ctx }) => {
    const v = ctx.viewer;
    sendJson(res, 200, { id: v.id, name: v.name, email: v.email, role: v.role, default_location_id: v.default_location_id });
  }, { api: true });
  route('GET', '/api/items', (req, res, { ctx, url }) => {
    sendJson(res, 200, { items: domain.listItems(ctx.viewer, itemFilters(url)) });
  }, { api: true });
  route('GET', '/api/items/:sku', (req, res, { ctx, params }) => {
    const data = domain.itemPage(ctx.viewer, params.sku);
    sendJson(res, 200, { item: data.item, locations: data.locations.map(({ id, name, code, quantity }) => ({ id, name, code, quantity })), on_order: data.onOrder, history: data.history });
  }, { api: true });
  route('GET', '/api/items/:sku/cost', (req, res, { ctx, params }) => {
    sendJson(res, 200, domain.getItemCost(ctx.viewer, params.sku));
  }, { api: true });

  // ------------------------------------------------------------ dispatcher
  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const cookies = parseCookies(req.headers.cookie);
    const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/cron/');
    let ctx = null;
    try {
      if (req.method === 'GET' && url.pathname === '/static/app.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
        return res.end(CSS);
      }
      if (req.method === 'GET' && url.pathname === '/static/app.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
        return res.end(JS);
      }
      if (req.method === 'GET' && url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }

      const session = auth.sessionPerson(cookies[SESSION_COOKIE]);
      const viewer = session.person || null;
      ctx = makeCtx(req, url, viewer);

      // Cross-site form posts are refused (SameSite cookies plus an Origin check).
      if (req.method === 'POST') {
        const origin = req.headers.origin || req.headers.referer;
        if (origin) {
          let host = null;
          try { host = new URL(origin).host; } catch { host = null; }
          if (host !== req.headers.host) throw new ForbiddenError('Cross-site requests are not allowed.');
        }
      }

      let match = null;
      let methodMismatch = false;
      for (const r of routes) {
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        if (r.method !== req.method) { methodMismatch = true; continue; }
        const params = {};
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        match = { r, params };
        break;
      }
      if (!match) {
        if (methodMismatch) throw new AppError('Method not allowed.', { status: 405 });
        throw new NotFoundError('There is no page at this address.');
      }

      if (!match.r.public && !viewer) {
        if (session.denied) return denied(res, ctx, null);
        if (isApi || match.r.api) return sendJson(res, 401, { error: 'Sign in first.' });
        if (req.method === 'GET') return redirect(res, `/signin?next=${encodeURIComponent(url.pathname + url.search)}`);
        return redirect(res, '/signin');
      }
      await match.r.handler(req, res, { ctx, url, params: match.params, cookies });
    } catch (err) {
      if (res.headersSent) { res.end(); return; }
      const status = err instanceof AppError ? err.status : 500;
      if (status === 500) console.error(err);
      const message = status === 500 ? 'Something went wrong on the server.' : err.message;
      if (isApi) return sendJson(res, status, { error: message, ...(err.fields ? { fields: err.fields } : {}) });
      ctx = ctx || { viewer: null, path: url.pathname, companyName: SEED_COMPANY, dev: null };
      sendHtml(res, status, V.errorPage(ctx, { status, message }));
    }
  }

  return { handler, db, clock, domain, stock, purchasing, counts, reports, outbox, auth, photoStore, config, close: () => db.close() };
}
