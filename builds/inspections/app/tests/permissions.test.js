'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const perms = require('../src/permissions');

const sites = [
  { id: 's_riverside', manager_id: 'p_luis' },
  { id: 's_harbor', manager_id: 'p_amy' },
  { id: 's_hilltop', manager_id: 'p_amy' },
];
const dana = { id: 'p_dana', role: 'admin', site_ids: [], active: true };
const luis = { id: 'p_luis', role: 'manager', site_ids: ['s_riverside'], active: true };
const amy = { id: 'p_amy', role: 'manager', site_ids: ['s_harbor', 's_hilltop'], active: true };
const sam = { id: 'p_sam', role: 'inspector', site_ids: ['s_riverside', 's_harbor'], active: true };

const insp = (site_id, inspector_id, status = 'completed') => ({ site_id, inspector_id, status });

test('admins see every inspection', () => {
  for (const s of sites) assert.ok(perms.canSeeInspection(dana, insp(s.id, 'p_amy'), sites));
});

test('managers see inspections at their sites only', () => {
  assert.ok(perms.canSeeInspection(luis, insp('s_riverside', 'p_sam'), sites));
  assert.ok(!perms.canSeeInspection(luis, insp('s_harbor', 'p_amy'), sites));
  assert.ok(perms.canSeeInspection(amy, insp('s_hilltop', 'p_amy'), sites));
  assert.ok(perms.canSeeInspection(amy, insp('s_harbor', 'p_sam'), sites));
  assert.ok(!perms.canSeeInspection(amy, insp('s_riverside', 'p_luis'), sites));
});

test('inspectors see their own inspections at assigned sites; never Hilltop', () => {
  assert.ok(perms.canSeeInspection(sam, insp('s_harbor', 'p_sam'), sites));
  assert.ok(!perms.canSeeInspection(sam, insp('s_hilltop', 'p_amy'), sites));
  assert.ok(!perms.canSeeInspection(sam, insp('s_hilltop', 'p_sam'), sites));
  assert.ok(!perms.canSeeInspection(sam, insp('s_riverside', 'p_luis'), sites), 'not someone else\'s inspection');
});

test('who can start inspections at a site', () => {
  assert.ok(perms.canRunAtSite(sam, 's_harbor', sites));
  assert.ok(!perms.canRunAtSite(sam, 's_hilltop', sites));
  assert.ok(perms.canRunAtSite(luis, 's_riverside', sites));
  assert.ok(!perms.canRunAtSite(luis, 's_hilltop', sites));
  assert.ok(perms.canRunAtSite(dana, 's_hilltop', sites));
  assert.ok(!perms.canRunAtSite(dana, 's_nowhere', sites));
});

test('only the inspector who started it (or an admin) edits an in-progress inspection', () => {
  const ip = insp('s_harbor', 'p_sam', 'in_progress');
  assert.ok(perms.canEditInspection(sam, ip, sites));
  assert.ok(perms.canEditInspection(dana, ip, sites));
  assert.ok(!perms.canEditInspection(amy, ip, sites), 'manager can view but not change Sam\'s answers');
  assert.ok(!perms.canEditInspection(sam, { ...ip, status: 'completed' }, sites), 'completed is read-only');
});

test('starting a scheduled inspection', () => {
  const due = insp('s_harbor', 'p_sam', 'due');
  assert.ok(perms.canStartInspection(sam, due, sites));
  assert.ok(perms.canStartInspection(amy, due, sites));
  assert.ok(!perms.canStartInspection(luis, due, sites));
  assert.ok(!perms.canStartInspection(sam, { ...due, status: 'missed' }, sites));
});

test('inactive people can do nothing', () => {
  const off = { ...dana, active: false };
  assert.ok(!perms.canSeeInspection(off, insp('s_harbor', 'p_sam'), sites));
  assert.ok(!perms.isAdmin(off));
  assert.equal(perms.visibleSiteIds(off, sites).size, 0);
});

test('admin-only screens', () => {
  for (const fn of ['canManageTemplates', 'canManagePeople', 'canManageSites', 'canManageSettings']) {
    assert.ok(perms[fn](dana));
    assert.ok(!perms[fn](luis));
    assert.ok(!perms[fn](sam));
  }
});

