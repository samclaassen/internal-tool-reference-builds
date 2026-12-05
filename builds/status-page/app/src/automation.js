// R10: the automation webhook for monitoring tools.
//
// POST /api/automation/<component_id> with the header X-Status-Token and a JSON body {"status": "..."}
// using one of the four non-maintenance statuses. A wrong or missing token returns 401 and changes
// nothing. A status equal to the last one reported is ignored.
//   auto_publish off (default): a problem status creates one draft incident from the component's
//     template and emails the team; the public page does not change. A later "operational" emails the
//     team that the monitor reports recovery and leaves the draft for a person.
//   auto_publish on: a problem status sets the status and publishes the incident; "operational"
//     resolves the incident automation opened.
// Every accepted report writes an "automation.reported" event (R12, actor "automation"); the incident
// actions it triggers write their own events with the same actor.
import crypto from 'node:crypto';
import { transaction } from './db.js';
import { getComponent, getSettings, getBaseUrl, writeEvent, parseJson, randomToken } from './model.js';
import {
  INCIDENT_COMPONENT_STATUSES,
  getIncident,
  getIncidentByNumber,
  getDraftUpdate,
  createIncident,
  saveDraft,
  publishIncident,
  postUpdate,
  resolveIncident,
} from './incidents.js';
import { enqueueEmail } from './outbox.js';
import { automationEmail } from './emails.js';
import { STATUS_LABELS } from './status.js';
import { invalid, forbidden, notFound } from './rules.js';

// The four statuses a monitor may report (under maintenance is set only by maintenance).
export const AUTOMATION_STATUSES = INCIDENT_COMPONENT_STATUSES;
export const PROBLEM_STATUSES = AUTOMATION_STATUSES.filter((s) => s !== 'operational');

// The actor used for incidents, updates, status changes and events made by automation.
export const AUTOMATION_ACTOR = Object.freeze({ id: 'automation', name: 'automation', role: 'automation', active: 1 });

// Incident impact for an incident opened by automation (templates carry no impact).
export const AUTOMATION_IMPACT = { degraded_performance: 'minor', partial_outage: 'minor', major_outage: 'major' };

export const automationPath = (componentId) => `/api/automation/${componentId}`;

// Constant-time token comparison (hashing first makes the lengths equal).
export function tokenMatches(component, given) {
  if (!component || !component.automation_token || typeof given !== 'string' || !given) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(component.automation_token).digest();
  return crypto.timingSafeEqual(a, b);
}

// The last status the monitor reported for a component (from the append-only event log), or null.
export function lastReport(db, componentId) {
  const row = db
    .prepare(
      "SELECT at, data FROM events WHERE type = 'automation.reported' AND json_extract(data, '$.component_id') = ? ORDER BY rowid DESC LIMIT 1",
    )
    .get(componentId);
  if (!row) return null;
  const d = parseJson(row.data, {});
  return { status: d.status, at: row.at, action: d.action, incident: d.incident || null };
}

// The incident automation opened for this component, while it is still a draft or open; else null.
export function automationIncident(db, componentId) {
  const row = db
    .prepare(
      "SELECT data FROM events WHERE type = 'automation.reported' AND json_extract(data, '$.component_id') = ? AND json_extract(data, '$.opened') IS NOT NULL ORDER BY rowid DESC LIMIT 1",
    )
    .get(componentId);
  if (!row) return null;
  const number = parseJson(row.data, {}).opened;
  const inc = getIncidentByNumber(db, number);
  if (!inc || inc.status === 'resolved') return null;
  return inc;
}

function templateFor(db, component) {
  if (!component.template_id) return null;
  return db.prepare('SELECT * FROM templates WHERE id = ?').get(component.template_id) || null;
}

// The template's components (visible ones only), with this component set to the reported status.
function withReportedStatus(db, entries, componentId, status) {
  const out = [];
  for (const cs of entries || []) {
    if (cs.component_id === componentId) continue;
    const c = getComponent(db, cs.component_id);
    if (c && !c.hidden && AUTOMATION_STATUSES.includes(cs.status)) out.push({ component_id: cs.component_id, status: cs.status });
  }
  return [{ component_id: componentId, status }, ...out];
}

