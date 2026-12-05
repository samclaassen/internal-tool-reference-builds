// Phase 4: the client progress link (section 12).
//
// Team side: create, replace and revoke a link on the project page (project owner and admins,
// checked here on the server). One active (not revoked) link per project. Each action is one
// BEGIN IMMEDIATE transaction that writes exactly one Event (R14); a refusal writes nothing.
//
// Public side: /p/<token> is read-only and needs no sign-in. publicView() builds the page from
// its own query that selects only the fields the page shows, and only tasks with
// visible_to_client = 1, so an Internal task can never reach the page's HTML or data.
//
// The token is never written to the activity log, the outbox or the console: events record
// the link's id only.

import { randomBytes, randomUUID } from 'node:crypto';
import { tx } from './db.js';
import { dateInZone, diffDays } from './dates.js';
import { canManage } from './projects.js';
import { getProject, loadForUpdate, writeEvent } from './projectService.js';
import { getSettings } from './services.js';
import { AppError } from './validate.js';

/** Links stop working this many days after go-live (section 12). */
export const LIVE_LINK_DAYS = 30;
/** 32 random bytes = 256 bits (section 12 asks for at least 128), base64url = 43 URL-safe characters. */
const TOKEN_BYTES = 32;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;

export function newToken() {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

export function isTokenShaped(token) {
  return typeof token === 'string' && TOKEN_RE.test(token);
}

const refuse = (message, status = 409) => ({ message, status });

function throwRefusal(r) {
  if (r) throw new AppError(r.message, r.status);
}

/** Whole days since go-live in the team time zone, or null when the project isn't live. */
export function daysSinceLive(project, today, tz) {
  if (!project.live_at) return null;
  return diffDays(today, dateInZone(new Date(project.live_at), tz));
}

/**
 * Why a project's link does not work right now (pure), or null when it works.
 * "cancelled" | "expired" (more than 30 days after go-live).
 */
export function linkBlock(project, today, tz) {
  if (project.status === 'cancelled') return 'cancelled';
  if (project.stage === 'live') {
    const d = daysSinceLive(project, today, tz);
    if (d !== null && d > LIVE_LINK_DAYS) return 'expired';
  }
  return null;
}

/** Create or replace: project owner or admin; not cancelled; not live for more than 30 days. */
export function checkLinkCreate(user, project, today, tz) {
  if (!canManage(user, project)) return refuse('Only the project owner or an admin can manage the client link.', 403);
  const block = linkBlock(project, today, tz);
  if (block === 'cancelled') return refuse("This project is cancelled; a client link can't be created.");
  if (block === 'expired') return refuse(`This project went live more than ${LIVE_LINK_DAYS} days ago; a client link can't be created.`);
  return null;
}

/** Revoke: project owner or admin. Refused on cancelled projects, which are final (section 8). */
export function checkLinkRevoke(user, project) {
  if (!canManage(user, project)) return refuse('Only the project owner or an admin can manage the client link.', 403);
  if (project.status === 'cancelled') return refuse('This project is cancelled; its client link already stopped working.');
  return null;
}

// ---------------------------------------------------------------- team side

export function activeLink(db, projectId) {
  const row = db.prepare('SELECT * FROM client_link WHERE project_id = ? AND revoked_at IS NULL').get(String(projectId));
  return row ? { ...row } : null;
}

/** What the project page's Client link panel needs. */
export function linkPanelState(db, project, today, tz) {
  const link = activeLink(db, project.id);
  return { link, block: linkBlock(project, today, tz) };
}

function insertLink(db, projectId, actorId, now) {
  const id = randomUUID();
  const token = newToken();
  db.prepare(
    'INSERT INTO client_link (id, project_id, token, created_by_id, created_at, revoked_at, last_viewed_at) VALUES (?, ?, ?, ?, ?, NULL, NULL)',
  ).run(id, projectId, token, actorId, now);
  return id;
}

function todayTz(db, clock) {
  const tz = getSettings(db).time_zone;
  return { tz, today: clock.today(tz) };
}

export function createLink(db, clock, actor, projectId) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    const { tz, today } = todayTz(db, clock);
    throwRefusal(checkLinkCreate(actor, project, today, tz));
    if (activeLink(db, project.id)) throw new AppError('This project already has a client link. Replace it to get a new one.', 409);
    const now = clock.nowIso();
    const linkId = insertLink(db, project.id, actor.id, now);
    writeEvent(db, { projectId: project.id, actorId: actor.id, type: 'link_created', now, data: { link_id: linkId, replaced_link_id: null } });
    return activeLink(db, project.id);
  });
}

