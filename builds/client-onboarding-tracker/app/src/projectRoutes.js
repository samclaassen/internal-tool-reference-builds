// Phase 2 routes: Board, New project (with live preview), Project detail, My tasks, Projects,
// and the project and task actions. Every POST goes through projectService.js, which checks
// permissions and state on the server; a refusal re-renders the page with the server's message.

import { dateInZone, diffDays } from './dates.js';
import { html } from './html.js';
import * as pages from './projectPages.js';
import * as ps from './projectService.js';
import { previewFragment } from './projectPages.js';
import { STAGE_LABEL, projectStats, proposedResumeShift } from './projects.js';
import * as life from './lifecycle.js';
import * as svc from './services.js';
import { AppError, foldCase, text } from './validate.js';
import * as links from './clientLink.js';
import { projectsCsv } from './csv.js';
import { HANDOFF_RANGES, handoffsPage } from './phase4Pages.js';
import { adminsOnlyPage } from './pages.js';

const ACTIONS = new Set(['complete', 'reopen', 'skip', 'unskip']);

export function createProjectRoutes({ db, clock, page, redirect, send, withMsg }) {
  function todayTz(ctx) {
    const tz = ctx.settings.time_zone;
    return { tz, today: clock.today(tz) };
  }

  function peopleMap() {
    return new Map(svc.listPeople(db).map((p) => [p.id, p]));
  }

  function usableTemplates() {
    return svc.listTemplates(db)
      .filter((t) => t.active)
      .map((t) => ({ template: t, status: svc.templateStatus(t, svc.templateTasks(db, t.id)) }));
  }

  function matchesSearch(p, q) {
    if (!q) return true;
    const needle = foldCase(q);
    return foldCase(p.client_name).includes(needle) || foldCase(p.name).includes(needle) || foldCase(`${p.client_name} · ${p.name}`).includes(needle);
  }

  function ownerFilter(value, user) {
    return value === 'me' ? user.id : value;
  }

  // ---------------------------------------------------------------- screens

  function board(ctx, res, url) {
    const { tz, today } = todayTz(ctx);
    const f = {
      q: text(url.searchParams.get('q')),
      owner: text(url.searchParams.get('owner')),
      template: text(url.searchParams.get('template')),
      cancelled: url.searchParams.get('cancelled') === '1',
      older: url.searchParams.get('older') === '1',
    };
    const owner = ownerFilter(f.owner, ctx.user);
    const rows = ps.projectsWithStats(db, today, tz).filter(({ project: p, stats }) => {
      if (!matchesSearch(p, f.q)) return false;
      if (owner && p.owner_id !== owner) return false;
      if (f.template && p.template_id !== f.template) return false;
      if (p.status === 'cancelled' && !f.cancelled) return false;
      if (p.stage === 'live' && p.status !== 'cancelled' && stats.liveDate && diffDays(today, stats.liveDate) > 30 && !f.older) return false;
      return true;
    });
    const inProgress = rows.filter((r) => r.project.stage !== 'live' && r.project.status !== 'cancelled').length;
    const overdue = rows.reduce((n, r) => n + r.stats.overdue.length, 0);
    const header = `${inProgress} in progress · ${overdue} overdue ${overdue === 1 ? 'task' : 'tasks'}`;
    return page(ctx, res, 200, 'Board', pages.boardPage({
      rows, filters: f, user: ctx.user, people: svc.listPeople(db), templates: svc.listTemplates(db), today, tz, header, msg: url.searchParams.get('msg'),
    }));
  }

  /** The Projects screen's filters, shared by the table and Export CSV (section 10, screen 6). */
  function filteredProjects(ctx, url) {
    const { tz, today } = todayTz(ctx);
    const f = {
      q: text(url.searchParams.get('q')),
      stage: text(url.searchParams.get('stage')),
      status: text(url.searchParams.get('status')),
      owner: text(url.searchParams.get('owner')),
      template: text(url.searchParams.get('template')),
    };
    const owner = ownerFilter(f.owner, ctx.user);
    const rows = ps.projectsWithStats(db, today, tz).filter(({ project: p }) => matchesSearch(p, f.q)
      && (!f.stage || p.stage === f.stage) && (!f.status || p.status === f.status)
      && (!owner || p.owner_id === owner) && (!f.template || p.template_id === f.template));
    return { rows, filters: f, today, tz };
  }

  function projectsList(ctx, res, url) {
    const { rows, filters: f, today } = filteredProjects(ctx, url);
    const exportHref = `/projects/export.csv${url.search || ''}`;
    return page(ctx, res, 200, 'Projects', pages.projectsPage({
      rows, filters: f, people: svc.listPeople(db), templates: svc.listTemplates(db), today, user: ctx.user, exportHref,
    }));
  }

  /** Phase 4: Export CSV, admins only (checked here, not only by hiding the button). */
  function exportCsv(ctx, res, url) {
    if (!ctx.user.is_admin) return page(ctx, res, 403, 'Admins only', adminsOnlyPage());
    const { rows, today } = filteredProjects(ctx, url);
    return send(res, 200, projectsCsv(rows), {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="projects-${today}.csv"`,
    });
  }

  /** Phase 4: Handoffs (section 10, screen 5), newest first. */
  function handoffsList(ctx, res, url) {
    const { tz, today } = todayTz(ctx);
    const wanted = text(url.searchParams.get('range'));
    const range = HANDOFF_RANGES.some(([k]) => k === wanted) ? wanted : 'all';
    const all = db.prepare(
      `SELECT h.*, p.client_name, p.name AS project_name, p.status AS project_status
       FROM handoff h JOIN project p ON p.id = h.project_id ORDER BY h.created_at DESC, h.rowid DESC`,
    ).all().map((r) => ({ ...r }));
    // "Last N days" = today and the N - 1 days before it, by calendar date in the team time zone.
    const rows = range === 'all' ? all : all.filter((h) => diffDays(today, dateInZone(new Date(h.created_at), tz)) < Number(range));
    return page(ctx, res, 200, 'Handoffs', handoffsPage({ rows, range, total: all.length, people: peopleMap(), today, tz }));
  }

  function newProject(ctx, res, { values = {}, error = null, status = 200, preview = undefined } = {}) {
    const { today } = todayTz(ctx);
    const v = { start_date: today, owner_id: ctx.user.id, ...values };
    const pv = preview !== undefined ? preview : v.template_id ? ps.previewProject(db, clock, v) : null;
    return page(ctx, res, status, 'New project', pages.newProjectPage({
      values: v, templates: usableTemplates(), activePeople: ctx.activePeople, people: peopleMap(), preview: pv, error, today,
    }));
  }

  function projectDetail(ctx, res, projectId, { msg = null, error = null, status = 200, values = {} } = {}) {
    const project = ps.getProject(db, projectId);
    if (!project) return page(ctx, res, 404, 'Not found', html`<h1>Not found</h1><p><a href="/">Go to the Board</a></p>`);
    const { tz, today } = todayTz(ctx);
    const tasks = ps.getTasks(db, project.id);
    const handoffs = ps.getHandoffs(db, project.id);
    return page(ctx, res, status, `${project.client_name} · ${project.name}`, pages.projectPage({
      project,
      tasks,
      stats: projectStats(project, tasks, today, tz),
      user: ctx.user,
      people: peopleMap(),
      activePeople: ctx.activePeople,
      handoffs,
      events: ps.getEvents(db, project.id),
      starts: ps.stageStarts(project, handoffs),
      today,
      tz,
      msg,
      error,
      values,
      resumeDays: proposedResumeShift(project, today, tz),
      link: linkInfo(ctx, project, today, tz),
    }));
  }

  /** Phase 4: what the Client link panel shows. The URL is only given to people who can manage the link. */
  function linkInfo(ctx, project, today, tz) {
    const state = links.linkPanelState(db, project, today, tz);
    const manage = ps.canManage(ctx.user, project);
    return {
      state,
      manage,
      createRefusal: links.checkLinkCreate(ctx.user, project, today, tz),
      url: manage && state.link ? `${ctx.origin}/p/${state.link.token}` : null,
    };
  }

  function myTasks(ctx, res, { msg = null, error = null, status = 200 } = {}) {
    const { tz, today } = todayTz(ctx);
    return page(ctx, res, status, 'My tasks', pages.myTasksPage({ data: ps.myTasks(db, ctx.user.id, today, tz), user: ctx.user, today, msg, error }));
  }

  // ---------------------------------------------------------------- dispatcher

  /** Returns true when the request was handled. */
  function handle(ctx, req, res, url, p, method, body) {
    const user = ctx.user;
    let m;

    if (p === '/' && method === 'GET') return board(ctx, res, url), true;
    if (p === '/my-tasks' && method === 'GET') return myTasks(ctx, res, { msg: url.searchParams.get('msg') }), true;
    if (p === '/projects' && method === 'GET') return projectsList(ctx, res, url), true;
    if (p === '/projects/export.csv' && method === 'GET') return exportCsv(ctx, res, url), true;
    if (p === '/handoffs' && method === 'GET') return handoffsList(ctx, res, url), true;
    if (p === '/projects/new' && method === 'GET') {
      const values = {};
      for (const k of ['client_name', 'project_name', 'template_id', 'start_date', 'owner_id']) if (url.searchParams.has(k)) values[k] = url.searchParams.get(k);
      return newProject(ctx, res, { values }), true;
    }
    if (p === '/projects/preview' && method === 'GET') {
      const input = Object.fromEntries(url.searchParams);
      const preview = input.template_id ? ps.previewProject(db, clock, input) : null;
      send(res, 200, previewFragment({ preview, people: peopleMap() }).toString());
      return true;
    }
    if (p === '/projects' && method === 'POST') {
      if (text(body.intent) === 'preview') return newProject(ctx, res, { values: body }), true;
      try {
        const project = ps.createProject(db, clock, user, body);
        redirect(res, withMsg(`/projects/${project.id}`, `Created ${project.client_name} · ${project.name}.`));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        const preview = e instanceof ps.StaleTemplateError ? e.preview : undefined;
        newProject(ctx, res, { values: { ...body, template_version: '' }, error: e.message, status: e.status, preview });
      }
      return true;
    }

    if ((m = p.match(/^\/projects\/([^/]+)$/)) && method === 'GET') {
      if (m[1] === 'new' || m[1] === 'preview' || m[1] === 'export.csv') return false;
      return projectDetail(ctx, res, m[1], { msg: url.searchParams.get('msg') }), true;
    }

    const projectAction = (id, fn, okMsg, values = {}) => {
      try {
        const out = fn();
        redirect(res, withMsg(`/projects/${id}`, typeof okMsg === 'function' ? okMsg(out) : okMsg));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        if (e.status === 404 && !ps.getProject(db, id)) {
          page(ctx, res, 404, 'Not found', html`<h1>Not found</h1><p><a href="/">Go to the Board</a></p>`);
        } else projectDetail(ctx, res, id, { error: e.message, status: e.status, values });
      }
      return true;
    };

    if ((m = p.match(/^\/projects\/([^/]+)\/handoff$/)) && method === 'POST') {
      return projectAction(m[1], () => ps.handOff(db, clock, user, m[1], body),
        (pr) => `Handed off to ${STAGE_LABEL[pr.stage]}.`, { to_owner_id: body.to_owner_id, note: body.note });
    }
    if ((m = p.match(/^\/projects\/([^/]+)\/owner$/)) && method === 'POST') {
      return projectAction(m[1], () => ps.changeOwner(db, clock, user, m[1], body), 'Owner changed.');
    }
    if ((m = p.match(/^\/projects\/([^/]+)\/details$/)) && method === 'POST') {
      return projectAction(m[1], () => ps.editDetails(db, clock, user, m[1], body), 'Details saved.', { ...body, _form: 'details' });
    }
    // Phase 3: put on hold, resume, shift dates, cancel (rules checked in lifecycle.js).
    if ((m = p.match(/^\/projects\/([^/]+)\/hold$/)) && method === 'POST') {
      return projectAction(m[1], () => life.putOnHold(db, clock, user, m[1], body), 'Put on hold.', { ...body, _form: 'hold' });
    }
    if ((m = p.match(/^\/projects\/([^/]+)\/resume$/)) && method === 'POST') {
      return projectAction(m[1], () => life.resumeProject(db, clock, user, m[1], body), 'Resumed.', { ...body, _form: 'resume' });
    }
    if ((m = p.match(/^\/projects\/([^/]+)\/shift$/)) && method === 'POST') {
      return projectAction(m[1], () => life.shiftDates(db, clock, user, m[1], body),
        (r) => `Moved ${r.moved} open ${r.moved === 1 ? 'task' : 'tasks'} ${Math.abs(r.days)} ${Math.abs(r.days) === 1 ? 'day' : 'days'} ${r.days > 0 ? 'later' : 'earlier'}.`,
        { ...body, _form: 'shift' });
    }
    if ((m = p.match(/^\/projects\/([^/]+)\/cancel$/)) && method === 'POST') {
      return projectAction(m[1], () => life.cancelProject(db, clock, user, m[1], body), 'Project cancelled.', { ...body, _form: 'cancel' });
    }
    // Phase 4: client progress link (section 12; rules checked in clientLink.js).
    if ((m = p.match(/^\/projects\/([^/]+)\/link(?:\/(replace|revoke))?$/)) && method === 'POST') {
      const [, id, action] = m;
      if (action === 'replace') return projectAction(id, () => links.replaceLink(db, clock, user, id), 'Client link replaced. The old link no longer works.');
      if (action === 'revoke') return projectAction(id, () => links.revokeLink(db, clock, user, id), 'Client link revoked.');
      return projectAction(id, () => links.createLink(db, clock, user, id), 'Client link created.');
    }
    if ((m = p.match(/^\/projects\/([^/]+)\/comments$/)) && method === 'POST') {
      return projectAction(m[1], () => ps.addComment(db, clock, user, m[1], body), 'Comment added.');
    }
    if ((m = p.match(/^\/projects\/([^/]+)\/tasks$/)) && method === 'POST') {
      return projectAction(m[1], () => ps.addTask(db, clock, user, m[1], body), (t) => `Added “${t.title}”.`, { ...body, _form: 'add' });
    }
    if ((m = p.match(/^\/projects\/([^/]+)\/tasks\/([^/]+)\/(complete|reopen|skip|unskip)$/)) && method === 'POST' && ACTIONS.has(m[3])) {
      const [, pid, tid, action] = m;
      const run = () => {
        if (action === 'complete') return ps.completeTask(db, clock, user, pid, tid);
        if (action === 'reopen') return ps.reopenTask(db, clock, user, pid, tid);
        if (action === 'skip') return ps.skipTask(db, clock, user, pid, tid, body);
        return ps.unskipTask(db, clock, user, pid, tid);
      };
      const done = { complete: 'Completed', reopen: 'Reopened', skip: 'Skipped', unskip: 'Unskipped' }[action];
      if (text(body.back) === '/my-tasks') {
        try {
          const t = run();
          redirect(res, withMsg('/my-tasks', `${done} “${t.title}”.`));
        } catch (e) {
          if (!(e instanceof AppError)) throw e;
          myTasks(ctx, res, { error: e.message, status: e.status });
        }
        return true;
      }
      return projectAction(pid, run, (t) => `${done} “${t.title}”.`);
    }
    if ((m = p.match(/^\/projects\/([^/]+)\/tasks\/([^/]+)\/edit$/)) && method === 'GET') {
      const project = ps.getProject(db, m[1]);
      const task = project ? ps.getTask(db, project.id, m[2]) : null;
      if (!task) return page(ctx, res, 404, 'Not found', html`<h1>Not found</h1>`), true;
      return page(ctx, res, 200, 'Edit task', pages.taskEditPage({ project, task, activePeople: ctx.activePeople, people: peopleMap() })), true;
    }
    if ((m = p.match(/^\/projects\/([^/]+)\/tasks\/([^/]+)$/)) && method === 'POST') {
      const project = ps.getProject(db, m[1]);
      const task = project ? ps.getTask(db, project.id, m[2]) : null;
      if (!task) return page(ctx, res, 404, 'Not found', html`<h1>Not found</h1>`), true;
      try {
        const t = ps.editTask(db, clock, user, project.id, task.id, body);
        redirect(res, withMsg(`/projects/${project.id}`, `Saved “${t.title}”.`));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        page(ctx, res, e.status, 'Edit task', pages.taskEditPage({ project, task, activePeople: ctx.activePeople, people: peopleMap(), values: body, error: e.message }));
      }
      return true;
    }
    return false;
  }

  return { handle };
}