function draftInputFromTemplate(db, component, status) {
  const t = templateFor(db, component);
  const label = STATUS_LABELS[status].toLowerCase();
  return {
    template: t,
    input: {
      title: t ? t.title : `${component.name}: ${label}`,
      impact: AUTOMATION_IMPACT[status] || 'minor',
      status: 'investigating',
      message: t ? t.message : `Our monitoring reports ${label} for ${component.name}. We're investigating and will post an update soon.`,
      notify: true,
      components: withReportedStatus(db, t ? parseJson(t.components, []) : [], component.id, status),
    },
  };
}

function draftAsInput(db, inc, componentId, status) {
  const draft = getDraftUpdate(db, inc.id);
  return {
    title: inc.title,
    impact: inc.impact,
    status: draft?.status || 'investigating',
    message: draft?.message || `Our monitoring reports a problem with ${getComponent(db, componentId)?.name}.`,
    notify: draft ? !!draft.notify : true,
    components: withReportedStatus(db, draft?.component_statuses || [], componentId, status),
  };
}

// Section 10: "Automation reports a problem or a recovery" emails every active team member.
// Written in its own savepoint so a failure never blocks the report.
function emailTeam(db, { component, status, number, kind, templateName, resultStatus, now }) {
  try {
    return transaction(db, () => {
      const settings = getSettings(db);
      const base = getBaseUrl(db);
      const email = automationEmail({ settings, baseUrl: base, componentName: component.name, status, number, kind, templateName, resultStatus });
      const team = db.prepare('SELECT * FROM team_members WHERE active = 1 ORDER BY name').all();
      for (const m of team) enqueueEmail(db, { kind: 'automation_alert', to: m.email, subject: email.subject, body: email.body, at: now });
      return team.length;
    });
  } catch (err) {
    console.error('[automation] team email failed; the report went ahead without it', err);
    return 0;
  }
}