/** Revoke the old link and create a new one: one link_created event that records the replaced link. */
export function replaceLink(db, clock, actor, projectId) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    const { tz, today } = todayTz(db, clock);
    throwRefusal(checkLinkCreate(actor, project, today, tz));
    const old = activeLink(db, project.id);
    if (!old) throw new AppError('There is no client link to replace. Create one instead.', 409);
    const now = clock.nowIso();
    db.prepare('UPDATE client_link SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, old.id);
    const linkId = insertLink(db, project.id, actor.id, now);
    writeEvent(db, { projectId: project.id, actorId: actor.id, type: 'link_created', now, data: { link_id: linkId, replaced_link_id: old.id } });
    return activeLink(db, project.id);
  });
}

export function revokeLink(db, clock, actor, projectId) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    throwRefusal(checkLinkRevoke(actor, project));
    const old = activeLink(db, project.id);
    if (!old) throw new AppError('There is no client link to revoke.', 409);
    const now = clock.nowIso();
    db.prepare('UPDATE client_link SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, old.id);
    writeEvent(db, { projectId: project.id, actorId: actor.id, type: 'link_revoked', now, data: { link_id: old.id } });
    return getProject(db, project.id);
  });
}

// ---------------------------------------------------------------- public side

/**
 * The public page's data, or null when the link is not active (unknown, revoked, project
 * cancelled, or more than 30 days after go-live). Every not-active reason returns the same
 * null, so the caller cannot tell them apart and neither can the visitor.
 *
 * The queries select only what the page shows. Tasks come only from rows with
 * visible_to_client = 1; the owner is reduced to a first name in SQL; skip reasons, comments,
 * events, emails, hold and cancel reasons are never selected.
 *
 * A successful view sets last_viewed_at (section 12) unless recordView is false.
 */
export function publicView(db, clock, token, { recordView = true } = {}) {
  if (!isTokenShaped(token)) return null;
  const row = db.prepare(
    `SELECT l.id AS link_id, p.id AS project_id, p.client_name, p.name AS project_name, p.stage, p.status, p.live_at
     FROM client_link l JOIN project p ON p.id = l.project_id
     WHERE l.token = ? AND l.revoked_at IS NULL`,
  ).get(token);
  if (!row) return null;
  const settings = db.prepare('SELECT company_name, time_zone FROM settings WHERE id = 1').get();
  const tz = settings.time_zone;
  const today = clock.today(tz);
  if (linkBlock(row, today, tz)) return null;

  const tasks = db.prepare(
    `SELECT t.stage, t.position, t.title, t.status, t.due_date,
            CASE WHEN t.status = 'done' THEN t.closed_at END AS done_at,
            CASE WHEN instr(pe.name, ' ') > 0 THEN substr(pe.name, 1, instr(pe.name, ' ') - 1) ELSE pe.name END AS owner_first_name
     FROM task t JOIN person pe ON pe.id = t.owner_id
     WHERE t.project_id = ? AND t.visible_to_client = 1
     ORDER BY CASE t.stage WHEN 'kickoff' THEN 0 WHEN 'setup' THEN 1 ELSE 2 END, t.position`,
  ).all(row.project_id).map((t) => ({
    stage: t.stage,
    title: t.title,
    status: t.status,
    owner_first_name: t.owner_first_name,
    due_date: t.status === 'open' ? t.due_date : null,
    done_on: t.done_at ? dateInZone(new Date(t.done_at), tz) : null,
  }));

  if (recordView) db.prepare('UPDATE client_link SET last_viewed_at = ? WHERE id = ?').run(clock.nowIso(), row.link_id);

  const closed = tasks.filter((t) => t.status !== 'open').length;
  return {
    company_name: settings.company_name,
    client_name: row.client_name,
    project_name: row.project_name,
    stage: row.stage,
    paused: row.status === 'on_hold',
    live_on: row.live_at ? dateInZone(new Date(row.live_at), tz) : null,
    today,
    closed,
    shown: tasks.length,
    tasks,
  };
}

/** Company name for the not-active page. */
export function companyName(db) {
  return db.prepare('SELECT company_name FROM settings WHERE id = 1').get()?.company_name ?? '';
}
