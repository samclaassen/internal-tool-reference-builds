'use strict';
// R6 and the role table (section 4). Pure functions; the server calls these
// on every request that reads or changes data.

function isAdmin(p) { return Boolean(p && p.active && p.role === 'admin'); }

// Sites a manager manages: sites whose manager is them, plus their site_ids.
function managedSiteIds(person, sites) {
  const ids = new Set();
  if (!person || person.role !== 'manager') return ids;
  for (const s of sites) if (s.manager_id === person.id) ids.add(s.id);
  for (const id of person.site_ids || []) if (sites.some((s) => s.id === id)) ids.add(id);
  return ids;
}

// Sites a person can see.
function visibleSiteIds(person, sites) {
  if (!person || !person.active) return new Set();
  if (person.role === 'admin') return new Set(sites.map((s) => s.id));
  if (person.role === 'manager') return managedSiteIds(person, sites);
  return new Set((person.site_ids || []).filter((id) => sites.some((s) => s.id === id)));
}

// Who may start an inspection at a site.
function canRunAtSite(person, siteId, sites) {
  if (!person || !person.active) return false;
  if (!sites.some((s) => s.id === siteId)) return false;
  return visibleSiteIds(person, sites).has(siteId);
}

// R6: admins see everything; managers see inspections at their sites;
// inspectors see their own inspections at sites they are assigned to.
function canSeeInspection(person, insp, sites) {
  if (!person || !person.active || !insp) return false;
  if (person.role === 'admin') return true;
  if (person.role === 'manager') return managedSiteIds(person, sites).has(insp.site_id);
  return insp.inspector_id === person.id && (person.site_ids || []).includes(insp.site_id);
}

// Starting a scheduled (due) inspection.
function canStartInspection(person, insp, sites) {
  return insp && insp.status === 'due' && canSeeInspection(person, insp, sites) && canRunAtSite(person, insp.site_id, sites);
}

// Changing answers: the inspector who started it (still allowed at the site), or an admin.
function canEditInspection(person, insp, sites) {
  if (!insp || insp.status !== 'in_progress') return false;
  if (!canSeeInspection(person, insp, sites)) return false;
  if (person.role === 'admin') return true;
  return insp.inspector_id === person.id && canRunAtSite(person, insp.site_id, sites);
}

// ---- Actions (section 4, R4) ---------------------------------------------
// Admins see every action; managers see actions at their sites; inspectors
// see the actions assigned to them (at sites they are assigned to, R6).
function canSeeAction(person, action, sites) {
  if (!person || !person.active || !action) return false;
  if (person.role === 'admin') return true;
  if (person.role === 'manager') return managedSiteIds(person, sites).has(action.site_id);
  return action.assignee_id === person.id && (person.site_ids || []).includes(action.site_id);
}

// Closing and assigning: admins, and managers of the action's site (role table).
function canCloseAction(person, action, sites) {
  if (!person || !person.active || !action) return false;
  if (person.role === 'admin') return true;
  return person.role === 'manager' && managedSiteIds(person, sites).has(action.site_id);
}
const canAssignAction = canCloseAction;

// Who an action at a site can be assigned to: active people who work there.
function canBeAssignedAt(person, siteId, sites) {
  if (!person || !person.active) return false;
  if (!sites.some((s) => s.id === siteId)) return false;
  return visibleSiteIds(person, sites).has(siteId);
}

// Section 13: the manager (of the site) or an admin can mark a scheduled
// inspection that hasn't been started "site closed".
function canMarkSiteClosed(person, insp, sites) {
  if (!person || !person.active || !insp || !insp.schedule_id) return false;
  if (insp.status !== 'due' && insp.status !== 'missed') return false;
  if (person.role === 'admin') return true;
  return person.role === 'manager' && managedSiteIds(person, sites).has(insp.site_id);
}

const canSeeOutbox = isAdmin;
// Section 12: admins and managers export (managers only their sites' data).
function canExport(p) { return Boolean(p && p.active && (p.role === 'admin' || p.role === 'manager')); }
// Schedules are admin-only (section 4: admins do "schedules"; section 9 screen 6).
const canManageSchedules = isAdmin;
// Running the hourly job by hand (outside the development controls).
const canRunJobs = isAdmin;
const canManageTemplates = isAdmin;
const canManagePeople = isAdmin;
const canManageSites = isAdmin;
const canManageSettings = isAdmin;

module.exports = {
  isAdmin, managedSiteIds, visibleSiteIds, canRunAtSite, canSeeInspection, canStartInspection,
  canEditInspection, canMarkSiteClosed, canManageSchedules, canRunJobs, canSeeAction, canCloseAction, canAssignAction, canBeAssignedAt, canSeeOutbox, canExport, canManageTemplates, canManagePeople, canManageSites, canManageSettings,
};