// Handles one monitor report. Throws RuleError (not_found 404, forbidden 401/409, invalid 400).
// Returns a plain object for the JSON response.
export function handleReport(db, { componentId, token, status, now }) {
  const component = getComponent(db, componentId);
  if (!component) throw notFound('Unknown component.');
  if (!tokenMatches(component, token)) {
    const err = forbidden('Missing or wrong X-Status-Token header.');
    err.httpStatus = 401;
    throw err;
  }
  if (!AUTOMATION_STATUSES.includes(status)) {
    throw invalid(`"status" must be one of ${AUTOMATION_STATUSES.join(', ')}.`);
  }
  if (component.hidden) {
    const err = forbidden(`${component.name} is hidden from the public page, so automation is paused for it.`);
    err.httpStatus = 409;
    throw err;
  }

  return transaction(db, () => {
    const c = getComponent(db, componentId);
    const last = lastReport(db, componentId);
    const previous = last ? last.status : 'operational';
    if (status === previous) {
      return {
        ok: true,
        ignored: true,
        reason: last ? `${status} is the same as the last status reported.` : 'operational is the starting status; nothing was reported before.',
        component: c.name,
        status,
        incident: automationIncident(db, componentId)?.number || null,
        public_status: c.status,
      };
    }

    const autoPublish = !!c.auto_publish;
    const current = automationIncident(db, componentId);
    let action;
    let incident = current;
    let opened = null;
    let templateName = null;
    let emailKind;

    if (status !== 'operational') {
      if (!current) {
        const { template, input } = draftInputFromTemplate(db, c, status);
        templateName = template?.name || null;
        incident = createIncident(db, { member: AUTOMATION_ACTOR, now, input, templateId: template?.id || null, publish: autoPublish });
        opened = incident.number;
        action = autoPublish ? 'published' : 'draft_created';
        emailKind = action;
      } else if (current.status === 'draft') {
        const input = draftAsInput(db, current, componentId, status);
        if (autoPublish) {
          incident = publishIncident(db, current.id, { member: AUTOMATION_ACTOR, now, input });
          action = 'published';
        } else {
          incident = saveDraft(db, current.id, { member: AUTOMATION_ACTOR, now, input });
          action = 'draft_updated';
        }
        emailKind = action;
      } else if (autoPublish) {
        incident = postUpdate(db, current.id, {
          member: AUTOMATION_ACTOR,
          now,
          input: {
            status: current.status,
            message: `Our monitoring now reports ${STATUS_LABELS[status].toLowerCase()} for ${c.name}. We're still working on it.`,
            notify: true,
            components: [{ component_id: componentId, status }],
          },
        });
        action = 'updated';
        emailKind = 'updated';
      } else {
        action = 'reported_only';
        emailKind = 'open_unchanged';
      }
    } else if (!current) {
      action = 'recovery_reported';
      emailKind = 'none';
    } else if (current.status === 'draft') {
      action = 'recovery_reported';
      emailKind = 'draft_waiting';
    } else if (autoPublish) {
      incident = resolveIncident(db, current.id, {
        member: AUTOMATION_ACTOR,
        now,
        message: `Our monitoring reports that ${c.name} has recovered. This incident has been resolved.`,
        notify: true,
      });
      action = 'resolved';
      emailKind = 'resolved';
    } else {
      action = 'recovery_reported';
      emailKind = 'open_unchanged';
    }

    const after = getComponent(db, componentId);
    const number = incident ? incident.number : null;
    writeEvent(db, {
      at: now,
      actor: 'automation',
      type: 'automation.reported',
      data: {
        component_id: componentId,
        component: c.name,
        status,
        previous,
        auto_publish: autoPublish,
        action,
        incident: number,
        ...(opened ? { opened } : {}),
        public_status: { from: c.status, to: after.status },
      },
    });
    const team = emailTeam(db, { component: c, status, number, kind: emailKind, templateName, resultStatus: after.status, now });
    const finalInc = incident ? getIncident(db, incident.id) : null;
    return {
      ok: true,
      ignored: false,
      component: c.name,
      status,
      previous,
      auto_publish: autoPublish,
      action,
      incident: number,
      incident_status: finalInc ? finalInc.status : null,
      public_status: after.status,
      public_page_changed: after.status !== c.status || action === 'published' || action === 'updated' || action === 'resolved',
      team_emails: team,
    };
  });
}

// ---------- Automation screen actions (admins) ----------
export function saveAutomationSettings(db, componentId, { member, now, autoPublish, templateId }) {
  return transaction(db, () => {
    const c = getComponent(db, componentId);
    if (!c) throw notFound('That component does not exist.');
    const tpl = templateId ? db.prepare('SELECT id, name FROM templates WHERE id = ?').get(templateId) : null;
    if (templateId && !tpl) throw invalid('Choose a template that exists.');
    const next = { auto_publish: autoPublish ? 1 : 0, template_id: tpl ? tpl.id : null };
    if (next.auto_publish === c.auto_publish && next.template_id === (c.template_id || null)) return false;
    db.prepare('UPDATE components SET auto_publish = ?, template_id = ? WHERE id = ?').run(next.auto_publish, next.template_id, componentId);
    const oldTpl = c.template_id ? db.prepare('SELECT name FROM templates WHERE id = ?').get(c.template_id)?.name || null : null;
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'automation.settings_changed',
      data: {
        component_id: componentId,
        component: c.name,
        from: { auto_publish: !!c.auto_publish, template: oldTpl },
        to: { auto_publish: !!next.auto_publish, template: tpl ? tpl.name : null },
      },
    });
    return true;
  });
}

// A new secret token; the old one stops working at once. The token itself is never logged.
export function regenerateToken(db, componentId, { member, now }) {
  return transaction(db, () => {
    const c = getComponent(db, componentId);
    if (!c) throw notFound('That component does not exist.');
    db.prepare('UPDATE components SET automation_token = ? WHERE id = ?').run(randomToken(24), componentId);
    writeEvent(db, { at: now, actor: member.id, type: 'automation.token_regenerated', data: { component_id: componentId, component: c.name } });
    return getComponent(db, componentId);
  });
}
