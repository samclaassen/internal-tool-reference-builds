'use strict';
// HTTP application: routing, sessions, data access and screens (Phases 1 to 4).

const http = require('node:http');
const crypto = require('node:crypto');
const { openDb, newId, getMeta, setMeta, transaction } = require('./db');
const { loadSeed } = require('./seed');
const T = require('./time');
const E = require('./engine');
const R = require('./rules');
const V = require('./views');
const N = require('./notify');
const C = require('./cycles');
const Chart = require('./chart');
const X = require('./export');
const { alignmentGroups } = require('./alignment');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Thrown inside a transaction to roll it back and show these messages. */
class ValidationError extends Error {
  constructor(errors) { super(errors.join(' ')); this.errors = errors; }
}

function createApp({
  dbPath = 'data/okr.db', dev = true, sessionSecret,
  sendEmail, emailLog, appUrl = process.env.APP_URL || '',
  cronSecret = process.env.CRON_SECRET || '',
} = {}) {
  const db = openDb(dbPath);
  const mailer = N.createMailer({ sendEmail, webhookUrl: process.env.EMAIL_WEBHOOK_URL, log: emailLog || console.log });

  // ---------- clock (section 11) ----------
  const clock = {
    offsetMs() { return dev ? Number(getMeta(db, 'clock_offset_ms') || 0) : 0; },
    /** Every "now" read in the app goes through here. */
    now() { return new Date(Date.now() + this.offsetMs()); },
    setOffset(ms) { setMeta(db, 'clock_offset_ms', Math.round(ms)); },
  };

  if (!db.prepare("SELECT id FROM settings WHERE id = 'settings'").get()) loadSeed(db, clock.now());

  let secret = sessionSecret || process.env.SESSION_SECRET || getMeta(db, 'session_secret');
  if (!secret) { secret = crypto.randomBytes(32).toString('hex'); setMeta(db, 'session_secret', secret); }

  // ---------- data access ----------
  const q = {
    settings: () => db.prepare("SELECT * FROM settings WHERE id = 'settings'").get(),
    people: () => db.prepare('SELECT * FROM person ORDER BY rowid').all(),
    person: (id) => db.prepare('SELECT * FROM person WHERE id = ?').get(id),
    personByEmail: (email) => db.prepare('SELECT * FROM person WHERE email = ?').get(String(email || '').trim().toLowerCase()),
    teams: () => db.prepare('SELECT * FROM team ORDER BY rowid').all(),
    team: (id) => db.prepare('SELECT * FROM team WHERE id = ?').get(id),
    cycles: () => db.prepare('SELECT * FROM cycle ORDER BY starts_on DESC').all(),
    cycle: (id) => db.prepare('SELECT * FROM cycle WHERE id = ?').get(id),
    objective: (id) => db.prepare('SELECT * FROM objective WHERE id = ?').get(id),
    objectivesInCycle: (cycleId) => db.prepare('SELECT * FROM objective WHERE cycle_id = ? ORDER BY rowid').all(cycleId),
    keyResult: (id) => db.prepare('SELECT * FROM key_result WHERE id = ?').get(id),
    keyResults: (objId) => db.prepare('SELECT * FROM key_result WHERE objective_id = ? ORDER BY position, rowid').all(objId),
    checkInCount: (krId) => db.prepare('SELECT COUNT(*) AS n FROM check_in WHERE key_result_id = ?').get(krId).n,
    checkIns: (krId) => db.prepare('SELECT * FROM check_in WHERE key_result_id = ? ORDER BY at DESC, rowid DESC').all(krId),
    targetChanges: (krId) => db.prepare('SELECT * FROM target_change WHERE key_result_id = ? ORDER BY at DESC, rowid DESC').all(krId),
    latestTargetChange: (krId) => db.prepare('SELECT * FROM target_change WHERE key_result_id = ? ORDER BY at DESC, rowid DESC LIMIT 1').get(krId),
    activeCycle: () => db.prepare("SELECT * FROM cycle WHERE status = 'active' ORDER BY starts_on DESC LIMIT 1").get(),
    objectiveCopies: (objId) => db.prepare('SELECT * FROM objective WHERE carried_from_id = ? ORDER BY rowid').all(objId),
    notifications: () => db.prepare(`SELECT n.*, (SELECT e.at FROM event e WHERE e.type = 'notification.queued'
      AND json_extract(e.data, '$.notification_id') = n.id) AS queued_at FROM notification n ORDER BY n.rowid DESC`).all(),
  };

  function logEvent(actorId, type, data) {
    db.prepare('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)')
      .run(newId('evt'), clock.now().toISOString(), actorId || null, type, JSON.stringify(data || {}));
  }

  // ---------- outbox (section 10) ----------
  // queueEmail runs inside the caller's transaction; deliver runs after it
  // commits. Delivery problems are recorded on the row and never thrown.
  const pendingDeliveries = new Set();

  function queueEmail(actorId, kind, toEmail, subject, body) {
    const id = newId('ntf');
    db.prepare("INSERT INTO notification (id, kind, to_email, subject, body, status, error) VALUES (?, ?, ?, ?, ?, 'queued', NULL)")
      .run(id, kind, toEmail, subject, body);
    logEvent(actorId, 'notification.queued', { notification_id: id, kind, to_email: toEmail, subject });
    return id;
  }

  function setEmailStatus(id, status, error) {
    try {
      db.prepare('UPDATE notification SET status = ?, error = ? WHERE id = ?').run(status, error || null, id);
      logEvent(null, `notification.${status}`, { notification_id: id, error: error || null });
    } catch (err) { console.error('Could not record email status', err); }
  }

  function deliver(ids) {
    for (const id of ids) {
      const n = db.prepare('SELECT * FROM notification WHERE id = ?').get(id);
      if (!n || n.status !== 'queued') continue;
      if (!mailer.configured) {
        setEmailStatus(id, 'logged');
        try { mailer.log(`[email logged, no provider] to=${n.to_email} subject="${n.subject}"`); } catch { /* ignore */ }
        continue;
      }
      const p = Promise.resolve()
        .then(() => mailer.send({ to: n.to_email, subject: n.subject, body: n.body }))
        .then(() => setEmailStatus(id, 'sent'), (err) => setEmailStatus(id, 'failed', String((err && err.message) || err)))
        .finally(() => pendingDeliveries.delete(p));
      pendingDeliveries.add(p);
    }
  }

  /** Wait for in-flight email deliveries (used by tests). */
  async function flushEmails() { while (pendingDeliveries.size) await Promise.all([...pendingDeliveries]); }

  // ---------- sessions ----------
  const sign = (v) => crypto.createHmac('sha256', secret).update(v).digest('base64url');
  function sessionCookie(personId) {
    const v = `${personId}.${Date.now()}`;
    return `okr_session=${encodeURIComponent(`${v}.${sign(v)}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;
  }
  function readSession(cookies) {
    const raw = cookies.okr_session;
    if (!raw) return null;
    const parts = raw.split('.');
    if (parts.length !== 3) return null;
    const v = `${parts[0]}.${parts[1]}`;
    const expected = sign(v);
    if (expected.length !== parts[2].length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts[2]))) return null;
    if (Date.now() - Number(parts[1]) > 30 * 86400000) return null;
    return parts[0];
  }

  // ---------- shared view model (R3: one calculation for every screen) ----------
  function lastCheckInText(at, tz, today) {
    if (!at) return 'Never';
    const d = T.dateInTz(new Date(at), tz);
    const ago = T.daysBetween(d, today);
    const when = ago <= 0 ? 'today' : ago === 1 ? '1 day ago' : `${ago} days ago`;
    return `${T.formatDateStr(d, false)} (${when})`;
  }

  function krView(kr, cycle, elapsed, peopleById, tz, today) {
    const p = E.krProgress(kr);
    const closed = cycle.status === 'closed' && kr.final_progress_bp !== null && kr.final_progress_bp !== undefined;
    const progressPct = closed ? E.toPercent(E.frac(kr.final_progress_bp, 10000)) : E.toPercent(p.value);
    const pace = closed ? null : E.krPace(kr, elapsed.fraction);
    const owner = peopleById.get(kr.owner_id);
    const fmt = (x) => E.formatValue(x, kr.metric, kr.unit);
    const rangeText = kr.metric === 'milestone'
      ? `Milestone · ${fmt(kr.current_x100)}`
      : `${fmt(kr.start_x100)} → ${fmt(kr.target_x100)} · now ${fmt(kr.current_x100)}`;
    const latestChange = q.latestTargetChange(kr.id);
    let latestChangeText = null;
    if (latestChange) {
      const by = peopleById.get(latestChange.by_id);
      latestChangeText = N.changeSentence(latestChange, kr, by ? by.name : 'Unknown', tz);
    }
    return {
      id: kr.id, title: kr.title, kr, progressPct, exceeded: p.exceeded, pace,
      paceLabel: closed ? 'Cycle closed' : E.paceLabel(pace),
      confidence: kr.confidence, confidenceLabel: E.confidenceLabel(kr.confidence),
      ownerName: owner ? owner.name + (owner.active ? '' : ' (inactive)') : 'Unknown',
      lastCheckInText: lastCheckInText(kr.last_check_in_at, tz, today), rangeText, latestChangeText,
    };
  }

  /** Progress and pace a key result would have with a different current value (R3). */
  function progressWith(kr, cycle, today, overrides) {
    const k = { ...kr, ...overrides };
    const p = E.krProgress(k);
    const pace = E.krPace(k, E.cycleElapsed(cycle, today).fraction);
    return { pct: E.toPercent(p.value), exceeded: p.exceeded, pace, paceLabel: E.paceLabel(pace) };
  }

  function objectiveView(o, cycle, elapsed, ctx, maps) {
    const krs = q.keyResults(o.id);
    const closed = cycle.status === 'closed';
    const krViews = krs.map((k) => ({
      ...krView(k, cycle, elapsed, maps.people, ctx.settings.time_zone, ctx.today),
      canCheckIn: cycle.status === 'active' && R.canCheckIn(ctx.user, k, o, ctx.teams),
    }));
    let progressPct;
    if (closed && o.final_score !== null && o.final_score !== undefined) progressPct = E.toPercent(E.frac(o.final_score, 10000));
    else if (closed && krs.length && krs.every((k) => k.final_progress_bp !== null)) progressPct = E.toPercent(E.averageBp(krs.map((k) => k.final_progress_bp)));
    else progressPct = E.toPercent(E.objectiveProgress(krs));
    const owner = maps.people.get(o.owner_id);
    const aligned = o.aligned_to_id ? maps.objectives.get(o.aligned_to_id) : null;
    const cycleName = (cid) => { const c = q.cycle(cid); return c ? c.name : 'another cycle'; };
    const original = o.carried_from_id ? q.objective(o.carried_from_id) : null;
    const copies = q.objectiveCopies(o.id);
    return {
      carriedFromText: original ? `Carried forward from ${cycleName(original.cycle_id)}` : null,
      carriedToText: copies.length ? `Carried forward to ${[...new Set(copies.map((c) => cycleName(c.cycle_id)))].join(', ')}` : null,
      id: o.id, title: o.title, description: o.description, level: o.level, progressPct, krs: krViews,
      ownerName: owner ? owner.name + (owner.active ? '' : ' (inactive)') : 'Unknown',
      alignedTitle: aligned ? aligned.title : null, alignedToId: o.aligned_to_id || null,
      finalScore: o.final_score !== null && o.final_score !== undefined ? E.formatScore(o.final_score) : null,
      canEdit: !closed && R.canEditObjective(ctx.user, o, ctx.teams),
    };
  }

  function cycleView(cycle, ctx) {
    const elapsed = E.cycleElapsed(cycle, ctx.today);
    const objectives = q.objectivesInCycle(cycle.id);
    const maps = { people: new Map(q.people().map((p) => [p.id, p])), objectives: new Map(objectives.map((o) => [o.id, o])) };
    const views = objectives.map((o) => ({ o, v: objectiveView(o, cycle, elapsed, ctx, maps) }));
    const writable = cycle.status !== 'closed';
    return {
      cycle, elapsed,
      canCreateCompany: writable && R.canCreateObjective(ctx.user, 'company', null, ctx.teams),
      company: views.filter((x) => x.o.level === 'company').map((x) => x.v),
      teams: ctx.teams.map((t) => ({
        id: t.id, name: t.name,
        leadName: t.lead_id && maps.people.get(t.lead_id) ? maps.people.get(t.lead_id).name : null,
        canCreate: writable && R.canCreateObjective(ctx.user, 'team', t.id, ctx.teams),
        objectives: views.filter((x) => x.o.level === 'team' && x.o.team_id === t.id).map((x) => x.v),
      })),
    };
  }

  // ---------- response helpers ----------
  function send(ctx, status, body, headers = {}) {
    const h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers };
    const cookies = [...(ctx.setCookies || [])];
    if (ctx.flash && !ctx.keepFlash) cookies.push('okr_flash=; Path=/; Max-Age=0');
    if (cookies.length) h['Set-Cookie'] = cookies;
    ctx.res.writeHead(status, h);
    ctx.res.end(String(body));
  }
  function redirect(ctx, location, flash) {
    const cookies = [...(ctx.setCookies || [])];
    if (flash) cookies.push(`okr_flash=${encodeURIComponent(flash)}; Path=/; HttpOnly; SameSite=Lax`);
    const h = { Location: location, 'Cache-Control': 'no-store' };
    if (cookies.length) h['Set-Cookie'] = cookies;
    ctx.res.writeHead(303, h);
    ctx.res.end();
  }
  function refuse(ctx, status, message, title) {
    const titles = { 403: 'Not allowed', 404: 'Not found', 409: 'Refused', 400: 'Bad request' };
    send(ctx, status, V.messagePage(ctx, { title: title || titles[status] || 'Refused', message }));
  }

  // ---------- objective guards ----------
  function requireObjective(ctx, id, permission) {
    const obj = q.objective(id);
    if (!obj) throw new HttpError(404, 'That objective does not exist.');
    const cycle = q.cycle(obj.cycle_id);
    const allowed = permission === 'manage' ? R.canManageObjective(ctx.user, obj, ctx.teams) : R.canEditObjective(ctx.user, obj, ctx.teams);
    if (!allowed) {
      throw new HttpError(403, permission === 'manage'
        ? 'Only an admin or the team lead can do this to this objective.'
        : `You don't have permission to edit "${obj.title}". Admins, the objective owner and the team lead can edit it.`);
    }
    const closedErr = R.cycleWritableError(cycle);
    if (closedErr) throw new HttpError(409, closedErr);
    return { obj, cycle };
  }

  function companyObjectivesIn(cycleId) {
    return q.objectivesInCycle(cycleId).filter((o) => o.level === 'company');
  }

  function renderEditor(ctx, obj, formState, status = 200) {
    const cycle = q.cycle(obj.cycle_id);
    const people = q.people();
    const owner = people.find((p) => p.id === obj.owner_id);
    const keyResults = q.keyResults(obj.id).map((k) => ({ ...k, progressPct: E.toPercent(E.krProgress(k).value), checkInCount: q.checkInCount(k.id) }));
    send(ctx, status, V.objectiveEditorPage(ctx, {
      objective: obj, cycle, team: obj.team_id ? q.team(obj.team_id) : null, people, keyResults,
      ownerName: owner ? owner.name : 'Unknown',
      canManage: R.canManageObjective(ctx.user, obj, ctx.teams),
      companyObjectives: companyObjectivesIn(obj.cycle_id), formState,
    }));
  }

  function krPayload(body, prefix = '') {
    const g = (k) => body[prefix + k];
    return { title: g('title'), owner_id: g('owner_id'), metric: g('metric'), unit: g('unit'), direction: g('direction'), start: g('start'), target: g('target') };
  }

  function insertKeyResult(objId, vals, position) {
    const id = newId('kr');
    db.prepare(`INSERT INTO key_result (id, objective_id, title, owner_id, metric, unit, direction, start_x100, target_x100, current_x100,
      confidence, last_check_in_at, final_progress_bp, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`)
      .run(id, objId, vals.title, vals.owner_id, vals.metric, vals.unit, vals.direction, vals.start_x100, vals.target_x100, vals.start_x100, position);
    return id;
  }

  // ---------- routes ----------
  const routes = [];
  const route = (method, pattern, handler, opts = {}) => routes.push({ method, pattern, handler, ...opts });

  // Sign in (stub for the platform's built-in auth).
  route('GET', /^\/signin$/, (ctx) => {
    if (ctx.user) return redirect(ctx, '/');
    send(ctx, 200, V.signInPage(ctx, { error: ctx.signedInButInactive ? 'Ask an admin to add you.' : null }));
  }, { public: true });

  route('POST', /^\/signin$/, (ctx) => {
    const p = q.personByEmail(ctx.body.email);
    if (!p || !R.isActive(p)) {
      return send(ctx, 403, V.signInPage({ ...ctx, user: null }, { error: 'Ask an admin to add you.', email: ctx.body.email }));
    }
    ctx.setCookies = [sessionCookie(p.id)];
    logEvent(p.id, 'person.signed_in', { method: 'email' });
    redirect(ctx, '/', `Signed in as ${p.name}.`);
  }, { public: true });

  route('POST', /^\/signout$/, (ctx) => {
    ctx.setCookies = ['okr_session=; Path=/; Max-Age=0'];
    redirect(ctx, '/signin', 'Signed out.');
  }, { public: true });

  /** The cycle in ?cycle=, else the active cycle, else the latest. */
  function chosenCycle(ctx, cycles) {
    const wanted = ctx.url.searchParams.get('cycle');
    return (wanted && cycles.find((c) => c.id === wanted)) || cycles.find((c) => c.status === 'active') || cycles[0] || null;
  }

  // OKRs home (screen 1).
  route('GET', /^\/$/, (ctx) => {
    const cycles = q.cycles();
    const cycle = chosenCycle(ctx, cycles);
    const view = cycle ? cycleView(cycle, ctx) : {};
    let closedText = null;
    if (cycle && cycle.status === 'closed' && cycle.closed_at) {
      const by = cycle.closed_by ? q.person(cycle.closed_by) : null;
      closedText = `Closed ${T.formatDateTime(new Date(cycle.closed_at), ctx.settings.time_zone)}${by ? ` by ${by.name}` : ''}`;
    }
    send(ctx, 200, V.homePage(ctx, { cycles, ...view, cycle, closedText }));
  });

  // Alignment view (screen 6, R6). Everyone signed in can see it.
  route('GET', /^\/alignment$/, (ctx) => {
    const cycles = q.cycles();
    const cycle = chosenCycle(ctx, cycles);
    if (!cycle) return send(ctx, 200, V.alignmentPage(ctx, { cycles, cycle: null }));
    const { groups, unaligned } = alignmentGroups(cycleView(cycle, ctx));
    send(ctx, 200, V.alignmentPage(ctx, { cycles, cycle, groups, unaligned }));
  });

  // CSV export (section 12): one row per key result. Everyone signed in can export.
  route('GET', /^\/cycles\/([\w-]+)\/export\.csv$/, (ctx, [id]) => {
    const cycle = q.cycle(id);
    if (!cycle) throw new HttpError(404, 'That cycle does not exist.');
    const rows = X.exportRows(cycleView(cycle, ctx), { tz: ctx.settings.time_zone });
    send(ctx, 200, '\ufeff' + X.toCsv(rows), {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${X.exportFilename(cycle)}"`,
    });
  });

  // Objective editor (screen 5).
  function newObjectiveContext(ctx, src) {
    const cycle = q.cycle(src.cycle_id || src.cycle);
    if (!cycle) throw new HttpError(404, 'That cycle does not exist.');
    const level = src.level;
    if (!['company', 'team'].includes(level)) throw new HttpError(400, 'Level must be company or team.');
    const team = level === 'team' ? q.team(src.team_id || src.team) : null;
    if (level === 'team' && !team) throw new HttpError(404, 'That team does not exist.');
    if (!R.canCreateObjective(ctx.user, level, team && team.id, ctx.teams)) {
      throw new HttpError(403, level === 'company'
        ? 'Only an admin can create company objectives.'
        : `Only an admin or the ${team.name} lead can create ${team.name} objectives.`);
    }
    const closedErr = R.cycleWritableError(cycle);
    if (closedErr) throw new HttpError(409, closedErr);
    const count = q.objectivesInCycle(cycle.id).filter((o) => o.level === level && (level === 'company' || o.team_id === team.id)).length;
    return { cycle, level, team, count };
  }

  route('GET', /^\/objectives\/new$/, (ctx) => {
    const sp = Object.fromEntries(ctx.url.searchParams);
    const c = newObjectiveContext(ctx, sp);
    const defaultOwner = c.level === 'team' ? (c.team.lead_id || ctx.user.id) : ctx.user.id;
    const limitErr = R.objectiveLimitError(c.count, c.level, c.team && c.team.name);
    send(ctx, 200, V.newObjectivePage(ctx, {
      ...c, people: q.people(), companyObjectives: companyObjectivesIn(c.cycle.id),
      values: { owner_id: defaultOwner }, krValues: { owner_id: '', metric: 'number', direction: 'increase' },
      errors: limitErr ? [limitErr] : null,
    }));
  });

  route('POST', /^\/objectives$/, (ctx) => {
    const b = ctx.body;
    const c = newObjectiveContext(ctx, b);
    const people = q.people();
    const objectivesById = new Map(q.objectivesInCycle(c.cycle.id).map((o) => [o.id, o]));
    const errors = [];
    const limitErr = R.objectiveLimitError(c.count, c.level, c.team && c.team.name);
    if (limitErr) errors.push(limitErr);
    const ov = R.validateObjective(b, { level: c.level, cycleId: c.cycle.id, people, objectivesById });
    const kv = R.validateKeyResult(krPayload(b, 'kr_'), { people, existing: null, hasCheckIns: false, cycleStatus: c.cycle.status });
    errors.push(...ov.errors, ...kv.errors);
    if (errors.length) {
      return send(ctx, 422, V.newObjectivePage(ctx, {
        ...c, people, companyObjectives: companyObjectivesIn(c.cycle.id), errors,
        values: { title: b.title, description: b.description, owner_id: b.owner_id, aligned_to_id: b.aligned_to_id },
        krValues: krPayload(b, 'kr_'),
      }));
    }
    const id = newId('obj');
    transaction(db, () => {
      db.prepare(`INSERT INTO objective (id, cycle_id, level, team_id, title, description, owner_id, aligned_to_id, final_score, carried_from_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`)
        .run(id, c.cycle.id, c.level, c.team ? c.team.id : null, ov.values.title, ov.values.description, ov.values.owner_id, ov.values.aligned_to_id);
      const krId = insertKeyResult(id, kv.values, 1);
      logEvent(ctx.user.id, 'objective.created', { objective_id: id, ...ov.values, level: c.level, team_id: c.team ? c.team.id : null, cycle_id: c.cycle.id });
      logEvent(ctx.user.id, 'key_result.created', { key_result_id: krId, objective_id: id, ...kv.values });
    });
    redirect(ctx, `/objectives/${id}/edit`, `Objective "${ov.values.title}" created.`);
  });

  route('GET', /^\/objectives\/([\w-]+)\/edit$/, (ctx, [id]) => {
    const { obj } = requireObjective(ctx, id, 'edit');
    renderEditor(ctx, obj);
  });

  route('POST', /^\/objectives\/([\w-]+)$/, (ctx, [id]) => {
    const { obj, cycle } = requireObjective(ctx, id, 'edit');
    const b = { ...ctx.body };
    const canManage = R.canManageObjective(ctx.user, obj, ctx.teams);
    if (b.owner_id === undefined) b.owner_id = obj.owner_id; // owner-only editors have no owner field
    if (b.owner_id !== obj.owner_id && !canManage) {
      throw new HttpError(403, 'Only an admin or the team lead can change who owns this objective.');
    }
    if (obj.level === 'company') b.aligned_to_id = '';
    const objectivesById = new Map(q.objectivesInCycle(cycle.id).map((o) => [o.id, o]));
    const ov = R.validateObjective(b, { level: obj.level, cycleId: cycle.id, people: q.people(), objectivesById });
    if (ov.errors.length) {
      return renderEditor(ctx, obj, { key: 'objective', errors: ov.errors, values: { ...obj, ...b } }, 422);
    }
    transaction(db, () => {
      db.prepare('UPDATE objective SET title = ?, description = ?, owner_id = ?, aligned_to_id = ? WHERE id = ?')
        .run(ov.values.title, ov.values.description, ov.values.owner_id, ov.values.aligned_to_id, obj.id);
      logEvent(ctx.user.id, 'objective.updated', { objective_id: obj.id, before: pick(obj, ov.values), after: ov.values });
    });
    redirect(ctx, `/objectives/${obj.id}/edit`, 'Objective saved.');
  });

  route('POST', /^\/objectives\/([\w-]+)\/delete$/, (ctx, [id]) => {
    const { obj, cycle } = requireObjective(ctx, id, 'manage');
    const aligned = q.objectivesInCycle(cycle.id).filter((o) => o.aligned_to_id === obj.id);
    const err = R.deleteObjectiveAlignmentError(obj, aligned);
    if (err) return renderEditor(ctx, obj, { key: 'delete', errors: [err] }, 409);
    const krs = q.keyResults(obj.id);
    transaction(db, () => {
      db.prepare('DELETE FROM key_result WHERE objective_id = ?').run(obj.id);
      db.prepare('DELETE FROM objective WHERE id = ?').run(obj.id);
      logEvent(ctx.user.id, 'objective.deleted', { objective: obj, key_results: krs });
    });
    redirect(ctx, `/?cycle=${cycle.id}`, `Objective "${obj.title}" deleted.`);
  });

  route('POST', /^\/objectives\/([\w-]+)\/key-results$/, (ctx, [id]) => {
    const { obj, cycle } = requireObjective(ctx, id, 'edit');
    const krs = q.keyResults(obj.id);
    const payload = krPayload(ctx.body);
    const limitErr = R.addKeyResultLimitError(krs.length);
    if (limitErr) return renderEditor(ctx, obj, { key: 'new-kr', errors: [limitErr], values: payload }, 422);
    const kv = R.validateKeyResult(payload, { people: q.people(), existing: null, hasCheckIns: false, cycleStatus: cycle.status });
    if (kv.errors.length) return renderEditor(ctx, obj, { key: 'new-kr', errors: kv.errors, values: payload }, 422);
    const position = krs.reduce((m, k) => Math.max(m, k.position), 0) + 1;
    transaction(db, () => {
      const krId = insertKeyResult(obj.id, kv.values, position);
      logEvent(ctx.user.id, 'key_result.created', { key_result_id: krId, objective_id: obj.id, ...kv.values });
    });
    redirect(ctx, `/objectives/${obj.id}/edit`, `Key result "${kv.values.title}" added.`);
  });

  function requireKeyResult(ctx, id) {
    const kr = q.keyResult(id);
    if (!kr) throw new HttpError(404, 'That key result does not exist.');
    const { obj, cycle } = requireObjective(ctx, kr.objective_id, 'edit');
    return { kr, obj, cycle };
  }

  /**
   * Save a key result. In an active cycle a start or target change also
   * writes a TargetChange per field (R5) and queues the target-changed email
   * (section 10) to the objective owner and the team lead.
   */
  function saveKeyResult(ctx, kr, obj, cycle, v, changes, reason) {
    const hasCheckIns = q.checkInCount(kr.id) > 0;
    // Without check-ins the current value follows the start.
    const current = hasCheckIns ? kr.current_x100 : v.start_x100;
    const record = cycle.status === 'active' && changes.length > 0;
    const at = clock.now().toISOString();
    const emailIds = [];
    let recipients = [];
    transaction(db, () => {
      db.prepare(`UPDATE key_result SET title = ?, owner_id = ?, metric = ?, unit = ?, direction = ?, start_x100 = ?, target_x100 = ?, current_x100 = ? WHERE id = ?`)
        .run(v.title, v.owner_id, v.metric, v.unit, v.direction, v.start_x100, v.target_x100, current, kr.id);
      logEvent(ctx.user.id, 'key_result.updated', { key_result_id: kr.id, before: pick(kr, v), after: { ...v, current_x100: current } });
      if (!record) return;
      const rows = changes.map((c) => ({ id: newId('tc'), key_result_id: kr.id, at, by_id: ctx.user.id, field: c.field, old_x100: c.old_x100, new_x100: c.new_x100, reason }));
      const ins = db.prepare('INSERT INTO target_change (id, key_result_id, at, by_id, field, old_x100, new_x100, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const r of rows) {
        ins.run(r.id, r.key_result_id, r.at, r.by_id, r.field, r.old_x100, r.new_x100, r.reason);
        logEvent(ctx.user.id, 'target_change.created', { target_change_id: r.id, key_result_id: kr.id, field: r.field, old_x100: r.old_x100, new_x100: r.new_x100, reason });
      }
      const updated = q.keyResult(kr.id);
      const progress = progressWith(updated, cycle, ctx.today, {});
      recipients = R.targetChangeRecipients(obj, ctx.teams, q.people(), ctx.user.id);
      for (const person of recipients) {
        const mail = N.targetChangedEmail({
          recipient: person, actorName: ctx.user.name, kr: updated, objective: obj, cycle, changes: rows,
          progress, tz: ctx.settings.time_zone, appUrl,
        });
        emailIds.push(queueEmail(ctx.user.id, 'target_changed', person.email, mail.subject, mail.body));
      }
    });
    try { deliver(emailIds); } catch (err) { console.error('Email delivery failed', err); }
    let note = '';
    if (record) {
      note = ` The ${changes.map((c) => c.field).join(' and ')} change was recorded`;
      note += recipients.length ? ` and ${recipients.map((p) => p.name).join(' and ')} ${recipients.length === 1 ? 'was' : 'were'} emailed.` : '.';
    }
    return note;
  }

  route('POST', /^\/key-results\/([\w-]+)$/, (ctx, [id]) => {
    const { kr, obj, cycle } = requireKeyResult(ctx, id);
    const payload = krPayload(ctx.body);
    const hasCheckIns = q.checkInCount(kr.id) > 0;
    const kv = R.validateKeyResult(payload, { people: q.people(), existing: kr, hasCheckIns, cycleStatus: cycle.status, reason: ctx.body.reason });
    if (kv.errors.length) return renderEditor(ctx, obj, { key: `kr:${kr.id}`, errors: kv.errors, values: { ...payload, reason: ctx.body.reason } }, 422);
    const note = saveKeyResult(ctx, kr, obj, cycle, kv.values, kv.changes, kv.reason);
    redirect(ctx, `/objectives/${obj.id}/edit`, `Key result "${kv.values.title}" saved.${note}`);
  });

  // ---------- Key result page (screen 4) ----------
  function loadKeyResult(id) {
    const kr = q.keyResult(id);
    if (!kr) throw new HttpError(404, 'That key result does not exist.');
    const obj = q.objective(kr.objective_id);
    const cycle = q.cycle(obj.cycle_id);
    return { kr, obj, cycle };
  }

  function keyResultViewModel(ctx, kr, obj, cycle) {
    const tz = ctx.settings.time_zone;
    const people = q.people();
    const peopleById = new Map(people.map((p) => [p.id, p]));
    const elapsed = E.cycleElapsed(cycle, ctx.today);
    const objectives = new Map(q.objectivesInCycle(cycle.id).map((o) => [o.id, o]));
    const ov = objectiveView(obj, cycle, elapsed, ctx, { people: peopleById, objectives });
    const view = ov.krs.find((k) => k.id === kr.id);
    const nameOf = (pid) => (peopleById.get(pid) ? peopleById.get(pid).name : 'Unknown');
    const team = obj.team_id ? q.team(obj.team_id) : null;
    const series = Chart.weeklySeries({ kr, cycle, checkIns: q.checkIns(kr.id), targetChanges: q.targetChanges(kr.id), today: ctx.today, tz });
    return {
      kr, obj, cycle, view, objectiveView: ov, team, elapsed, series,
      chartTodayDay: cycle.status === 'closed' || elapsed.before || elapsed.after ? null : elapsed.day,
      teamLeadName: team && team.lead_id ? nameOf(team.lead_id) : null,
      objectiveOwnerName: nameOf(obj.owner_id),
      checkIns: q.checkIns(kr.id).map((c) => ({
        ...c, byName: nameOf(c.by_id), atText: T.formatDateTime(new Date(c.at), tz),
        valueText: E.formatValue(c.value_x100, kr.metric, kr.unit), confidenceLabel: E.confidenceLabel(c.confidence),
      })),
      targetChanges: q.targetChanges(kr.id).map((tc) => ({ ...tc, sentence: N.changeSentence(tc, kr, nameOf(tc.by_id), tz) })),
      checkInRefusal: R.checkInRefusal(ctx.user, kr, obj, cycle, ctx.teams),
      canChangeTarget: cycle.status !== 'closed' && kr.metric !== 'milestone' && R.canChangeTarget(ctx.user, kr, obj, ctx.teams),
      canEditObjective: cycle.status !== 'closed' && R.canEditObjective(ctx.user, obj, ctx.teams),
    };
  }

  function renderKeyResultPage(ctx, kr, formState, status = 200) {
    const { obj, cycle } = loadKeyResult(kr.id);
    send(ctx, status, V.keyResultPage(ctx, { ...keyResultViewModel(ctx, q.keyResult(kr.id), obj, cycle), formState }));
  }

  route('GET', /^\/key-results\/([\w-]+)$/, (ctx, [id]) => {
    const { kr } = loadKeyResult(id);
    renderKeyResultPage(ctx, kr);
  });

  // Change start or target from the key result page (R5).
  route('POST', /^\/key-results\/([\w-]+)\/target$/, (ctx, [id]) => {
    const { kr, obj, cycle } = loadKeyResult(id);
    if (!R.canChangeTarget(ctx.user, kr, obj, ctx.teams)) {
      throw new HttpError(403, `You don't have permission to change the start or target of "${kr.title}". Its owner, the objective owner, the team lead or an admin can.`);
    }
    const closedErr = R.cycleWritableError(cycle);
    if (closedErr) throw new HttpError(409, closedErr);
    const form = { start: ctx.body.start, target: ctx.body.target, reason: ctx.body.reason };
    if (kr.metric === 'milestone') {
      return renderKeyResultPage(ctx, kr, { key: 'target', errors: ["A milestone always goes from not done to done, so its start and target can't be changed."], values: form }, 422);
    }
    const payload = { ...V.krToForm(kr), start: ctx.body.start, target: ctx.body.target };
    const kv = R.validateKeyResult(payload, { people: q.people(), existing: kr, hasCheckIns: true, cycleStatus: cycle.status, reason: ctx.body.reason });
    // The owner is not being changed here, so an inactive owner does not block a target change.
    const errors = kv.errors.filter((e) => e !== 'Choose a key result owner who is active.');
    if (!errors.length && !kv.changes.length) errors.push('Nothing changed: enter a new start or target value.');
    if (errors.length) return renderKeyResultPage(ctx, kr, { key: 'target', errors, values: form }, 422);
    const values = { ...kv.values, owner_id: kr.owner_id };
    const note = saveKeyResult(ctx, kr, obj, cycle, values, kv.changes, kv.reason);
    redirect(ctx, `/key-results/${kr.id}`, `Saved.${note}`);
  });

  // ---------- Check-ins (screens 2 and 3, R4) ----------
  function requireCheckIn(ctx, id) {
    const { kr, obj, cycle } = loadKeyResult(id);
    const refusal = R.checkInRefusal(ctx.user, kr, obj, cycle, ctx.teams);
    if (refusal) throw new HttpError(refusal.status, refusal.message);
    return { kr, obj, cycle };
  }

  /** What a candidate value would do: key result and objective progress and pace. */
  function checkInPreview(ctx, kr, obj, cycle, valueX100) {
    const p = progressWith(kr, cycle, ctx.today, { current_x100: valueX100 });
    const krs = q.keyResults(obj.id).map((k) => (k.id === kr.id ? { ...k, current_x100: valueX100 } : k));
    return { ...p, objectivePct: E.toPercent(E.objectiveProgress(krs)), valueText: E.formatValue(valueX100, kr.metric, kr.unit) };
  }

  function renderCheckInForm(ctx, kr, obj, cycle, { values, errors, preview } = {}, status = 200) {
    const vm = keyResultViewModel(ctx, kr, obj, cycle);
    const vals = values || {
      value: E.inputValue(kr.current_x100, kr.metric),
      done: kr.metric === 'milestone' ? (Number(kr.current_x100) >= 100 ? 'done' : 'not_done') : '',
      confidence: '', comment: '',
    };
    let pv = preview;
    if (!pv) {
      const parsed = R.validateCheckIn({ ...vals, confidence: 'on_track', comment: 'xxx' }, kr);
      pv = parsed.errors.length ? null : checkInPreview(ctx, kr, obj, cycle, parsed.values.value_x100);
    }
    send(ctx, status, V.checkInPage(ctx, { ...vm, values: vals, errors, preview: pv }));
  }

  route('GET', /^\/key-results\/([\w-]+)\/check-in$/, (ctx, [id]) => {
    const { kr, obj, cycle } = requireCheckIn(ctx, id);
    renderCheckInForm(ctx, kr, obj, cycle);
  });

  route('GET', /^\/key-results\/([\w-]+)\/preview$/, (ctx, [id]) => {
    const { kr, obj, cycle } = loadKeyResult(id);
    const sp = ctx.url.searchParams;
    const parsed = R.validateCheckIn({ value: sp.get('value'), done: sp.get('done'), confidence: 'on_track', comment: 'xxx' }, kr);
    const body = parsed.errors.length
      ? { ok: false, error: parsed.errors[0] }
      : { ok: true, ...checkInPreview(ctx, kr, obj, cycle, parsed.values.value_x100) };
    send(ctx, 200, JSON.stringify(body), { 'Content-Type': 'application/json; charset=utf-8' });
  });

  route('POST', /^\/key-results\/([\w-]+)\/check-ins$/, (ctx, [id]) => {
    const { kr, obj, cycle } = requireCheckIn(ctx, id);
    const b = ctx.body;
    const values = { value: b.value, done: b.done, confidence: b.confidence, comment: b.comment };
    const cv = R.validateCheckIn(b, kr);
    if (b.intent === 'preview') {
      const valueOnly = R.validateCheckIn({ ...b, confidence: 'on_track', comment: 'xxx' }, kr);
      return renderCheckInForm(ctx, kr, obj, cycle, {
        values, errors: valueOnly.errors.length ? valueOnly.errors : null,
        preview: valueOnly.errors.length ? null : checkInPreview(ctx, kr, obj, cycle, valueOnly.values.value_x100),
      });
    }
    if (cv.errors.length) return renderCheckInForm(ctx, kr, obj, cycle, { values, errors: cv.errors }, 422);
    const v = cv.values;
    const at = clock.now().toISOString();
    const ciId = newId('ci');
    transaction(db, () => {
      db.prepare('INSERT INTO check_in (id, key_result_id, at, by_id, value_x100, confidence, comment) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(ciId, kr.id, at, ctx.user.id, v.value_x100, v.confidence, v.comment);
      db.prepare('UPDATE key_result SET current_x100 = ?, confidence = ?, last_check_in_at = ? WHERE id = ?')
        .run(v.value_x100, v.confidence, at, kr.id);
      logEvent(ctx.user.id, 'check_in.created', {
        check_in_id: ciId, key_result_id: kr.id, value_x100: v.value_x100, confidence: v.confidence,
        before: { current_x100: kr.current_x100, confidence: kr.confidence, last_check_in_at: kr.last_check_in_at },
      });
    });
    const p = progressWith(q.keyResult(kr.id), cycle, ctx.today, {});
    const valueText = E.formatValue(v.value_x100, kr.metric, kr.unit);
    redirect(ctx, `/key-results/${kr.id}`, `Checked in "${kr.title}" at ${valueText}: ${p.pct}%, ${p.paceLabel}.`);
  });

  route('GET', /^\/check-ins$/, (ctx) => {
    const cycle = q.activeCycle();
    if (!cycle) return send(ctx, 200, V.myCheckInsPage(ctx, { cycle: null, items: [] }));
    const elapsed = E.cycleElapsed(cycle, ctx.today);
    const tz = ctx.settings.time_zone;
    const objectives = q.objectivesInCycle(cycle.id);
    const peopleById = new Map(q.people().map((p) => [p.id, p]));
    const teamById = new Map(ctx.teams.map((t) => [t.id, t]));
    const items = [];
    for (const o of objectives) {
      for (const k of q.keyResults(o.id)) {
        if (!R.canCheckIn(ctx.user, k, o, ctx.teams)) continue;
        let why;
        if (k.owner_id === ctx.user.id) why = 'You own this key result';
        else if (o.owner_id === ctx.user.id) why = 'You own the objective';
        else if (o.level === 'team' && R.leadsTeam(ctx.user, o.team_id, ctx.teams)) why = `You lead ${teamById.get(o.team_id).name}`;
        else why = 'You are an admin';
        const daysSince = k.last_check_in_at ? T.daysBetween(T.dateInTz(new Date(k.last_check_in_at), tz), ctx.today) : null;
        let flag = null;
        if (daysSince === null) flag = 'Never checked in';
        else if (daysSince >= 7) flag = `Not checked in for ${daysSince} days`;
        items.push({ view: krView(k, cycle, elapsed, peopleById, tz, ctx.today), objective: o, why, flag, sortKey: k.last_check_in_at || '' });
      }
    }
    // Oldest check-in first; never checked in comes first of all.
    items.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    send(ctx, 200, V.myCheckInsPage(ctx, { cycle, elapsed, items }));
  });

  // ---------- Outbox (screen 7, admin) ----------
  route('GET', /^\/outbox$/, (ctx) => {
    requireAdmin(ctx, 'see the outbox');
    const tz = ctx.settings.time_zone;
    const items = q.notifications().map((n) => ({ ...n, queuedText: n.queued_at ? T.formatDateTime(new Date(n.queued_at), tz) : '' }));
    send(ctx, 200, V.outboxPage(ctx, { items, providerConfigured: mailer.configured }));
  });

  route('POST', /^\/key-results\/([\w-]+)\/delete$/, (ctx, [id]) => {
    const { kr, obj } = requireKeyResult(ctx, id);
    const err = R.deleteKeyResultLimitError(q.keyResults(obj.id).length);
    if (err) return renderEditor(ctx, obj, { key: `kr:${kr.id}`, errors: [err] }, 409);
    transaction(db, () => {
      db.prepare('DELETE FROM key_result WHERE id = ?').run(kr.id);
      logEvent(ctx.user.id, 'key_result.deleted', { key_result: kr });
    });
    redirect(ctx, `/objectives/${obj.id}/edit`, `Key result "${kr.title}" deleted.`);
  });

  route('POST', /^\/key-results\/([\w-]+)\/move$/, (ctx, [id]) => {
    const { kr, obj } = requireKeyResult(ctx, id);
    const krs = q.keyResults(obj.id);
    const i = krs.findIndex((k) => k.id === kr.id);
    const j = ctx.body.direction === 'up' ? i - 1 : i + 1;
    if (j >= 0 && j < krs.length) {
      transaction(db, () => {
        const order = krs.map((k) => k.id);
        [order[i], order[j]] = [order[j], order[i]];
        const upd = db.prepare('UPDATE key_result SET position = ? WHERE id = ?');
        order.forEach((kid, idx) => upd.run(idx + 1, kid));
        logEvent(ctx.user.id, 'key_result.moved', { key_result_id: kr.id, objective_id: obj.id, order });
      });
    }
    redirect(ctx, `/objectives/${obj.id}/edit`, 'Order saved.');
  });

  // ---------- Hourly job: reminders (R8) and the Friday summary (R9) ----------
  // Each weekly slot is due from its time until the end of that day (company
  // time zone) and runs once per date: a "job.*_done" event records the date,
  // so running the job twice sends nothing more.
  function slotAlreadyRan(type, date) {
    return !!db.prepare("SELECT 1 AS x FROM event WHERE type = ? AND json_extract(data, '$.date') = ? LIMIT 1").get(type, date);
  }

  function cycleItems(cycle) {
    const out = [];
    for (const o of q.objectivesInCycle(cycle.id)) for (const k of q.keyResults(o.id)) out.push({ kr: k, objective: o });
    return out;
  }

  function cycleObjectives(cycle) {
    return q.objectivesInCycle(cycle.id).map((o) => ({ objective: o, krs: q.keyResults(o.id) }));
  }

  function runSlot(kind, now, settings, compose) {
    const tz = settings.time_zone;
    const day = kind === 'reminders' ? settings.reminder_day : settings.summary_day;
    const time = kind === 'reminders' ? settings.reminder_time : settings.summary_time;
    const slot = C.slotDue(now, tz, day, time);
    const out = { job: kind, schedule: `${day} ${time}`, due: slot.due, date: slot.date, alreadyRan: false, cycle: null, emails: [] };
    if (!slot.due) return { out, ids: [] };
    const ids = [];
    transaction(db, () => {
      if (slotAlreadyRan(`job.${kind}_done`, slot.date)) { out.alreadyRan = true; return; }
      const cycle = q.activeCycle();
      out.cycle = cycle ? cycle.name : null;
      if (cycle) {
        for (const m of compose(cycle, tz)) {
          ids.push(queueEmail(null, kind === 'reminders' ? 'reminder' : 'summary', m.person.email, m.subject, m.body));
          out.emails.push({ to: m.person.name, email: m.person.email, subject: m.subject });
        }
      }
      logEvent(null, `job.${kind}_done`, { date: slot.date, cycle_id: cycle ? cycle.id : null, notification_ids: ids });
    });
    return { out, ids };
  }

  async function runHourlyJob(trigger, actorId) {
    const now = clock.now();
    const settings = q.settings();
    const today = T.dateInTz(now, settings.time_zone);
    const reminders = runSlot('reminders', now, settings, (cycle, tz) => {
      const people = q.people();
      const plan = C.reminderPlan(cycleItems(cycle), {
        cycle, tz, today, peopleById: new Map(people.map((p) => [p.id, p])), teamsById: new Map(q.teams().map((t) => [t.id, t])),
      });
      return plan.map((e) => ({ person: e.person, ...N.reminderEmail({ recipient: e.person, cycle, items: e.items, appUrl }) }));
    });
    const summary = runSlot('summary', now, settings, (cycle, tz) => {
      const people = q.people();
      const facts = C.summaryFacts(cycle, cycleObjectives(cycle), { tz, today, peopleById: new Map(people.map((p) => [p.id, p])) });
      return C.summaryRecipients(people, q.teams()).map((p) => ({ person: p, ...N.summaryEmail({ recipient: p, cycle, facts, appUrl }) }));
    });
    try { deliver([...reminders.ids, ...summary.ids]); } catch (err) { console.error('Email delivery failed', err); }
    await flushEmails();
    const result = { ranAt: now.toISOString(), companyTime: T.formatDateTime(now, settings.time_zone), trigger, reminders: reminders.out, summary: summary.out };
    logEvent(actorId || null, 'job.hourly_ran', {
      trigger, reminders: { due: reminders.out.due, already_ran: reminders.out.alreadyRan, emails: reminders.out.emails.length },
      summary: { due: summary.out.due, already_ran: summary.out.alreadyRan, emails: summary.out.emails.length },
    });
    return result;
  }

  function jobResultText(r) {
    const part = (label, x) => {
      if (!x.due) return `${label}: not due (${x.schedule}).`;
      if (x.alreadyRan) return `${label}: already sent today, nothing more sent.`;
      if (!x.cycle) return `${label}: due, but there is no active cycle, so nothing was sent.`;
      if (!x.emails.length) return `${label}: due, nobody to email.`;
      return `${label}: ${x.emails.length} email${x.emails.length === 1 ? '' : 's'} to ${x.emails.map((e) => e.to).join(', ')}.`;
    };
    return `Hourly job ran at ${r.companyTime}. ${part('Reminders', r.reminders)} ${part('Summary', r.summary)} See the Outbox.`;
  }

  function sendJson(ctx, status, obj) {
    send(ctx, status, JSON.stringify(obj, null, 2), { 'Content-Type': 'application/json; charset=utf-8' });
  }

  function safeEqual(a, b) {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  }

  // Scheduler endpoint: call hourly with the CRON_SECRET header.
  route('POST', /^\/jobs\/hourly$/, async (ctx) => {
    if (!cronSecret) return sendJson(ctx, 403, { ok: false, error: 'The job endpoint is disabled because CRON_SECRET is not set on the server.' });
    const h = ctx.req.headers;
    const bearer = /^Bearer (.+)$/.exec(String(h.authorization || ''));
    const provided = h['x-cron-secret'] || (bearer ? bearer[1] : '');
    if (!provided || !safeEqual(provided, cronSecret)) {
      return sendJson(ctx, 403, { ok: false, error: 'Missing or wrong CRON_SECRET: send it in the X-Cron-Secret header.' });
    }
    const result = await runHourlyJob('cron', null);
    sendJson(ctx, 200, { ok: true, ...result, message: jobResultText(result) });
  }, { public: true });

  // "Run job now" (development only).
  route('POST', /^\/dev\/jobs\/hourly$/, async (ctx) => {
    const result = await runHourlyJob('dev_button', ctx.user && ctx.user.id);
    redirect(ctx, back(ctx), jobResultText(result));
  }, { public: true, devOnly: true });

  // Jump the clock to the next reminder or summary time (development only).
  route('POST', /^\/dev\/clock\/next$/, (ctx) => {
    const s = ctx.settings;
    const which = ctx.body.slot === 'summary' ? 'summary' : 'reminder';
    const target = which === 'summary'
      ? C.nextSlot(clock.now(), s.time_zone, s.summary_day, s.summary_time)
      : C.nextSlot(clock.now(), s.time_zone, s.reminder_day, s.reminder_time);
    clock.setOffset(target.getTime() - Date.now());
    logEvent(ctx.user && ctx.user.id, 'dev.clock_set', { to: target.toISOString(), slot: which });
    redirect(ctx, back(ctx), `Clock set to ${T.formatDateTime(target, s.time_zone)}, the next ${which} time. Press "Run hourly job now" to send what is due.`);
  }, { public: true, devOnly: true });

  // ---------- Cycles (screen 7, admin; section 7 and R7) ----------
  function requireCycle(ctx, id, what) {
    requireAdmin(ctx, what);
    const cycle = q.cycle(id);
    if (!cycle) throw new HttpError(404, 'That cycle does not exist.');
    return cycle;
  }

  function renderCycles(ctx, formState, status = 200) {
    const cycles = q.cycles();
    const tz = ctx.settings.time_zone;
    const latestClosed = C.mostRecentlyClosed(cycles);
    const latest = [...cycles].sort((a, b) => (a.ends_on < b.ends_on ? 1 : -1))[0] || null;
    const items = cycles.map((c) => {
      const objectives = q.objectivesInCycle(c.id);
      const krCount = objectives.reduce((n, o) => n + q.keyResults(o.id).length, 0);
      const by = c.closed_by ? q.person(c.closed_by) : null;
      return {
        ...c, objectiveCount: objectives.length, krCount, elapsed: E.cycleElapsed(c, ctx.today),
        closedText: c.closed_at ? `${T.formatDateTime(new Date(c.closed_at), tz)}${by ? ` by ${by.name}` : ''}` : null,
        canActivate: c.status === 'planning', canClose: c.status === 'active',
        canReopen: !!latestClosed && latestClosed.id === c.id,
      };
    });
    const suggestion = C.suggestNextCycle(latest, cycles, ctx.today);
    send(ctx, status, V.cyclesPage(ctx, { items, formState, suggestion }));
  }

  route('GET', /^\/cycles$/, (ctx) => { requireAdmin(ctx, 'manage cycles'); renderCycles(ctx); });

  route('POST', /^\/cycles$/, (ctx) => {
    requireAdmin(ctx, 'create cycles');
    const cv = C.validateCycle(ctx.body, q.cycles());
    if (cv.errors.length) return renderCycles(ctx, { key: 'new-cycle', errors: cv.errors, values: cv.values }, 422);
    const id = newId('cycle');
    transaction(db, () => {
      db.prepare("INSERT INTO cycle (id, name, starts_on, ends_on, status, closed_at, closed_by) VALUES (?, ?, ?, ?, 'planning', NULL, NULL)")
        .run(id, cv.values.name, cv.values.starts_on, cv.values.ends_on);
      logEvent(ctx.user.id, 'cycle.created', { cycle_id: id, ...cv.values });
    });
    redirect(ctx, '/cycles', `${cv.values.name} created in planning.`);
  });

  route('POST', /^\/cycles\/([\w-]+)\/activate$/, (ctx, [id]) => {
    const cycle = requireCycle(ctx, id, 'activate cycles');
    const refusal = C.activateRefusal(cycle, q.cycles());
    if (refusal) return renderCycles(ctx, { key: `cycle-${cycle.id}`, errors: [refusal] }, 409);
    transaction(db, () => {
      db.prepare("UPDATE cycle SET status = 'active' WHERE id = ?").run(cycle.id);
      logEvent(ctx.user.id, 'cycle.activated', { cycle_id: cycle.id });
    });
    redirect(ctx, '/cycles', `${cycle.name} is now active.`);
  });

  function closePlan(ctx, cycle) {
    const cycles = q.cycles();
    const next = C.nextCycleAfter(cycle, cycles);
    const scores = C.closingScores(cycleObjectives(cycle));
    const peopleById = new Map(q.people().map((p) => [p.id, p]));
    return {
      cycle, scores, peopleById, next,
      nextSuggestion: next ? null : C.suggestNextCycle(cycle, cycles, ctx.today),
    };
  }

  function renderClose(ctx, cycle, { errors, chosen } = {}, status = 200) {
    const plan = closePlan(ctx, cycle);
    send(ctx, status, V.closeCyclePage(ctx, { ...plan, errors, chosen: chosen || new Set(), formatScore: E.formatScore }));
  }

  route('GET', /^\/cycles\/([\w-]+)\/close$/, (ctx, [id]) => {
    const cycle = requireCycle(ctx, id, 'close cycles');
    const refusal = C.closeRefusal(cycle);
    if (refusal) throw new HttpError(409, refusal);
    renderClose(ctx, cycle);
  });

  /** Copy the chosen key results into the next cycle (R7). Runs inside the close transaction. */
  function carryForward(ctx, cycle, chosenKrs) {
    if (!chosenKrs.length) return { next: null, created: false, carried: [], skipped: [] };
    const cycles = q.cycles();
    let next = C.nextCycleAfter(cycle, cycles);
    let created = false;
    if (next && next.status === 'closed') throw new ValidationError([`Key results can't be carried forward into ${next.name} because it is closed.`]);
    if (!next) {
      const s = C.suggestNextCycle(cycle, cycles, ctx.today);
      const nid = newId('cycle');
      db.prepare("INSERT INTO cycle (id, name, starts_on, ends_on, status, closed_at, closed_by) VALUES (?, ?, ?, ?, 'planning', NULL, NULL)")
        .run(nid, s.name, s.starts_on, s.ends_on);
      logEvent(ctx.user.id, 'cycle.created', { cycle_id: nid, ...s, for_carry_forward_from: cycle.id });
      next = q.cycle(nid);
      created = true;
    }
    const peopleById = new Map(q.people().map((p) => [p.id, p]));
    const teamsById = new Map(ctx.teams.map((t) => [t.id, t]));
    const nextObjectives = q.objectivesInCycle(next.id);
    const copyOf = new Map();
    for (const o of nextObjectives) if (o.carried_from_id && !copyOf.has(o.carried_from_id)) copyOf.set(o.carried_from_id, o);
    // Group by objective; company objectives first so team copies can align to their copies.
    const groups = new Map();
    for (const { kr, objective } of chosenKrs) {
      if (!groups.has(objective.id)) groups.set(objective.id, { objective, krs: [] });
      groups.get(objective.id).krs.push(kr);
    }
    const ordered = [...groups.values()].sort((a, b) => (a.objective.level === b.objective.level ? 0 : a.objective.level === 'company' ? -1 : 1));
    const carried = [], skipped = [];
    for (const { objective: o, krs } of ordered) {
      let copy = copyOf.get(o.id);
      if (!copy) {
        const count = nextObjectives.filter((x) => x.level === o.level && (o.level === 'company' || x.team_id === o.team_id)).length;
        const team = o.team_id ? teamsById.get(o.team_id) : null;
        const limitErr = R.objectiveLimitError(count, o.level, team && team.name);
        if (limitErr) throw new ValidationError([`"${o.title}" can't be carried forward to ${next.name}: ${limitErr}`]);
        const ownerId = R.isActive(peopleById.get(o.owner_id)) ? o.owner_id : ctx.user.id;
        const alignedCopy = o.aligned_to_id ? copyOf.get(o.aligned_to_id) : null;
        const cid = newId('obj');
        db.prepare(`INSERT INTO objective (id, cycle_id, level, team_id, title, description, owner_id, aligned_to_id, final_score, carried_from_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`)
          .run(cid, next.id, o.level, o.team_id, o.title, o.description, ownerId, alignedCopy ? alignedCopy.id : null, o.id);
        copy = q.objective(cid);
        copyOf.set(o.id, copy);
        nextObjectives.push(copy);
        logEvent(ctx.user.id, 'objective.created', { objective_id: cid, cycle_id: next.id, carried_from_id: o.id, title: o.title, owner_id: ownerId, aligned_to_id: copy.aligned_to_id });
      }
      const existing = q.keyResults(copy.id);
      for (const kr of krs) {
        if (existing.some((k) => k.title === kr.title)) { skipped.push(kr.title); continue; }
        const limitErr = R.addKeyResultLimitError(existing.length);
        if (limitErr) throw new ValidationError([`"${kr.title}" can't be carried forward: in ${next.name}, "${copy.title}" already has 5 key results.`]);
        const v = C.carriedKeyResult(kr);
        const ownerId = R.isActive(peopleById.get(kr.owner_id)) ? kr.owner_id : copy.owner_id;
        const values = { title: kr.title, owner_id: ownerId, metric: kr.metric, unit: kr.unit, direction: kr.direction, start_x100: v.start_x100, target_x100: v.target_x100 };
        const position = existing.reduce((m, k) => Math.max(m, k.position), 0) + 1;
        const nid = insertKeyResult(copy.id, values, position);
        existing.push(q.keyResult(nid));
        logEvent(ctx.user.id, 'key_result.created', { key_result_id: nid, objective_id: copy.id, carried_from_key_result_id: kr.id, ...values });
        carried.push({ ...values, id: nid, from_id: kr.id });
      }
    }
    return { next, created, carried, skipped };
  }

  route('POST', /^\/cycles\/([\w-]+)\/close$/, (ctx, [id]) => {
    const cycle = requireCycle(ctx, id, 'close cycles');
    const refusal = C.closeRefusal(cycle);
    if (refusal) throw new HttpError(409, refusal);
    const plan = closePlan(ctx, cycle);
    const krIndex = new Map();
    for (const s of plan.scores) for (const k of s.krs) krIndex.set(k.kr.id, { ...k, objective: s.objective });
    const chosen = new Set(Object.keys(ctx.body).filter((k) => k.startsWith('carry_') && ctx.body[k]).map((k) => k.slice(6)));
    const errors = [];
    for (const krId of chosen) {
      const k = krIndex.get(krId);
      if (!k) errors.push('Only key results of this cycle can be carried forward.');
      else if (k.finalBp >= 10000) errors.push(`"${k.kr.title}" is at 100%, so it can't be carried forward.`);
    }
    if (errors.length) return renderClose(ctx, cycle, { errors: [...new Set(errors)], chosen }, 422);
    const at = clock.now().toISOString();
    const emailIds = [];
    let cf;
    try {
      transaction(db, () => {
        const updKr = db.prepare('UPDATE key_result SET final_progress_bp = ? WHERE id = ?');
        const updObj = db.prepare('UPDATE objective SET final_score = ? WHERE id = ?');
        for (const s of plan.scores) {
          for (const k of s.krs) updKr.run(k.finalBp, k.kr.id);
          updObj.run(s.finalScoreBp, s.objective.id);
        }
        db.prepare("UPDATE cycle SET status = 'closed', closed_at = ?, closed_by = ? WHERE id = ?").run(at, ctx.user.id, cycle.id);
        const chosenKrs = [...chosen].map((krId) => krIndex.get(krId));
        cf = carryForward(ctx, cycle, chosenKrs);
        logEvent(ctx.user.id, 'cycle.closed', {
          cycle_id: cycle.id,
          final_scores: plan.scores.map((s) => ({ objective_id: s.objective.id, final_score: s.finalScoreBp, key_results: s.krs.map((k) => ({ key_result_id: k.kr.id, final_progress_bp: k.finalBp })) })),
          carried_forward: cf.carried.map((c) => ({ from: c.from_id, to: c.id })), next_cycle_id: cf.next ? cf.next.id : null, next_cycle_created: cf.created,
        });
        const closedCycle = q.cycle(cycle.id);
        for (const person of q.people().filter((p) => R.isActive(p))) {
          const mail = N.cycleClosedEmail({
            recipient: person, cycle: closedCycle, scores: plan.scores, carried: cf.carried, nextCycle: cf.next,
            actorName: ctx.user.name, formatScore: E.formatScore, appUrl,
          });
          emailIds.push(queueEmail(ctx.user.id, 'cycle_closed', person.email, mail.subject, mail.body));
        }
      });
    } catch (err) {
      if (err instanceof ValidationError) return renderClose(ctx, cycle, { errors: err.errors, chosen }, 422);
      throw err;
    }
    try { deliver(emailIds); } catch (err) { console.error('Email delivery failed', err); }
    let msg = `${cycle.name} closed. Final scores are recorded and ${emailIds.length} people were emailed.`;
    if (cf.carried.length) {
      msg += ` Carried forward ${cf.carried.length} key result${cf.carried.length === 1 ? '' : 's'} to ${cf.next.name}${cf.created ? ' (created, in planning)' : ''}.`;
    }
    if (cf.skipped.length) msg += ` Already in ${cf.next.name}, not copied again: ${cf.skipped.join(', ')}.`;
    redirect(ctx, `/?cycle=${cycle.id}`, msg);
  });

  route('POST', /^\/cycles\/([\w-]+)\/reopen$/, (ctx, [id]) => {
    const cycle = requireCycle(ctx, id, 'reopen cycles');
    const refusal = C.reopenRefusal(cycle, q.cycles());
    if (refusal) return renderCycles(ctx, { key: `cycle-${cycle.id}`, errors: [refusal] }, 409);
    const rv = C.validateReopenReason(ctx.body.reason);
    if (rv.error) return renderCycles(ctx, { key: `cycle-${cycle.id}`, errors: [rv.error], values: { reason: ctx.body.reason } }, 422);
    transaction(db, () => {
      const objectives = q.objectivesInCycle(cycle.id);
      const cleared = objectives.map((o) => ({ objective_id: o.id, final_score: o.final_score, key_results: q.keyResults(o.id).map((k) => ({ key_result_id: k.id, final_progress_bp: k.final_progress_bp })) }));
      db.prepare('UPDATE key_result SET final_progress_bp = NULL WHERE objective_id IN (SELECT id FROM objective WHERE cycle_id = ?)').run(cycle.id);
      db.prepare('UPDATE objective SET final_score = NULL WHERE cycle_id = ?').run(cycle.id);
      db.prepare("UPDATE cycle SET status = 'active', closed_at = NULL, closed_by = NULL WHERE id = ?").run(cycle.id);
      logEvent(ctx.user.id, 'cycle.reopened', { cycle_id: cycle.id, reason: rv.reason, was_closed_at: cycle.closed_at, was_closed_by: cycle.closed_by, cleared });
    });
    redirect(ctx, `/?cycle=${cycle.id}`, `${cycle.name} reopened: it is active again and its final scores were cleared.`);
  });

  // People and teams (screen 7, admin).
  function requireAdmin(ctx, what) {
    if (!R.isAdmin(ctx.user)) throw new HttpError(403, `Only an admin can ${what}.`);
  }

  function renderPeople(ctx, formState, status = 200) {
    const people = q.people();
    const teams = q.teams();
    const byId = new Map(people.map((p) => [p.id, p]));
    const teamById = new Map(teams.map((t) => [t.id, t]));
    send(ctx, status, V.peoplePage(ctx, {
      formState, allPeople: people,
      people: people.map((p) => ({
        ...p, active: Number(p.active) === 1,
        teamName: p.team_id && teamById.get(p.team_id) ? teamById.get(p.team_id).name : null,
        roleText: p.role === 'admin' ? 'Admin' : teams.some((t) => t.lead_id === p.id) ? 'Member (team lead)' : 'Member',
      })),
      teams: teams.map((t) => ({
        ...t,
        leadName: t.lead_id && byId.get(t.lead_id) ? byId.get(t.lead_id).name + (byId.get(t.lead_id).active ? '' : ' (inactive)') : null,
        memberNames: people.filter((p) => p.team_id === t.id).map((p) => p.name + (p.active ? '' : ' (inactive)')),
      })),
    }));
  }

  route('GET', /^\/people$/, (ctx) => { requireAdmin(ctx, 'manage people and teams'); renderPeople(ctx); });

  function activeAdminCount() { return db.prepare("SELECT COUNT(*) AS n FROM person WHERE role = 'admin' AND active = 1").get().n; }

  function savePerson(ctx, existing) {
    const key = existing ? `person-${existing.id}` : 'new-person';
    const b = ctx.body;
    const taken = q.personByEmail(b.email);
    const pv = R.validatePerson(b, { existing, emailTakenBy: taken ? taken.id : null, teamIds: q.teams().map((t) => t.id) });
    if (existing && existing.role === 'admin' && pv.values.role !== 'admin' && Number(existing.active) === 1 && activeAdminCount() <= 1) {
      pv.errors.push('There must always be at least one active admin.');
    }
    if (pv.errors.length) return renderPeople(ctx, { key, errors: pv.errors, values: pv.values }, 422);
    const v = pv.values;
    transaction(db, () => {
      if (existing) {
        db.prepare('UPDATE person SET name = ?, email = ?, role = ?, team_id = ? WHERE id = ?').run(v.name, v.email, v.role, v.team_id, existing.id);
        logEvent(ctx.user.id, 'person.updated', { person_id: existing.id, before: pick(existing, v), after: v });
      } else {
        const id = newId('person');
        db.prepare('INSERT INTO person (id, name, email, role, team_id, active) VALUES (?, ?, ?, ?, ?, 1)').run(id, v.name, v.email, v.role, v.team_id);
        logEvent(ctx.user.id, 'person.created', { person_id: id, ...v });
      }
    });
    redirect(ctx, '/people', existing ? `${v.name} saved.` : `${v.name} added.`);
  }

  route('POST', /^\/people$/, (ctx) => { requireAdmin(ctx, 'add people'); savePerson(ctx, null); });
  route('POST', /^\/people\/([\w-]+)$/, (ctx, [id]) => {
    requireAdmin(ctx, 'edit people');
    const p = q.person(id);
    if (!p) throw new HttpError(404, 'That person does not exist.');
    savePerson(ctx, p);
  });
  route('POST', /^\/people\/([\w-]+)\/(deactivate|reactivate)$/, (ctx, [id, action]) => {
    requireAdmin(ctx, `${action} people`);
    const p = q.person(id);
    if (!p) throw new HttpError(404, 'That person does not exist.');
    const active = action === 'reactivate' ? 1 : 0;
    if (!active) {
      if (p.id === ctx.user.id) return renderPeople(ctx, { key: `person-${p.id}`, errors: ["You can't deactivate yourself."], values: p }, 409);
      if (p.role === 'admin' && activeAdminCount() <= 1) return renderPeople(ctx, { key: `person-${p.id}`, errors: ['There must always be at least one active admin.'], values: p }, 409);
    }
    transaction(db, () => {
      db.prepare('UPDATE person SET active = ? WHERE id = ?').run(active, p.id);
      logEvent(ctx.user.id, active ? 'person.reactivated' : 'person.deactivated', { person_id: p.id });
    });
    redirect(ctx, '/people', `${p.name} ${active ? 'reactivated' : 'deactivated'}.`);
  });

  function saveTeam(ctx, existing) {
    const key = existing ? `team-${existing.id}` : 'new-team';
    const name = String(ctx.body.name || '').trim();
    const taken = db.prepare('SELECT id FROM team WHERE name = ? COLLATE NOCASE').get(name);
    const tv = R.validateTeam(ctx.body, { existing, nameTakenBy: taken ? taken.id : null, people: q.people() });
    if (existing && tv.values.lead_id && tv.values.lead_id === existing.lead_id) {
      tv.errors = tv.errors.filter((e) => !e.startsWith('Choose a team lead')); // keeping an inactive lead is allowed
    }
    if (tv.errors.length) return renderPeople(ctx, { key, errors: tv.errors, values: { ...(existing || {}), ...tv.values } }, 422);
    const v = tv.values;
    transaction(db, () => {
      if (existing) {
        db.prepare('UPDATE team SET name = ?, lead_id = ? WHERE id = ?').run(v.name, v.lead_id, existing.id);
        logEvent(ctx.user.id, 'team.updated', { team_id: existing.id, before: pick(existing, v), after: v });
      } else {
        const id = newId('team');
        db.prepare('INSERT INTO team (id, name, lead_id) VALUES (?, ?, ?)').run(id, v.name, v.lead_id);
        logEvent(ctx.user.id, 'team.created', { team_id: id, ...v });
      }
    });
    redirect(ctx, '/people', existing ? `Team ${v.name} saved.` : `Team ${v.name} added.`);
  }

  route('POST', /^\/teams$/, (ctx) => { requireAdmin(ctx, 'add teams'); saveTeam(ctx, null); });
  route('POST', /^\/teams\/([\w-]+)$/, (ctx, [id]) => {
    requireAdmin(ctx, 'edit teams');
    const t = q.team(id);
    if (!t) throw new HttpError(404, 'That team does not exist.');
    saveTeam(ctx, t);
  });
  route('POST', /^\/teams\/([\w-]+)\/delete$/, (ctx, [id]) => {
    requireAdmin(ctx, 'delete teams');
    const t = q.team(id);
    if (!t) throw new HttpError(404, 'That team does not exist.');
    const members = db.prepare('SELECT COUNT(*) AS n FROM person WHERE team_id = ?').get(t.id).n;
    const objectives = db.prepare('SELECT COUNT(*) AS n FROM objective WHERE team_id = ?').get(t.id).n;
    if (members || objectives) {
      return renderPeople(ctx, { key: `team-${t.id}`, errors: [`${t.name} can't be deleted: it has ${members} ${members === 1 ? 'person' : 'people'} and ${objectives} objective${objectives === 1 ? '' : 's'}.`], values: t }, 409);
    }
    transaction(db, () => {
      db.prepare('DELETE FROM team WHERE id = ?').run(t.id);
      logEvent(ctx.user.id, 'team.deleted', { team: t });
    });
    redirect(ctx, '/people', `Team ${t.name} deleted.`);
  });

  // Settings (screen 7, admin).
  route('GET', /^\/settings$/, (ctx) => {
    requireAdmin(ctx, 'change settings');
    send(ctx, 200, V.settingsPage(ctx, { values: ctx.settings }));
  });
  route('POST', /^\/settings$/, (ctx) => {
    requireAdmin(ctx, 'change settings');
    const sv = R.validateSettings(ctx.body, { isValidTimeZone: T.isValidTimeZone, weekdays: T.WEEKDAYS });
    if (sv.errors.length) return send(ctx, 422, V.settingsPage(ctx, { values: sv.values, errors: sv.errors }));
    const v = sv.values;
    transaction(db, () => {
      db.prepare(`UPDATE settings SET company_name = ?, time_zone = ?, reminder_day = ?, reminder_time = ?, summary_day = ?, summary_time = ? WHERE id = 'settings'`)
        .run(v.company_name, v.time_zone, v.reminder_day, v.reminder_time, v.summary_day, v.summary_time);
      logEvent(ctx.user.id, 'settings.updated', { before: pick(ctx.settings, v), after: v });
    });
    redirect(ctx, '/settings', 'Settings saved.');
  });

  // Development tools (only when DEV=1).
  const back = (ctx) => {
    const ref = ctx.req.headers.referer;
    try {
      const u = new URL(ref);
      if (u.host === ctx.req.headers.host) return u.pathname + u.search;
    } catch { /* ignore */ }
    return '/';
  };
  route('POST', /^\/dev\/sign-in-as$/, (ctx) => {
    const p = q.person(ctx.body.person_id);
    if (!p || !R.isActive(p)) throw new HttpError(400, 'Choose an active person.');
    ctx.setCookies = [sessionCookie(p.id)];
    logEvent(p.id, 'person.signed_in', { method: 'dev_switcher' });
    redirect(ctx, back(ctx).startsWith('/signin') ? '/' : back(ctx), `Signed in as ${p.name}.`);
  }, { public: true, devOnly: true });

  route('POST', /^\/dev\/clock\/forward$/, (ctx) => {
    const days = Number(ctx.body.days || 0), hours = Number(ctx.body.hours || 0);
    if (!Number.isInteger(days) || !Number.isInteger(hours) || days < 0 || hours < 0 || days > 400 || hours > 1000) {
      throw new HttpError(400, 'Days and hours must be whole numbers of zero or more.');
    }
    clock.setOffset(clock.offsetMs() + (days * 24 + hours) * 3600000);
    logEvent(ctx.user && ctx.user.id, 'dev.clock_moved', { days, hours, offset_ms: clock.offsetMs() });
    redirect(ctx, back(ctx), `Clock moved forward ${days} day${days === 1 ? '' : 's'} and ${hours} hour${hours === 1 ? '' : 's'}.`);
  }, { public: true, devOnly: true });

  route('POST', /^\/dev\/clock\/set$/, (ctx) => {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(String(ctx.body.datetime || ''));
    if (!m || !T.isValidDateStr(m[1])) throw new HttpError(400, 'Enter a date and time.');
    const target = T.zonedToUtc(m[1], m[2], ctx.settings.time_zone);
    clock.setOffset(target.getTime() - Date.now());
    logEvent(ctx.user && ctx.user.id, 'dev.clock_set', { to: target.toISOString() });
    redirect(ctx, back(ctx), `Clock set to ${T.formatDateTime(target, ctx.settings.time_zone)}.`);
  }, { public: true, devOnly: true });

  route('POST', /^\/dev\/clock\/reset$/, (ctx) => {
    clock.setOffset(0);
    logEvent(ctx.user && ctx.user.id, 'dev.clock_reset', {});
    redirect(ctx, back(ctx), 'Clock reset to real time.');
  }, { public: true, devOnly: true });

  route('POST', /^\/dev\/reset$/, (ctx) => {
    clock.setOffset(0);
    loadSeed(db, clock.now());
    redirect(ctx, '/', 'Seed data loaded and clock reset to real time. Today is day 15 of Q4 2026.');
  }, { public: true, devOnly: true });

  // ---------- request handling ----------
  function parseCookies(header) {
    const out = {};
    for (const part of String(header || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) {
        try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore bad cookie */ }
      }
    }
    return out;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > 1e6) { reject(new HttpError(413, 'Request too large.')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const type = String(req.headers['content-type'] || '');
        try {
          if (type.includes('application/json')) {
            const obj = text ? JSON.parse(text) : {};
            const out = {};
            for (const [k, v] of Object.entries(obj)) out[k] = v === null || v === undefined ? '' : String(v);
            resolve(out);
          } else {
            resolve(Object.fromEntries(new URLSearchParams(text)));
          }
        } catch { reject(new HttpError(400, 'The request body could not be read.')); }
      });
      req.on('error', reject);
    });
  }

  function devInfo(settings) {
    const now = clock.now();
    const off = clock.offsetMs();
    const hours = Math.round(off / 3600000);
    const offsetText = off === 0 ? 'real time' : `${hours >= 0 ? '+' : '-'}${Math.floor(Math.abs(hours) / 24)} days ${Math.abs(hours) % 24} hours from real time`;
    const teams = q.teams();
    return {
      people: q.people().filter((p) => R.isActive(p)).map((p) => {
        const led = teams.filter((t) => t.lead_id === p.id).map((t) => t.name);
        const team = teams.find((t) => t.id === p.team_id);
        const label = p.role === 'admin' ? 'Admin' : led.length ? `${led.join(', ')} lead` : team ? `${team.name} member` : 'Member';
        return { id: p.id, name: p.name, label };
      }),
      clockText: `${T.formatDateTime(now, settings.time_zone)} (${settings.time_zone})`,
      clockInput: `${T.dateInTz(now, settings.time_zone)}T${T.timeInTz(now, settings.time_zone)}`,
      offsetText,
      nextReminderText: T.formatDateTime(C.nextSlot(now, settings.time_zone, settings.reminder_day, settings.reminder_time), settings.time_zone),
      nextSummaryText: T.formatDateTime(C.nextSlot(now, settings.time_zone, settings.summary_day, settings.summary_time), settings.time_zone),
      cronConfigured: !!cronSecret,
    };
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const ctx = { req, res, url, method: req.method, body: {}, setCookies: [] };
    try {
      const cookies = parseCookies(req.headers.cookie);
      ctx.settings = q.settings();
      ctx.dev = dev;
      ctx.now = clock.now();
      ctx.today = T.dateInTz(ctx.now, ctx.settings.time_zone);
      ctx.teams = q.teams();
      ctx.flash = cookies.okr_flash || null;
      const sessionId = readSession(cookies);
      const person = sessionId ? q.person(sessionId) : null;
      ctx.user = person && R.isActive(person) ? person : null;
      ctx.signedInButInactive = !!person && !ctx.user;
      ctx.userLeads = ctx.user ? ctx.teams.filter((t) => t.lead_id === ctx.user.id).map((t) => t.id) : [];
      if (dev) ctx.devInfo = devInfo(ctx.settings);

      const method = req.method === 'HEAD' ? 'GET' : req.method;
      let matched = null, params = [], pathMatched = false;
      for (const r of routes) {
        const m = r.pattern.exec(url.pathname);
        if (!m) continue;
        if (r.devOnly && !dev) continue;
        pathMatched = true;
        if (r.method !== method) continue;
        matched = r; params = m.slice(1); break;
      }
      if (!matched) {
        if (pathMatched) return refuse(ctx, 405, 'That method is not allowed here.', 'Not allowed');
        return refuse(ctx, 404, 'That page does not exist.');
      }
      if (method === 'POST') ctx.body = await readBody(req);
      if (!matched.public && !ctx.user) {
        if (method === 'GET') return redirect(ctx, '/signin');
        if (ctx.signedInButInactive) throw new HttpError(403, 'Ask an admin to add you.');
        throw new HttpError(403, 'Sign in first.');
      }
      await matched.handler(ctx, params);
    } catch (err) {
      if (res.headersSent) { res.end(); return; }
      if (err instanceof HttpError) return refuse(ctx, err.status, err.message);
      console.error(err);
      try { refuse(ctx, 500, 'Something went wrong. The error has been logged.', 'Error'); } catch { res.writeHead(500); res.end('Error'); }
    }
  }

  const server = http.createServer((req, res) => { handle(req, res); });
  return { server, db, clock, handle, flushEmails, runHourlyJob };
}

function pick(obj, shape) {
  const out = {};
  for (const k of Object.keys(shape)) out[k] = obj[k];
  return out;
}

module.exports = { createApp, HttpError, ValidationError };