// ---- Phase 2: actions ----------------------------------------------------
const act = (site_id, assignee_id, extra = {}) => ({ site_id, assignee_id, status: 'open', ...extra });

test('actions: admins see and close all; managers their sites; inspectors only see their own', () => {
  for (const s of sites) {
    assert.ok(perms.canSeeAction(dana, act(s.id, 'p_amy'), sites));
    assert.ok(perms.canCloseAction(dana, act(s.id, 'p_amy'), sites));
  }
  assert.ok(perms.canCloseAction(luis, act('s_riverside', 'p_luis'), sites));
  assert.ok(!perms.canSeeAction(luis, act('s_harbor', 'p_amy'), sites));
  assert.ok(!perms.canCloseAction(luis, act('s_harbor', 'p_amy'), sites));
  assert.ok(!perms.canCloseAction(luis, act('s_harbor', 'p_luis'), sites), 'assignment alone does not let a manager close at another site');
  assert.ok(perms.canCloseAction(amy, act('s_hilltop', 'p_amy'), sites));
  assert.ok(perms.canSeeAction(sam, act('s_harbor', 'p_sam'), sites));
  assert.ok(!perms.canSeeAction(sam, act('s_harbor', 'p_amy'), sites));
  assert.ok(!perms.canSeeAction(sam, act('s_hilltop', 'p_sam'), sites), 'not at a site he is assigned to');
  assert.ok(!perms.canCloseAction(sam, act('s_harbor', 'p_sam'), sites));
  assert.ok(!perms.canSeeAction({ ...luis, active: false }, act('s_riverside', 'p_luis'), sites));
});

test('actions can be assigned to active people who work at the site; outbox is admin-only', () => {
  assert.ok(perms.canBeAssignedAt(sam, 's_harbor', sites));
  assert.ok(!perms.canBeAssignedAt(sam, 's_hilltop', sites));
  assert.ok(!perms.canBeAssignedAt(luis, 's_harbor', sites));
  assert.ok(perms.canBeAssignedAt(dana, 's_hilltop', sites));
  assert.ok(!perms.canBeAssignedAt({ ...amy, active: false }, 's_harbor', sites));
  assert.ok(perms.canSeeOutbox(dana));
  for (const p of [luis, amy, sam]) assert.ok(!perms.canSeeOutbox(p));
});

test('Phase 3: schedules and running the job are admin-only; "site closed" is for the site manager or an admin', () => {
  assert.ok(perms.canManageSchedules(dana));
  assert.ok(perms.canRunJobs(dana));
  for (const p of [luis, amy, sam]) {
    assert.ok(!perms.canManageSchedules(p));
    assert.ok(!perms.canRunJobs(p));
  }
  const due = (site_id) => ({ site_id, inspector_id: 'p_sam', status: 'due', schedule_id: 'sch' });
  assert.ok(perms.canMarkSiteClosed(amy, due('s_harbor'), sites));
  assert.ok(perms.canMarkSiteClosed(dana, due('s_harbor'), sites));
  assert.ok(!perms.canMarkSiteClosed(luis, due('s_harbor'), sites));
  assert.ok(!perms.canMarkSiteClosed(sam, due('s_harbor'), sites));
  assert.ok(perms.canMarkSiteClosed(luis, { ...due('s_riverside'), status: 'missed' }, sites));
  assert.ok(!perms.canMarkSiteClosed(luis, { ...due('s_riverside'), status: 'in_progress' }, sites));
  assert.ok(!perms.canMarkSiteClosed(luis, { ...due('s_riverside'), status: 'completed' }, sites));
  assert.ok(!perms.canMarkSiteClosed(luis, { ...due('s_riverside'), schedule_id: null }, sites), 'only scheduled inspections');
  assert.ok(!perms.canMarkSiteClosed({ ...luis, active: false }, due('s_riverside'), sites));
});

test('export (section 12): admins and managers only', () => {
  assert.ok(perms.canExport(dana));
  assert.ok(perms.canExport(luis));
  assert.ok(perms.canExport(amy));
  assert.ok(!perms.canExport(sam));
  assert.ok(!perms.canExport({ ...luis, active: false }));
  assert.ok(!perms.canExport(null));
});
