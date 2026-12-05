// HTTP application: routing, sign-in, permissions (spec section 4), pages and dev controls.
import { getSettings, writeEvent, tx } from './db.js';
import { createClock } from './clock.js';
import { loadSeed, resetToSeed, TIME_ZONE } from './seed.js';
import { ymdInTz, zonedParts, isValidYMD, isValidHM, isValidTimeZone } from './dates.js';
import {
  createSessions, parseCookies, sessionCookie, clearCookie, companyDomain, resolveSignIn, COOKIE, DENIED_MESSAGE,
} from './auth.js';
import { parseBody, send, sendJson, redirect, HttpError } from './http.js';
import {
  openInvoices, invoiceTotals, INVOICE_FILTERS, aging, getInvoice, listCustomers, getCustomer, listPeople, recentImportRuns,
} from './queries.js';
import { planImport, applyImport, ImportError } from './importer.js';
import * as views from './views.js';
import { fmtDateLong, fmtDate } from './dates.js';
import { formatCents } from './money.js';
import { createDispatcher, listOutbox, outboxCounts, NOTIFICATION_STATUSES } from './outbox.js';
import { planRun, executeRun, runSchedule, runJob, recentRuns, summarize, jobMessage, loadSteps, finalStep } from './run.js';
import {
  recordPayment, recordPromise, recordDispute, resolveDispute, addInvoiceNote, writeOff, pauseCustomer, resumeCustomer,
  markBrokenPromises, needsCall, ActionError,
} from './actions.js';
import {
  listSteps, listTemplates, getStep, getTemplate, saveStep, saveTemplate, sampleRender, ValidationError, MERGE_FIELDS,
} from './schedule.js';
import { agingByCustomer, agingCsv, remindersSent, remindersCsv, parseRange, RANGE_PRESETS } from './reports.js';
import { timingSafeEqual } from 'node:crypto';

// Exported CSVs start with a UTF-8 byte order mark so Excel reads accented names correctly.
const CSV_BOM = '\ufeff';

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

/** The CRON_SECRET used in development when none is set. Never used in production. */
export const DEV_CRON_SECRET = 'dev-cron-secret';

function withMsg(path, msg, isError = false) {
  const u = new URL(path, 'http://x');
  u.searchParams.set('msg', msg);
  if (isError) u.searchParams.set('err', '1');
  else u.searchParams.delete('err');
  return u.pathname + u.search;
}

