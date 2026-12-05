'use strict';
// HTTP server (node:http). JSON API under /api, server-rendered pages
// elsewhere. Development toolbar routes (/api/dev/*) exist only when
// NODE_ENV is not "production"; in production they answer 404 like any
// unknown route, and the toolbar is never rendered.

const http = require('node:http');
const path = require('node:path');
const { openDatabase } = require('./db');
const { AppError, createContext, setClockLocal, advanceClock, clockState } = require('./context');
const auth = require('./auth');
const admin = require('./admin');
const seed = require('./seed');
const views = require('./views');
const viewsPlanning = require('./views-planning');
const planner = require('./planner');
const bookings = require('./bookings');
const timeoff = require('./timeoff');
const projects = require('./projects');
const whohastime = require('./whohastime');
const viewsProjects = require('./views-projects');
const dates = require('./dates');
const notify = require('./notify');
const exporter = require('./export');
const viewsOps = require('./views-ops');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) {
        reject(new AppError(413, 'That request is too large.'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        const data = JSON.parse(text);
        resolve(data && typeof data === 'object' ? data : {});
      } catch {
        reject(new AppError(400, 'Send a JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(body);
}

function sendHtml(res, status, html, headers = {}) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(html);
}

function redirect(res, location, headers = {}) {
  res.writeHead(303, { location, ...headers });
  res.end();
}

function sessionCookie(ctx, token) {
  const secure = ctx.production ? '; Secure' : '';
  return `${auth.COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

function clearCookie() {
  return `${auth.COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function createApp(options = {}) {
  const production = options.production ?? process.env.NODE_ENV === 'production';
  const dbPath = options.dbPath ?? process.env.DATABASE_PATH ?? path.join(__dirname, '..', 'data', 'capacity-planner.db');
  const db = openDatabase(dbPath);
  const ctx = createContext({
    db,
    production,
    timeZone: options.timeZone ?? process.env.TEAM_TIME_ZONE ?? 'America/New_York',
    emailDomain: options.emailDomain ?? process.env.COMPANY_EMAIL_DOMAIN ?? 'larkspur.example',
    // No email provider is configured in this build: notifications are marked "logged".
    // Pass options.emailProvider ({ send(message) }, sync or async) to send real email.
    emailProvider: options.emailProvider ?? null,
  });
  ctx.notificationLog =
    options.notificationLog ??
    ((m) => console.log(`[email logged] to ${m.to} · ${m.kind} · ${m.subject}`));
  const configuredProvider = ctx.emailProvider;

  /** Development: switch the sender ("log": none configured, "fail": every send fails, "send": a test sender that succeeds). */
  function emailMode() {
    if (!ctx.emailProvider) return 'log';
    if (ctx.emailProvider === configuredProvider) return 'configured';
    return ctx.emailProvider.name || 'configured';
  }
  function setEmailMode(mode) {
    if (mode === 'log') ctx.emailProvider = null;
    else if (mode === 'fail') ctx.emailProvider = notify.failingProvider();
    else if (mode === 'send') ctx.emailProvider = notify.recordingProvider();
    else if (mode === 'configured' && configuredProvider) ctx.emailProvider = configuredProvider;
    else throw new AppError(400, 'Pick an email mode: log, fail or send.');
  }

  // Development starts with the seed data if the database is empty.
  if (!production && seed.isEmpty(db)) seed.loadSeed(ctx);

  // ---------------------------------------------------------------- API
  // Each handler: ({ req, body, session, params, url }) -> data (or throws AppError)
  const api = [];
  const route = (method, pattern, handler, opts = {}) => api.push({ method, pattern, handler, ...opts });

  route('GET', '/api/me', ({ session }) => {
    const person = auth.requireSignedIn(session);
    return { person: admin.getPerson(ctx, person.id), today: ctx.today(), current_week: ctx.currentWeek() };
  });

  route('POST', '/api/sign-out', ({ token }) => {
    auth.endSession(ctx, token);
    return { ok: true, _headers: { 'set-cookie': clearCookie() } };
  });

  // Production Google sign-in is a stub in this build: it refuses.
  route('POST', '/auth/google', () => {
    throw new AppError(501, "Google sign-in isn't set up yet.");
  });

  // Development toolbar
  if (!production) {
    route('GET', '/api/dev/people', () =>
      admin.listPeople(ctx).map((p) => ({ id: p.id, name: p.name, email: p.email, role: p.role, active: p.active }))
    );
    route('POST', '/api/dev/sign-in-as', ({ body, token }) => {
      auth.endSession(ctx, token);
      try {
        const { person, token: newToken } = auth.devSignInAs(ctx, body);
        return { person: admin.getPerson(ctx, person.id), _headers: { 'set-cookie': sessionCookie(ctx, newToken) } };
      } catch (err) {
        err.headers = { 'set-cookie': clearCookie() };
        throw err;
      }
    });
    route('GET', '/api/dev/clock', () => clockState(ctx));
    route('POST', '/api/dev/clock', ({ body }) => {
      let date = body.date;
      let time = body.time;
      if (typeof body.local === 'string') {
        const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?$/.exec(body.local.trim());
        if (!m) throw new AppError(400, 'Enter a real date.');
        date = m[1];
        time = m[2];
      }
      if (time === undefined || time === '') time = '09:00';
      setClockLocal(ctx, date, time);
      return clockState(ctx);
    });
    route('POST', '/api/dev/clock/advance', ({ body }) => {
      const days = Number(body.days);
      if (!Number.isInteger(days) || days < 1 || days > 366) throw new AppError(400, 'Move the clock by 1 to 366 days.');
      advanceClock(ctx, days);
      return clockState(ctx);
    });
    route('POST', '/api/dev/reset', () => {
      seed.loadSeed(ctx);
      ctx.emailProvider = configuredProvider;
      return clockState(ctx);
    });
    route('GET', '/api/dev/email', () => ({ mode: emailMode() }));
    route('POST', '/api/dev/email', ({ body }) => {
      setEmailMode(body.mode);
      return { mode: emailMode() };
    });
  }

  // Admin → People
  route('GET', '/api/admin/people', ({ session }) => {
    auth.requireAdmin(session);
    return admin.listPeople(ctx);
  });
  route('POST', '/api/admin/people', ({ session, body }) => admin.createPerson(ctx, auth.requireAdmin(session), body), { status: 201 });
  route('GET', '/api/admin/people/:id', ({ session, params }) => {
    auth.requireAdmin(session);
    const p = admin.getPerson(ctx, params.id);
    if (!p) throw new AppError(404, admin.MSG.personGone);
    return p;
  });
  const updatePerson = ({ session, body, params }) => admin.updatePerson(ctx, auth.requireAdmin(session), params.id, body);
  route('PATCH', '/api/admin/people/:id', updatePerson);
  route('PUT', '/api/admin/people/:id', updatePerson);
  route('POST', '/api/admin/people/:id/deactivate', ({ session, params }) => admin.deactivatePerson(ctx, auth.requireAdmin(session), params.id));
  route('POST', '/api/admin/people/:id/reactivate', ({ session, params }) => admin.reactivatePerson(ctx, auth.requireAdmin(session), params.id));

  // Admin → Skills
  route('GET', '/api/admin/skills', ({ session }) => {
    auth.requireAdmin(session);
    return admin.listSkills(ctx);
  });
  route('POST', '/api/admin/skills', ({ session, body }) => admin.createSkill(ctx, auth.requireAdmin(session), body), { status: 201 });
  const renameSkill = ({ session, body, params }) => admin.renameSkill(ctx, auth.requireAdmin(session), params.id, body);
  route('PATCH', '/api/admin/skills/:id', renameSkill);
  route('PUT', '/api/admin/skills/:id', renameSkill);
  route('GET', '/api/admin/skills/:id/delete-question', ({ session, params }) => {
    auth.requireAdmin(session);
    return admin.skillDeleteQuestion(ctx, params.id);
  });
  route('DELETE', '/api/admin/skills/:id', ({ session, params }) => admin.deleteSkill(ctx, auth.requireAdmin(session), params.id));

  // Admin → Holidays
  route('GET', '/api/admin/holidays', ({ session, url }) => {
    auth.requireAdmin(session);
    const year = url.searchParams.get('year');
    return admin.listHolidays(ctx, year && /^\d{4}$/.test(year) ? year : null);
  });
  route('POST', '/api/admin/holidays', ({ session, body }) => admin.createHoliday(ctx, auth.requireAdmin(session), body), { status: 201 });
  route('DELETE', '/api/admin/holidays/:id', ({ session, params }) => admin.deleteHoliday(ctx, auth.requireAdmin(session), params.id));

  // Admin → Outbox (Phase 4)
  route('GET', '/api/admin/outbox', ({ session }) => {
    auth.requireAdmin(session);
    return notify.listOutbox(ctx);
  });
  route('GET', '/api/admin/outbox/:id', ({ session, params }) => {
    auth.requireAdmin(session);
    const n = notify.getNotification(ctx, params.id);
    if (!n) throw new AppError(404, 'This notification no longer exists.');
    return n;
  });
  route('POST', '/api/admin/outbox/retry-failed', ({ session }) => {
    auth.requireAdmin(session);
    return notify.retryFailed(ctx);
  });

  // Export (Phase 4): planners and admins. CSV files come from GET endpoints as attachments.
  route('GET', '/api/export/check', ({ session, url }) => {
    auth.requirePlanner(session);
    return exporter.check(ctx, url.searchParams.get('first_week'), url.searchParams.get('last_week'));
  });
  route('GET', '/api/export/weekly-load.csv', ({ session, url }) => {
    auth.requirePlanner(session);
    return { _csv: exporter.weeklyLoadCsv(ctx, url.searchParams.get('first_week'), url.searchParams.get('last_week')) };
  });
  route('GET', '/api/export/bookings.csv', ({ session, url }) => {
    auth.requirePlanner(session);
    return { _csv: exporter.bookingsCsv(ctx, url.searchParams.get('first_week'), url.searchParams.get('last_week')) };
  });

  // ---------------------------------------------------- Schedule (Phase 2)

  /** A skill by id or by name (ignoring case); null for "Any skill". */
  function resolveSkill(value) {
    if (!value) return null;
    const v = String(value);
    return (
      ctx.db.prepare('SELECT id, name FROM skill WHERE id = ?').get(v) ||
      ctx.db.prepare('SELECT id, name FROM skill WHERE name = ? COLLATE NOCASE').get(v.trim()) ||
      null
    );
  }

  /** R2 for a week given by a request: a real date that is a Monday. */
  function requireWeek(value) {
    const v = typeof value === 'string' ? value.trim() : '';
    if (!dates.isRealDate(v)) throw new AppError(400, 'Enter a real date.');
    if (!dates.isMonday(v)) throw new AppError(400, 'Weeks start on a Monday.');
    return v;
  }

  route('GET', '/api/schedule', ({ session, url }) => {
    auth.requireSignedIn(session);
    const start = url.searchParams.get('start') ? requireWeek(url.searchParams.get('start')) : null;
    const skillParam = url.searchParams.get('skill');
    const skill = resolveSkill(skillParam);
    if (skillParam && !skill) throw new AppError(404, 'There is no such skill.');
    return planner.schedule(ctx, { start, skillId: skill ? skill.id : null });
  });

  route('GET', '/api/week-detail', ({ session, url }) => {
    auth.requireSignedIn(session);
    const week = requireWeek(url.searchParams.get('week'));
    const detail = planner.weekDetail(ctx, String(url.searchParams.get('person_id') || ''), week);
    if (!detail) throw new AppError(404, 'This person no longer exists. Reload to see the latest.');
    return detail;
  });

  // Bookings: reads for everyone signed in; every change is planners only (R1).
  route('GET', '/api/booking-options', ({ session }) => {
    auth.requirePlanner(session);
    return bookings.formOptions(ctx);
  });
  route('POST', '/api/bookings/preview', ({ session, body }) => bookings.preview(ctx, auth.requirePlanner(session), body));
  route('POST', '/api/bookings', ({ session, body }) => bookings.createBooking(ctx, auth.requirePlanner(session), body), { status: 201 });
  route('GET', '/api/bookings/:id', ({ session, params }) => {
    auth.requireSignedIn(session);
    const b = bookings.presentBooking(ctx, params.id);
    if (!b) throw new AppError(404, bookings.MSG.alreadyDeleted);
    return b;
  });
  const updateBooking = ({ session, body, params }) => bookings.updateBooking(ctx, auth.requirePlanner(session), params.id, body);
  route('PATCH', '/api/bookings/:id', updateBooking);
  route('PUT', '/api/bookings/:id', updateBooking);
  route('DELETE', '/api/bookings/:id', ({ session, params }) => bookings.deleteBooking(ctx, auth.requirePlanner(session), params.id));

  // Time off (R7)
  route('GET', '/api/time-off', ({ session }) => timeoff.listTimeOff(ctx, auth.requireSignedIn(session)));
  route('POST', '/api/time-off', ({ session, body }) => timeoff.createTimeOff(ctx, auth.requireSignedIn(session), body), { status: 201 });
  route('DELETE', '/api/time-off/:id', ({ session, params }) => timeoff.deleteTimeOff(ctx, auth.requireSignedIn(session), params.id));

  // ------------------------------------------- Projects and Who has time (Phase 3)
  // Reads for everyone signed in; every change is planners only (R1).
  route('GET', '/api/projects', ({ session }) => {
    auth.requireSignedIn(session);
    return projects.listProjects(ctx);
  });
  route('POST', '/api/projects', ({ session, body }) => projects.createProject(ctx, auth.requirePlanner(session), body), { status: 201 });
  route('GET', '/api/projects/:id', ({ session, params }) => {
    auth.requireSignedIn(session);
    const p = projects.getProject(ctx, params.id);
    if (!p) throw new AppError(404, projects.MSG.projectGone);
    return p;
  });
  const updateProject = ({ session, body, params }) => projects.updateProject(ctx, auth.requirePlanner(session), params.id, body);
  route('PATCH', '/api/projects/:id', updateProject);
  route('PUT', '/api/projects/:id', updateProject);
  route('POST', '/api/projects/:id/confirm', ({ session, params }) => projects.changeStatus(ctx, auth.requirePlanner(session), params.id, 'confirm'));
  route('POST', '/api/projects/:id/mark-lost', ({ session, params }) => projects.changeStatus(ctx, auth.requirePlanner(session), params.id, 'mark_lost'));
  route('POST', '/api/projects/:id/close', ({ session, params }) => projects.changeStatus(ctx, auth.requirePlanner(session), params.id, 'close'));
  route('POST', '/api/projects/:id/phases', ({ session, body, params }) => projects.addPhase(ctx, auth.requirePlanner(session), params.id, body), { status: 201 });
  const updatePhase = ({ session, body, params }) => projects.updatePhase(ctx, auth.requirePlanner(session), params.id, body);
  route('PATCH', '/api/phases/:id', updatePhase);
  route('PUT', '/api/phases/:id', updatePhase);
  route('DELETE', '/api/phases/:id', ({ session, params }) => projects.deletePhase(ctx, auth.requirePlanner(session), params.id));

  route('GET', '/api/who-has-time', ({ session, url }) => {
    auth.requireSignedIn(session);
    const q = url.searchParams;
    return whohastime.search(ctx, {
      skill: q.get('skill'),
      first_week: q.get('first_week'),
      last_week: q.get('last_week'),
      count_tentative: q.get('count_tentative'),
    });
  });

  function matchRoute(method, pathname) {
    let pathMatched = false;
    for (const r of api) {
      const pParts = r.pattern.split('/');
      const uParts = pathname.split('/');
      if (pParts.length !== uParts.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < pParts.length; i++) {
        if (pParts[i].startsWith(':')) params[pParts[i].slice(1)] = decodeURIComponent(uParts[i]);
        else if (pParts[i] !== uParts[i]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      pathMatched = true;
      if (r.method === method) return { route: r, params };
    }
    return { route: null, pathMatched };
  }

  // -------------------------------------------------------------- Pages

  function devPeople() {
    return ctx.production ? null : admin.listPeople(ctx);
  }

  function renderPage(res, status, opts) {
    sendHtml(res, status, views.layout(ctx, { ...opts, devPeople: devPeople() }), opts.headers || {});
  }

  /** Page guard: signed out -> sign-in page; signed in but not an active Person -> "Ask an admin to add you." */
  function pagePerson(res, session) {
    if (session.state === 'signed_out') {
      redirect(res, '/sign-in');
      return null;
    }
    if (session.state === 'not_allowed') {
      renderPage(res, 403, { title: 'Sign in', person: null, body: views.messagePage(auth.NOT_ALLOWED) });
      return null;
    }
    return session.person;
  }

  function adminPage(res, session, title, render) {
    const person = pagePerson(res, session);
    if (!person) return;
    if (person.role !== 'admin') {
      renderPage(res, 403, { title, person, active: 'admin', body: `<h1>${views.esc(title)}</h1>${views.messagePage('Admins only.')}` });
      return;
    }
    renderPage(res, 200, { title, person, active: 'admin', body: render() });
  }

  const isPlanner = (person) => person.role === 'planner' || person.role === 'admin';

  /** A page's week parameter: any real date, snapped to its Monday; otherwise null. */
  function pageWeek(value) {
    const v = typeof value === 'string' ? value.trim() : '';
    return dates.isRealDate(v) ? dates.mondayOf(v) : null;
  }

  /** Only same-site paths are followed after a save. */
  function safeBack(value) {
    return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/';
  }

  function renderSchedule(url, viewer) {
    const q = url.searchParams;
    const start = pageWeek(q.get('start'));
    const skill = resolveSkill(q.get('skill'));
    const grid = planner.schedule(ctx, { start, skillId: skill ? skill.id : null });
    const detailWeek = pageWeek(q.get('week'));
    const detailPerson = q.get('person');
    const detail = detailWeek && detailPerson ? planner.weekDetail(ctx, detailPerson, detailWeek) : null;
    const skills = admin.listSkills(ctx).map((k) => ({ id: k.id, name: k.name }));
    return viewsPlanning.schedulePage(ctx, {
      viewer,
      grid,
      skills,
      skillId: skill ? skill.id : null,
      detail,
      canBook: isPlanner(viewer),
      params: { start, person: detail ? detail.person.id : null, week: detail ? detailWeek : null },
    });
  }

  function renderNewBooking(url) {
    const q = url.searchParams;
    const options = bookings.formOptions(ctx);
    const week = pageWeek(q.get('week'));
    const first = pageWeek(q.get('first_week')) || week;
    const last = pageWeek(q.get('last_week')) || first;
    let projectId = q.get('project') || '';
    const phaseId = q.get('phase') || '';
    if (phaseId && !projectId) {
      const ph = ctx.db.prepare('SELECT project_id FROM phase WHERE id = ?').get(phaseId);
      if (ph) projectId = ph.project_id;
    }
    const project = options.projects.find((p) => p.id === projectId);
    const initial = {
      person_id: q.get('person') || '',
      project_id: project ? project.id : '',
      phase_id: project && project.phases.some((ph) => ph.id === phaseId) ? phaseId : project && project.phases.length ? project.phases[0].id : '',
      first_week: first || '',
      last_week: last || '',
      hours: '',
      unit: q.get('unit') === 'per_week' ? 'per_week' : 'per_day',
      tentative: project ? project.status === 'tentative' : false,
      note: '',
    };
    return { status: 200, body: viewsPlanning.bookingFormPage(ctx, { mode: 'new', options, initial, back: safeBack(q.get('back')) }) };
  }

  function renderEditBooking(url, id) {
    const back = safeBack(url.searchParams.get('back'));
    const b = bookings.presentBooking(ctx, id);
    if (!b) return { status: 404, body: `<h1>Edit booking</h1>${views.messagePage(bookings.MSG.alreadyDeleted)}` };
    if (b.project_status === 'closed' || b.project_status === 'lost') {
      return {
        status: 200,
        body: viewsPlanning.bookingFormPage(ctx, { readOnlyMessage: `${b.project_name} is ${b.project_status}, so it can't change.`, booking: b, back }),
      };
    }
    const initial = {
      id: b.id,
      updated_at: b.updated_at,
      person_id: b.person_id,
      person_name: b.person_name,
      project_id: b.project_id,
      phase_id: b.phase_id,
      first_week: b.first_week,
      last_week: b.last_week,
      hours: dates.formatHours(b.minutes),
      unit: b.unit,
      tentative: b.tentative,
      note: b.note || '',
    };
    return { status: 200, body: viewsPlanning.bookingFormPage(ctx, { mode: 'edit', options: bookings.formOptions(ctx), initial, back }) };
  }

  function handlePage(req, res, url, session) {
    const p = url.pathname;
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    if (p === '/sign-in') {
      if (session.state === 'ok') return redirect(res, '/'), true;
      renderPage(res, 200, { title: 'Sign in', person: null, body: views.signInPage(ctx, { denied: url.searchParams.get('denied') === '1' || session.state === 'not_allowed' }) });
      return true;
    }
    if (p === '/') {
      const person = pagePerson(res, session);
      if (person) renderPage(res, 200, { title: 'Schedule', person, active: 'home', body: renderSchedule(url, person) });
      return true;
    }
    if (p === '/bookings/new' || /^\/bookings\/[^/]+\/edit$/.test(p)) {
      const person = pagePerson(res, session);
      if (!person) return true;
      const isNew = p === '/bookings/new';
      const title = isNew ? 'Add booking' : 'Edit booking';
      if (!isPlanner(person)) {
        renderPage(res, 403, { title, person, active: 'home', body: `<h1>${title}</h1>${views.messagePage('Planners only.')}` });
        return true;
      }
      const { status, body } = isNew ? renderNewBooking(url) : renderEditBooking(url, decodeURIComponent(p.split('/')[2]));
      renderPage(res, status, { title, person, active: 'home', body });
      return true;
    }
    if (p === '/projects') {
      const person = pagePerson(res, session);
      if (person) {
        renderPage(res, 200, {
          title: 'Projects',
          person,
          active: 'projects',
          body: viewsProjects.projectsPage(ctx, { list: projects.listProjects(ctx), canPlan: isPlanner(person) }),
        });
      }
      return true;
    }
    if (/^\/projects\/[^/]+$/.test(p)) {
      const person = pagePerson(res, session);
      if (!person) return true;
      const project = projects.getProject(ctx, decodeURIComponent(p.split('/')[2]));
      if (!project) {
        renderPage(res, 404, { title: 'Project', person, active: 'projects', body: `<h1>Project</h1>${views.messagePage(projects.MSG.projectGone)}` });
        return true;
      }
      renderPage(res, 200, {
        title: project.name,
        person,
        active: 'projects',
        body: viewsProjects.projectPage(ctx, { project, canPlan: isPlanner(person), here: p }),
      });
      return true;
    }
    if (p === '/who-has-time') {
      const person = pagePerson(res, session);
      if (!person) return true;
      const q = url.searchParams;
      const searched = q.get('searched') === '1';
      const rawTentative = q.get('count_tentative');
      const input = {
        skill: q.get('skill') || '',
        first_week: q.get('first_week') || '',
        last_week: q.get('last_week') || '',
        // An unticked box sends nothing: after a search from the form that means "not busy".
        count_tentative: rawTentative != null ? rawTentative : searched ? '0' : '1',
      };
      let result = null;
      let error = null;
      try {
        result = whohastime.search(ctx, input);
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        error = err.message;
      }
      const skills = admin.listSkills(ctx).map((k) => ({ id: k.id, name: k.name }));
      const values = result
        ? {
            skill: result.skill ? result.skill.id : '',
            first_week: result.first_week,
            last_week: result.last_week,
            count_tentative: result.count_tentative,
          }
        : {
            skill: (skills.find((k) => k.id === input.skill || k.name.toLowerCase() === input.skill.toLowerCase()) || {}).id || '',
            first_week: input.first_week,
            last_week: input.last_week,
            count_tentative: !['0', 'false', 'off', 'no'].includes(String(input.count_tentative).toLowerCase()),
          };
      renderPage(res, 200, {
        title: 'Who has time',
        person,
        active: 'who-has-time',
        body: viewsProjects.whoHasTimePage(ctx, { skills, values, result, error, canBook: isPlanner(person) }),
      });
      return true;
    }
    if (p === '/time-off') {
      const person = pagePerson(res, session);
      if (person) {
        renderPage(res, 200, {
          title: 'Time off',
          person,
          active: 'time-off',
          body: viewsPlanning.timeOffPage(ctx, {
            viewer: person,
            list: timeoff.listTimeOff(ctx, person),
            people: timeoff.personOptions(ctx, person),
            isPlanner: isPlanner(person),
          }),
        });
      }
      return true;
    }
    if (p === '/admin' || p === '/admin/') return redirect(res, '/admin/people'), true;
    if (p === '/admin/people') {
      adminPage(res, session, 'Admin → People', () => views.peoplePage(ctx, admin.listPeople(ctx), admin.listSkills(ctx)));
      return true;
    }
    if (p === '/admin/skills') {
      adminPage(res, session, 'Admin → Skills', () => views.skillsPage(ctx, admin.listSkills(ctx)));
      return true;
    }
    if (p === '/admin/outbox') {
      adminPage(res, session, 'Admin → Outbox', () => {
        const retried = url.searchParams.get('retried');
        return viewsOps.outboxPage(ctx, { outbox: notify.listOutbox(ctx), retried: retried != null && /^\d+$/.test(retried) ? Number(retried) : null });
      });
      return true;
    }
    if (p === '/export') {
      const person = pagePerson(res, session);
      if (!person) return true;
      if (!isPlanner(person)) {
        renderPage(res, 403, { title: 'Export', person, active: 'export', body: `<h1>Export</h1>${views.messagePage('Planners only.')}` });
        return true;
      }
      const q = url.searchParams;
      const first = q.get('first_week') || ctx.currentWeek();
      const last = q.get('last_week') || dates.addDays(ctx.currentWeek(), 7 * 7);
      let error = null;
      let checked = null;
      try {
        checked = exporter.check(ctx, first, last);
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        error = err.message;
      }
      renderPage(res, 200, { title: 'Export', person, active: 'export', body: viewsOps.exportPage(ctx, { first, last, checked, error }) });
      return true;
    }
    if (p === '/admin/holidays') {
      adminPage(res, session, 'Admin → Holidays', () => {
        const q = url.searchParams.get('year');
        const year = q && /^\d{4}$/.test(q) ? Number(q) : Number(ctx.today().slice(0, 4));
        const years = admin.holidayYears(ctx);
        if (!years.includes(year)) years.push(year), years.sort((a, b) => a - b);
        return views.holidaysPage(ctx, { year, years, holidays: admin.listHolidays(ctx, year) });
      });
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------- Server

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const token = parseCookies(req.headers.cookie)[auth.COOKIE];
    const session = auth.resolveSession(ctx, token);
    const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/');

    if (isApi) {
      const { route: r, params, pathMatched } = matchRoute(req.method, url.pathname);
      if (!r) return sendJson(res, pathMatched ? 405 : 404, { error: pathMatched ? 'Method not allowed.' : 'Not found.' });
      try {
        // Everything except sign-in/out and the dev toolbar needs an active signed-in person,
        // checked before the body is read.
        const isPublic = url.pathname.startsWith('/api/dev/') || url.pathname === '/api/sign-out' || url.pathname.startsWith('/auth/');
        if (!isPublic) auth.requireSignedIn(session);
        const body = req.method === 'GET' || req.method === 'HEAD' ? {} : await readJson(req);
        let data = await r.handler({ req, body, session, params, url, token });
        if (data && data._csv) {
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="${data._csv.filename}"`,
            'cache-control': 'no-store',
          });
          return res.end(data._csv.csv);
        }
        let headers = {};
        if (data && data._headers) {
          headers = data._headers;
          data = { ...data };
          delete data._headers;
        }
        return sendJson(res, r.status || 200, data, headers);
      } catch (err) {
        if (err instanceof AppError) return sendJson(res, err.status, { error: err.message }, err.headers || {});
        console.error(err);
        return sendJson(res, 500, { error: 'Something went wrong.' });
      }
    }

    try {
      if (handlePage(req, res, url, session)) return;
    } catch (err) {
      console.error(err);
      return sendHtml(res, 500, '<p>Something went wrong.</p>');
    }
    const person = session.state === 'ok' ? session.person : null;
    renderPage(res, 404, { title: 'Not found', person, body: views.messagePage('Page not found.') });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Something went wrong.' });
    });
  });

  return { server, ctx, db };
}

if (require.main === module) {
  const { server, ctx } = createApp();
  const port = Number(process.env.PORT || 3000);
  server.listen(port, () => {
    console.log(`Capacity Planner on http://localhost:${port} (${ctx.production ? 'production' : 'development'}, ${ctx.timeZone})`);
  });
}

module.exports = { createApp };