export function createApp({
  db, dev = true, sessionSecret, authHeader = null, emailDomain = null, secureCookies = false, log = console,
  cronSecret = null, transport = null,
}) {
  const clock = createClock(db, { dev });
  const sessions = createSessions(sessionSecret);
  const dispatcher = createDispatcher(db, { transport, clock, log });
  const job = (actor = 'job') => runJob({ db, clock, dispatcher, actor });

  if (!getSettings(db)) {
    if (dev) resetToSeed(db, clock);
    else loadSeed(db, { today: ymdInTz(clock.now(), TIME_ZONE), nowIso: clock.nowIso() });
  }

  const routes = [];
  const add = (method, path, access, fn) => {
    const keys = [];
    const re = new RegExp(`^${path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}/?$`);
    routes.push({ method, re, keys, access, fn });
  };

  function buildCtx(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const settings = getSettings(db);
    const tz = settings.time_zone;
    const now = clock.now();
    const parts = zonedParts(now, tz);
    const accept = req.headers.accept || '';
    const ctx = {
      req, res, url, db, settings, dev, now, today: parts.ymd,
      domain: companyDomain(settings, emailDomain),
      wantsJson: url.searchParams.get('format') === 'json' || (accept.includes('application/json') && !accept.includes('text/html')),
      person: null, denied: null,
      flash: url.searchParams.get('msg') || null,
      flashError: url.searchParams.get('err') === '1',
    };
    if (!dev && authHeader) {
      const email = req.headers[authHeader.toLowerCase()];
      if (email) {
        const r = resolveSignIn(db, email, ctx.domain);
        ctx.person = r.person || null;
        ctx.denied = r.denied || null;
      }
    } else {
      const pid = sessions.verify(parseCookies(req.headers.cookie)[COOKIE]);
      if (pid) ctx.person = db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(pid) || null;
    }
    if (dev) {
      ctx.devInfo = {
        people: listPeople(db, { activeOnly: true }),
        nowLabel: `${fmtDateLong(parts.ymd)} ${parts.hm}`,
        today: parts.ymd, hm: parts.hm, tz, offsetMs: clock.offsetMs(),
        cronSecretIsDefault: cronSecret === DEV_CRON_SECRET,
      };
    }
    return ctx;
  }

  const render = (ctx, page) => send(ctx.res, page.status, page.body);

  function refuse(ctx, status, message) {
    if (ctx.wantsJson) return sendJson(ctx.res, status, { error: message });
    return render(ctx, views.messagePage(ctx, { title: status === 403 ? 'Not allowed' : 'Error', message, status }));
  }

  function back(ctx, fallback = '/', msg = null, isError = false) {
    let to = fallback;
    const ref = ctx.req.headers.referer;
    if (ref) {
      try {
        const u = new URL(ref);
        if (u.host === ctx.req.headers.host) {
          u.searchParams.delete('msg');
          u.searchParams.delete('err');
          to = u.pathname + u.search;
        }
      } catch { /* ignore */ }
    }
    return msg ? withMsg(to, msg, isError) : to;
  }

  function devStateJson(ctx) {
    const now = clock.now();
    const p = zonedParts(now, ctx.settings.time_zone);
    return {
      now: now.toISOString(), today: p.ymd, local_time: p.hm, time_zone: ctx.settings.time_zone,
      offset_ms: clock.offsetMs(),
      signed_in: ctx.person ? { id: ctx.person.id, name: ctx.person.name, email: ctx.person.email, role: ctx.person.role } : null,
      people: listPeople(db).map(({ id, name, email, role, active }) => ({ id, name, email, role, active: !!active })),
    };
  }

  // ---------- Sign-in ----------
  add('GET', '/signin', 'public', (ctx) => {
    if (ctx.person) return redirect(ctx.res, '/');
    return render(ctx, views.signInPage(ctx, {
      denied: ctx.denied, domain: ctx.domain,
      prodHelp: authHeader
        ? 'Sign in with your company Google account.'
        : 'Sign-in is not configured on this server. Set AUTH_EMAIL_HEADER behind your company sign-in proxy.',
    }));
  });

  add('POST', '/signin', 'dev', async (ctx) => {
    const { fields } = await parseBody(ctx.req);
    const r = resolveSignIn(db, fields.email, ctx.domain);
    if (r.denied) {
      if (ctx.wantsJson) return sendJson(ctx.res, 403, { error: r.denied });
      return render(ctx, views.signInPage(ctx, { denied: r.denied, domain: ctx.domain }));
    }
    const cookie = sessionCookie(sessions.issue(r.person.id), { secure: secureCookies });
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, person: r.person }, { 'Set-Cookie': cookie });
    return redirect(ctx.res, '/', { 'Set-Cookie': cookie });
  });

  const signOut = (ctx) => redirect(ctx.res, '/signin', { 'Set-Cookie': clearCookie({ secure: secureCookies }) });
  add('POST', '/signout', 'public', signOut);
  add('GET', '/signout', 'public', signOut);

  // ---------- Invoices ----------
  add('GET', '/', 'user', (ctx) => {
    const filter = INVOICE_FILTERS[ctx.url.searchParams.get('filter')] ? ctx.url.searchParams.get('filter') : 'all';
    const all = openInvoices(db, ctx.today);
    const rows = filter === 'all' ? all : openInvoices(db, ctx.today, filter);
    const totals = invoiceTotals(rows);
    const allTotals = invoiceTotals(all);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { today: ctx.today, filter, totals, all_totals: allTotals, invoices: rows });
    return render(ctx, views.invoicesPage(ctx, { rows, filter, totals, allTotals }));
  });

  const finalStepId = () => finalStep(loadSteps(db))?.id || null;

  add('GET', '/invoices/:id', 'user', (ctx, { id }) => {
    const inv = getInvoice(db, id, ctx.today);
    if (!inv) return refuse(ctx, 404, 'No such invoice.');
    const call = needsCall(db, { today: ctx.today, finalStepId: finalStepId() }).find((r) => r.id === inv.id);
    inv.needs_call = call ? { final_sent_on: call.final_sent_on, label: call.final_label } : null;
    if (ctx.wantsJson) return sendJson(ctx.res, 200, inv);
    return render(ctx, views.invoicePage(ctx, inv));
  });

  // ---------- Invoice and customer actions (Phase 3) ----------
  // Every action checks permissions on the server (route access, and writeOff()
  // re-checks the admin role). Forms post here; JSON callers get JSON back.
  // Errors go back to the page as a message, and nothing is changed.
  function action(path, access, { run, done, back: backTo }) {
    add('POST', path, access, async (ctx, params) => {
      const { fields } = await parseBody(ctx.req);
      const args = { fields, person: ctx.person, today: ctx.today, nowIso: clock.nowIso() };
      const to = backTo(params);
      try {
        const result = run(params, args);
        if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, message: done(result), ...result });
        return redirect(ctx.res, withMsg(to, done(result)));
      } catch (err) {
        if (!(err instanceof ActionError)) throw err;
        if (ctx.wantsJson) return sendJson(ctx.res, err.status, { error: err.message, field: err.field });
        if (err.status === 404 || err.status === 403) return refuse(ctx, err.status, err.message);
        return redirect(ctx.res, withMsg(to, err.message, true));
      }
    });
  }
  const invPage = ({ id }) => `/invoices/${encodeURIComponent(id)}`;
  const cusPage = ({ id }) => `/customers/${encodeURIComponent(id)}`;

  action('/invoices/:id/payments', 'user', {
    run: ({ id }, a) => recordPayment(db, { invoiceId: id, amount: a.fields.amount, date: a.fields.date, note: a.fields.note, person: a.person, today: a.today, nowIso: a.nowIso }),
    done: (r) => `Payment recorded. ${r.invoice.number} balance is now ${formatCents(r.invoice.balance_cents)}${r.paid ? ' and it is paid' : ''}.`,
    back: invPage,
  });
  action('/invoices/:id/promise', 'user', {
    run: ({ id }, a) => recordPromise(db, { invoiceId: id, promiseDate: a.fields.promise_date, note: a.fields.note, person: a.person, today: a.today, nowIso: a.nowIso }),
    done: (r) => `Promise recorded: no reminders for ${r.invoice.number} until after ${fmtDate(r.invoice.promise_date)}.`,
    back: invPage,
  });
  action('/invoices/:id/dispute', 'user', {
    run: ({ id }, a) => recordDispute(db, { invoiceId: id, reason: a.fields.reason, person: a.person, nowIso: a.nowIso }),
    done: (r) => `${r.invoice.number} is marked disputed. No reminders go out for it until the dispute is resolved.`,
    back: invPage,
  });
  action('/invoices/:id/resolve-dispute', 'user', {
    run: ({ id }, a) => resolveDispute(db, { invoiceId: id, note: a.fields.note, person: a.person, nowIso: a.nowIso }),
    done: (r) => `Dispute resolved. ${r.invoice.number} is open again and back in the reminder run.`,
    back: invPage,
  });
  action('/invoices/:id/notes', 'user', {
    run: ({ id }, a) => addInvoiceNote(db, { invoiceId: id, kind: a.fields.kind, text: a.fields.text, person: a.person, nowIso: a.nowIso }),
    done: () => 'Note added.',
    back: invPage,
  });
  action('/invoices/:id/write-off', 'admin', {
    run: ({ id }, a) => writeOff(db, { invoiceId: id, reason: a.fields.reason, person: a.person, nowIso: a.nowIso }),
    done: (r) => `${r.invoice.number} written off (${formatCents(r.written_off_cents)}). Its balance is now $0.00.`,
    back: invPage,
  });
  action('/customers/:id/pause', 'user', {
    run: ({ id }, a) => pauseCustomer(db, { customerId: id, reason: a.fields.reason, person: a.person, nowIso: a.nowIso }),
    done: (r) => `${r.customer.name} is paused. None of their invoices get reminders until you resume.`,
    back: cusPage,
  });
  action('/customers/:id/resume', 'user', {
    run: ({ id }, a) => resumeCustomer(db, { customerId: id, note: a.fields.note, person: a.person, nowIso: a.nowIso }),
    done: (r) => `Reminders resumed for ${r.customer.name}.`,
    back: cusPage,
  });

  // ---------- Needs a call (screen 5) ----------
  add('GET', '/calls', 'user', (ctx) => {
    const rows = needsCall(db, { today: ctx.today, finalStepId: finalStepId() });
    const total = rows.reduce((s, r) => s + r.balance_cents, 0);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { today: ctx.today, count: rows.length, total_cents: total, invoices: rows });
    return render(ctx, views.callsPage(ctx, { rows, total }));
  });

  // ---------- Customers ----------
  add('GET', '/customers', 'user', (ctx) => {
    const customers = listCustomers(db);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { customers });
    return render(ctx, views.customersPage(ctx, customers));
  });

  add('GET', '/customers/:id', 'user', (ctx, { id }) => {
    const c = getCustomer(db, id, ctx.today);
    if (!c) return refuse(ctx, 404, 'No such customer.');
    if (ctx.wantsJson) return sendJson(ctx.res, 200, c);
    return render(ctx, views.customerPage(ctx, c));
  });

  // ---------- Aging ----------
  // /aging is the bucket summary; /aging?view=customer the per-customer view (Phase 4).
  // Both are open to every signed-in person (section 4: members "see reports").
  add('GET', '/aging', 'user', (ctx) => {
    const view = ctx.url.searchParams.get('view') === 'customer' ? 'customer' : 'summary';
    const report = aging(db, ctx.today);
    if (view === 'customer') {
      const byCustomer = agingByCustomer(db, ctx.today);
      if (ctx.wantsJson) return sendJson(ctx.res, 200, { today: ctx.today, view, ...byCustomer });
      return render(ctx, views.agingByCustomerPage(ctx, byCustomer));
    }
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { today: ctx.today, view, ...report });
    return render(ctx, views.agingPage(ctx, report));
  });

  // CSV exports (section 12). Every signed-in person may export (the Phase 4 checks
  // have Theo, a member, export both reports).
  const sendCsv = (ctx, fileName, csv) => send(ctx.res, 200, csv, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${fileName}"`,
  });

  add('GET', '/aging/export.csv', 'user', (ctx) => {
    const report = agingByCustomer(db, ctx.today);
    return sendCsv(ctx, `aging-by-customer-${ctx.today}.csv`, CSV_BOM + agingCsv(report));
  });

  // ---------- Reminders sent (section 12) ----------
  const presetList = Object.entries(RANGE_PRESETS).map(([key, p]) => ({ key, label: p.label }));

  add('GET', '/reports/reminders', 'user', (ctx) => {
    const range = parseRange(ctx.url.searchParams, ctx.today);
    const values = { from: ctx.url.searchParams.get('from') || range.from || '', to: ctx.url.searchParams.get('to') || range.to || '' };
    if (range.error) {
      if (ctx.wantsJson) return sendJson(ctx.res, 400, { error: range.error, field: range.field });
      return render(ctx, views.remindersReportPage(ctx, { report: null, range: null, presets: presetList, error: range.error, values }));
    }
    const report = remindersSent(db, range);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { today: ctx.today, preset: range.preset, ...report });
    return render(ctx, views.remindersReportPage(ctx, { report, range, presets: presetList, values }));
  });

  add('GET', '/reports/reminders/export.csv', 'user', (ctx) => {
    const range = parseRange(ctx.url.searchParams, ctx.today);
    if (range.error) return refuse(ctx, 400, range.error);
    const report = remindersSent(db, range);
    return sendCsv(ctx, `reminders-sent-${range.from}-to-${range.to}.csv`, CSV_BOM + remindersCsv(report));
  });

  // ---------- Import (admin) ----------
  add('GET', '/import', 'admin', (ctx) => {
    const runs = recentImportRuns(db);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { runs });
    return render(ctx, views.importPage(ctx, { runs }));
  });

  function csvFromBody(body, ctx) {
    const f = body.files?.file;
    if (f && f.content.length) return { csvText: f.content.toString('utf8'), fileName: f.filename || 'upload.csv' };
    if (body.fields.csv_b64) {
      return { csvText: Buffer.from(String(body.fields.csv_b64), 'base64').toString('utf8'), fileName: body.fields.file_name || 'pasted.csv' };
    }
    if (typeof body.fields.csv === 'string' && body.fields.csv.trim()) {
      return { csvText: body.fields.csv, fileName: body.fields.file_name || 'pasted.csv' };
    }
    if (typeof body.text === 'string' && body.text.trim()) {
      return { csvText: body.text, fileName: ctx.url.searchParams.get('file_name') || 'upload.csv' };
    }
    return null;
  }

  add('POST', '/import/preview', 'admin', async (ctx) => {
    const body = await parseBody(ctx.req);
    const input = csvFromBody(body, ctx);
    const fail = (msg) => {
      if (ctx.wantsJson) return sendJson(ctx.res, 400, { error: msg });
      return render(ctx, { ...views.importPage(ctx, { runs: recentImportRuns(db), error: msg, csv: body.fields.csv }), status: 400 });
    };
    if (!input) return fail('Choose a CSV file or paste one.');
    let plan;
    try {
      plan = planImport(db, input.csvText);
    } catch (err) {
      if (err instanceof ImportError) return fail(err.message);
      throw err;
    }
    const csvB64 = Buffer.from(input.csvText, 'utf8').toString('base64');
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { file_name: input.fileName, csv_b64: csvB64, ...plan });
    return render(ctx, views.importPreviewPage(ctx, { plan, csvB64, fileName: input.fileName }));
  });

  add('POST', '/import/apply', 'admin', async (ctx) => {
    const body = await parseBody(ctx.req);
    const input = csvFromBody(body, ctx);
    if (!input) return refuse(ctx, 400, 'Nothing to import. Check a file first.');
    let result;
    try {
      result = applyImport(db, { csvText: input.csvText, fileName: input.fileName, person: ctx.person, nowIso: clock.nowIso() });
    } catch (err) {
      if (err instanceof ImportError) return refuse(ctx, 400, err.message);
      throw err;
    }
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { run_id: result.runId, counts: result.counts, rows: result.rows, missing: result.missing });
    return redirect(ctx.res, `/import/runs/${result.runId}`);
  });

  add('GET', '/import/runs/:id', 'admin', (ctx, { id }) => {
    const run = db.prepare('SELECT r.*, p.name AS by_name FROM import_run r LEFT JOIN person p ON p.id = r.by_id WHERE r.id = ?').get(id);
    if (!run) return refuse(ctx, 404, 'No such import.');
    if (ctx.wantsJson) return sendJson(ctx.res, 200, run);
    return render(ctx, views.importResultPage(ctx, { run }));
  });

  // ---------- Settings (admin) ----------
  const SETTINGS_FIELDS = ['company_name', 'from_name', 'from_email', 'reply_to', 'time_zone', 'send_time', 'account_owner_cc_on_final'];
  const settingsView = (ctx, extra = {}) => views.settingsPage(ctx, { values: ctx.settings, hasTransport: dispatcher.hasTransport, ...extra });

  add('GET', '/settings', 'admin', (ctx) => {
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ...ctx.settings, email_provider_configured: dispatcher.hasTransport });
    return render(ctx, settingsView(ctx));
  });

  add('POST', '/settings', 'admin', async (ctx) => {
    const { fields } = await parseBody(ctx.req);
    // R8: the sending switch has its own confirmed action (POST /settings/sending).
    if ('sending_enabled' in fields) return refuse(ctx, 400, 'Use the sending switch (with its confirmation) to turn sending on or off.');
    const values = Object.fromEntries(SETTINGS_FIELDS.map((k) => [k, String(fields[k] ?? ctx.settings[k]).trim()]));
    const errors = {};
    if (!values.company_name) errors.company_name = 'Required.';
    if (!values.from_name) errors.from_name = 'Required.';
    if (!EMAIL_RE.test(values.from_email)) errors.from_email = 'Enter a valid email address.';
    if (!EMAIL_RE.test(values.reply_to)) errors.reply_to = 'Enter a valid email address.';
    if (!isValidTimeZone(values.time_zone)) errors.time_zone = 'Unknown time zone.';
    if (!isValidHM(values.send_time)) errors.send_time = 'Enter a time as HH:MM (24-hour), such as 09:00.';
    if (!['0', '1'].includes(values.account_owner_cc_on_final)) {
      values.account_owner_cc_on_final = ['on', 'true', 'yes'].includes(values.account_owner_cc_on_final) ? '1' : values.account_owner_cc_on_final;
      if (!['0', '1'].includes(values.account_owner_cc_on_final)) errors.account_owner_cc_on_final = 'Choose yes or no.';
    }
    if (Object.keys(errors).length) {
      if (ctx.wantsJson) return sendJson(ctx.res, 400, { errors });
      return render(ctx, { ...settingsView(ctx, { values, errors }), status: 400 });
    }
    values.account_owner_cc_on_final = Number(values.account_owner_cc_on_final);
    const before = Object.fromEntries(SETTINGS_FIELDS.map((k) => [k, ctx.settings[k]]));
    const changed = SETTINGS_FIELDS.filter((k) => before[k] !== values[k]);
    if (changed.length) {
      tx(db, () => {
        db.prepare(`UPDATE settings SET ${SETTINGS_FIELDS.map((k) => `${k} = ?`).join(', ')} WHERE id = 'settings'`)
          .run(...SETTINGS_FIELDS.map((k) => values[k]));
        writeEvent(db, {
          at: clock.nowIso(), actor: ctx.person.id, type: 'settings.updated',
          data: Object.fromEntries(changed.map((k) => [k, { before: before[k], after: values[k] }])),
        });
      });
    }
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, changed });
    return redirect(ctx.res, withMsg('/settings', changed.length ? 'Settings saved.' : 'Nothing changed.'));
  });

  // R8. The sending switch: admin only (enforced by the route), and turning it on
  // needs an explicit confirmation (confirm=yes), asked for on a separate page.
  add('POST', '/settings/sending', 'admin', async (ctx) => {
    const { fields } = await parseBody(ctx.req);
    const raw = String(fields.enabled ?? fields.sending_enabled ?? '');
    const on = ['1', 'true', 'on', 'yes'].includes(raw) || fields.enabled === true;
    const off = ['0', 'false', 'off', 'no'].includes(raw) || fields.enabled === false;
    if (!on && !off) return refuse(ctx, 400, 'Send enabled=1 to turn sending on or enabled=0 to turn it off.');
    const confirmed = ['yes', '1', 'true'].includes(String(fields.confirm ?? '')) || fields.confirm === true;
    if (on && !ctx.settings.sending_enabled && !confirmed) {
      if (ctx.wantsJson) return sendJson(ctx.res, 409, { error: 'Turning sending on emails real customers. Send confirm=yes to confirm.', confirmation_required: true });
      return render(ctx, views.sendingConfirmPage(ctx, { hasTransport: dispatcher.hasTransport }));
    }
    const value = on ? 1 : 0;
    if (value !== ctx.settings.sending_enabled) {
      tx(db, () => {
        db.prepare("UPDATE settings SET sending_enabled = ? WHERE id = 'settings'").run(value);
        writeEvent(db, { at: clock.nowIso(), actor: ctx.person.id, type: 'settings.sending_changed', data: { before: ctx.settings.sending_enabled, after: value } });
      });
    }
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, sending_enabled: !!value });
    return redirect(ctx.res, withMsg('/settings', value ? 'Sending to customers is on.' : 'Sending to customers is off. Reminders will be held in the outbox.'));
  });

  // ---------- Today's run (everyone can see it; only an admin can press Run) ----------
  function runPageData() {
    const sched = runSchedule(db, clock);
    const preview = planRun(db, sched.next_run_date);
    return { schedule: sched, preview, recent: recentRuns(db), email_provider_configured: dispatcher.hasTransport };
  }

  add('GET', '/run', 'user', (ctx) => {
    const data = runPageData();
    if (ctx.wantsJson) {
      return sendJson(ctx.res, 200, {
        ...data, schedule: { ...data.schedule, todays_run: summarize(data.schedule.todays_run) },
        todays_run: data.schedule.todays_run ? data.schedule.todays_run.result : null,
      });
    }
    return render(ctx, views.runPage(ctx, data));
  });

  add('POST', '/run', 'admin', async (ctx) => {
    await parseBody(ctx.req);
    const sched = runSchedule(db, clock);
    let err = null;
    if (!sched.business_day) err = 'Reminders only go out on business days (Monday to Friday).';
    else if (sched.todays_run) err = `Today's run already happened (${views.timeLabel(sched.todays_run.at, ctx.settings.time_zone)}). Only one run happens a day.`;
    else if (!sched.after_send_time) err = `Today's run can't start before the send time (${sched.send_time}).`;
    if (err) {
      if (ctx.wantsJson) return sendJson(ctx.res, 409, { error: err });
      return redirect(ctx.res, withMsg('/run', err, true));
    }
    markBrokenPromises(db, { today: sched.today, nowIso: clock.nowIso(), actor: ctx.person.id });
    const r = executeRun(db, { runDate: sched.today, actor: ctx.person.id, nowIso: clock.nowIso() });
    const dispatch = await dispatcher.dispatch();
    if (ctx.wantsJson) return sendJson(ctx.res, r.ran ? 200 : 409, { ran: r.ran, run: summarize(r.run), dispatch });
    return redirect(ctx.res, withMsg('/run', r.ran ? `Run done: ${r.run.emails} email${r.run.emails === 1 ? '' : 's'} written to the outbox.` : 'Today\'s run already happened.', !r.ran));
  });

  // ---------- Schedule and templates (admin) ----------
  add('GET', '/schedule', 'admin', (ctx) => {
    const steps = listSteps(db);
    const templates = listTemplates(db);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { steps, templates, merge_fields: MERGE_FIELDS });
    return render(ctx, views.schedulePage(ctx, { steps, templates }));
  });

  function stepForm(ctx, { step, values, errors, status = 200 }) {
    return render(ctx, { ...views.stepEditPage(ctx, { step, values, errors, templates: listTemplates(db) }), status });
  }

  async function handleStepSave(ctx, id) {
    const body = await parseBody(ctx.req);
    // HTML forms send a hidden active=0 before the checkbox; JSON callers may send
    // only the fields they change (the rest keep their current values).
    const current = id ? getStep(db, id) : null;
    const fields = { ...(current || { active: 1 }), ...body.fields };
    try {
      const step = saveStep(db, { id, input: fields, actor: ctx.person.id, nowIso: clock.nowIso() });
      if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, step });
      return redirect(ctx.res, withMsg('/schedule', `Step "${step.name}" saved.`));
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      if (err.errors.id) return refuse(ctx, 404, err.errors.id);
      if (ctx.wantsJson) return sendJson(ctx.res, 400, { errors: err.errors });
      return stepForm(ctx, { step: id ? getStep(db, id) : null, values: fields, errors: err.errors, status: 400 });
    }
  }

  add('GET', '/schedule/steps/new', 'admin', (ctx) => stepForm(ctx, { step: null, values: { active: 1 }, errors: {} }));
  add('POST', '/schedule/steps/new', 'admin', (ctx) => handleStepSave(ctx, null));
  add('GET', '/schedule/steps/:id', 'admin', (ctx, { id }) => {
    const step = getStep(db, id);
    if (!step) return refuse(ctx, 404, 'No such step.');
    if (ctx.wantsJson) return sendJson(ctx.res, 200, step);
    return stepForm(ctx, { step, values: step, errors: {} });
  });
  add('POST', '/schedule/steps/:id', 'admin', (ctx, { id }) => handleStepSave(ctx, id));

  function templateForm(ctx, { template, values, errors, status = 200 }) {
    const sample = !Object.keys(errors).length && values.subject != null
      ? sampleRender({ subject: values.subject, body: values.body || '' }, { today: ctx.today, fromName: ctx.settings.from_name })
      : null;
    const usedBy = template ? listTemplates(db).find((t) => t.id === template.id)?.used_by || [] : [];
    return render(ctx, { ...views.templateEditPage(ctx, { template, values, errors, sample, usedBy }), status });
  }

  async function handleTemplateSave(ctx, id) {
    const { fields } = await parseBody(ctx.req);
    const current = id ? getTemplate(db, id) : null;
    const input = { name: fields.name ?? current?.name, subject: fields.subject ?? current?.subject, body: fields.body ?? current?.body };
    try {
      const template = saveTemplate(db, { id, input, actor: ctx.person.id, nowIso: clock.nowIso() });
      if (ctx.wantsJson) return sendJson(ctx.res, 200, { ok: true, template });
      return redirect(ctx.res, withMsg(`/schedule/templates/${template.id}`, `Template "${template.name}" saved.`));
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      if (err.errors.id) return refuse(ctx, 404, err.errors.id);
      if (ctx.wantsJson) return sendJson(ctx.res, 400, { error: Object.values(err.errors).join(' '), errors: err.errors });
      return templateForm(ctx, { template: current, values: input, errors: err.errors, status: 400 });
    }
  }

  add('GET', '/schedule/templates/new', 'admin', (ctx) => templateForm(ctx, { template: null, values: {}, errors: {} }));
  add('POST', '/schedule/templates/new', 'admin', (ctx) => handleTemplateSave(ctx, null));
  add('GET', '/schedule/templates/:id', 'admin', (ctx, { id }) => {
    const template = getTemplate(db, id);
    if (!template) return refuse(ctx, 404, 'No such template.');
    if (ctx.wantsJson) return sendJson(ctx.res, 200, template);
    return templateForm(ctx, { template, values: template, errors: {} });
  });
  add('POST', '/schedule/templates/:id', 'admin', (ctx, { id }) => handleTemplateSave(ctx, id));

  // ---------- Outbox (admin) ----------
  add('GET', '/outbox', 'admin', (ctx) => {
    const status = NOTIFICATION_STATUSES.includes(ctx.url.searchParams.get('status')) ? ctx.url.searchParams.get('status') : null;
    const items = listOutbox(db, { status });
    const counts = outboxCounts(db);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, { status, counts, notifications: items });
    return render(ctx, views.outboxPage(ctx, { items, counts, status, hasTransport: dispatcher.hasTransport }));
  });

  add('GET', '/outbox/:id', 'admin', (ctx, { id }) => {
    const n = db.prepare('SELECT * FROM notification WHERE id = ?').get(id);
    if (!n) return refuse(ctx, 404, 'No such email.');
    n.reminders = db.prepare(`SELECT r.*, i.number, s.name AS step_name FROM reminder_sent r JOIN invoice i ON i.id = r.invoice_id
      JOIN step s ON s.id = r.step_id WHERE r.notification_id = ? ORDER BY i.due_date, i.number`).all(id);
    if (ctx.wantsJson) return sendJson(ctx.res, 200, n);
    return render(ctx, views.outboxItemPage(ctx, n));
  });

  // ---------- The job (section 10): call every 15 minutes with the CRON_SECRET header ----------
  const jobHandler = async (ctx) => {
    const r = await job('job');
    return sendJson(ctx.res, 200, { ok: true, message: jobMessage(r), ...r });
  };
  add('POST', '/jobs/reminders', 'cron', jobHandler);
  add('GET', '/jobs/reminders', 'cron', jobHandler);

  // ---------- Development controls ----------
  // Dev endpoints answer JSON to scripts (curl, fetch) and redirect browsers.
  const devJson = (ctx) => ctx.wantsJson || !(ctx.req.headers.accept || '').includes('text/html');

  add('GET', '/dev/state', 'dev', (ctx) => sendJson(ctx.res, 200, devStateJson(ctx)));

  add('POST', '/dev/sign-in-as', 'dev', async (ctx) => {
    const { fields } = await parseBody(ctx.req);
    const key = fields.person_id || fields.email;
    const person = key
      ? db.prepare('SELECT * FROM person WHERE (id = ? OR email = ? COLLATE NOCASE) AND active = 1').get(key, key)
      : null;
    if (!person) {
      if (devJson(ctx)) return sendJson(ctx.res, 403, { error: DENIED_MESSAGE });
      return render(ctx, views.signInPage(ctx, { denied: DENIED_MESSAGE, domain: ctx.domain }));
    }
    const cookie = sessionCookie(sessions.issue(person.id), { secure: secureCookies });
    if (devJson(ctx)) return sendJson(ctx.res, 200, { ok: true, person }, { 'Set-Cookie': cookie });
    const to = back(ctx, '/');
    return redirect(ctx.res, to.startsWith('/signin') ? '/' : to, { 'Set-Cookie': cookie });
  });

  add('POST', '/dev/clock', 'dev', async (ctx) => {
    const { fields } = await parseBody(ctx.req);
    const tz = ctx.settings.time_zone;
    if (fields.real === true || fields.real === '1' || fields.real === 'true') {
      clock.realTime();
    } else if (fields.days != null && fields.days !== '') {
      const days = Number(fields.days);
      if (!Number.isInteger(days) || Math.abs(days) > 3650) throw new HttpError(400, 'days must be a whole number.');
      clock.moveDays(days, tz);
    } else if (fields.date) {
      const date = String(fields.date);
      const time = fields.time ? String(fields.time) : zonedParts(clock.now(), tz).hm;
      if (!isValidYMD(date)) throw new HttpError(400, 'date must be YYYY-MM-DD.');
      if (!isValidHM(time)) throw new HttpError(400, 'time must be HH:MM (24-hour).');
      clock.setLocal(date, time, tz);
    } else if (fields.iso) {
      const t = Date.parse(String(fields.iso));
      if (Number.isNaN(t)) throw new HttpError(400, 'iso must be an ISO 8601 timestamp.');
      clock.setOffset(t - Date.now());
    } else {
      throw new HttpError(400, 'Send days, date (and optional time), iso, or real.');
    }
    writeEvent(db, { at: clock.nowIso(), actor: ctx.person?.id || 'dev', type: 'dev.clock_set', data: { offset_ms: clock.offsetMs() } });
    if (devJson(ctx)) return sendJson(ctx.res, 200, devStateJson(ctx));
    return redirect(ctx.res, back(ctx));
  });

  // "Run job now": the same job the cron endpoint runs, without the secret.
  add('POST', '/dev/run-job', 'dev', async (ctx) => {
    await parseBody(ctx.req);
    const r = await job(ctx.person?.id ? `dev:${ctx.person.id}` : 'dev');
    if (devJson(ctx)) return sendJson(ctx.res, 200, { ok: true, message: jobMessage(r), ...r });
    return redirect(ctx.res, back(ctx, '/run', jobMessage(r)));
  });

  add('POST', '/dev/reset', 'dev', async (ctx) => {
    await parseBody(ctx.req);
    resetToSeed(db, clock);
    // Person ids are stable across resets, so the current session stays valid.
    if (devJson(ctx)) return sendJson(ctx.res, 200, { ok: true, ...devStateJson(buildCtx(ctx.req, ctx.res)) });
    return redirect(ctx.res, `/?msg=${encodeURIComponent('Seed data reloaded. Clock set to Thu, Oct 15, 2026 10:00.')}`);
  });

  // ---------- Dispatcher ----------
  async function handler(req, res) {
    let ctx;
    try {
      ctx = buildCtx(req, res);
      const path = ctx.url.pathname;
      if (path === '/favicon.ico') { res.writeHead(204); return res.end(); }
      let route = null;
      let params = {};
      let pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(path);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== req.method) continue;
        route = r;
        params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        break;
      }
      if (!route) {
        if (pathMatched && !(path.startsWith('/dev') && !dev)) return refuse(ctx, 405, 'Method not allowed.');
        return refuse(ctx, 404, 'Page not found.');
      }
      // Cross-site form posts are refused (cookies are also SameSite=Lax).
      if (req.method !== 'GET' && req.headers.origin) {
        try {
          if (new URL(req.headers.origin).host !== req.headers.host) return refuse(ctx, 403, 'Cross-site request refused.');
        } catch { return refuse(ctx, 403, 'Cross-site request refused.'); }
      }
      if (route.access === 'dev' && !dev) return refuse(ctx, 404, 'Page not found.');
      if (route.access === 'cron') {
        if (!cronSecret) return sendJson(res, 503, { error: 'CRON_SECRET is not set on this server.' });
        const auth = String(req.headers.authorization || '');
        const given = String(req.headers['x-cron-secret'] || (auth.startsWith('Bearer ') ? auth.slice(7) : ''));
        const a = Buffer.from(given);
        const b = Buffer.from(cronSecret);
        if (!given || a.length !== b.length || !timingSafeEqual(a, b)) return sendJson(res, 401, { error: 'Missing or wrong CRON_SECRET header.' });
      }
      if (route.access === 'user' || route.access === 'admin') {
        if (!ctx.person) {
          if (ctx.denied) {
            if (ctx.wantsJson) return sendJson(res, 403, { error: ctx.denied });
            return render(ctx, views.signInPage(ctx, { denied: ctx.denied, domain: ctx.domain }));
          }
          if (ctx.wantsJson || req.method !== 'GET') return sendJson(res, 401, { error: 'Sign in first.' });
          return redirect(res, '/signin');
        }
        if (route.access === 'admin' && ctx.person.role !== 'admin') {
          return refuse(ctx, 403, 'Only an admin (the finance lead) can do this.');
        }
      }
      await route.fn(ctx, params);
    } catch (err) {
      if (res.headersSent) { res.end(); return; }
      if (err instanceof HttpError) {
        if (ctx) return refuse(ctx, err.status, err.message);
        return sendJson(res, err.status, { error: err.message });
      }
      log.error(err);
      if (ctx) return refuse(ctx, 500, 'Something went wrong.');
      return sendJson(res, 500, { error: 'Something went wrong.' });
    }
  }
  handler.runJob = job;
  handler.clock = clock;
  return handler;
}
