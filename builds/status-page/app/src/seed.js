// Section 14 seed data. Dates are relative to the seed day ("today" in the page time zone when the
// seed is loaded). The blueprint's examples assume the seed day is Thursday, October 15, 2026.
import { recreateDataTables, transaction, setState, getState } from './db.js';
import { setClockOffset } from './clock.js';
import { zonedParts, zonedToUtc, toIso, formatWindow } from './time.js';
import { newId, randomToken, setComponentStatus, recordInitialStatus, writeEvent } from './model.js';
import { enqueueEmail } from './outbox.js';
import { maintenanceEmail } from './emails.js';
import { makeConfirmToken } from './subscribers.js';

export const SEED_TZ = 'America/Chicago';

export const SEED_IDS = {
  team: { nadia: 'tm_nadia', owen: 'tm_owen', ivy: 'tm_ivy' },
  groups: { app: 'grp_app', delivery: 'grp_delivery' },
  components: {
    dashboard: 'cmp_dashboard',
    api: 'cmp_api',
    webhooks: 'cmp_webhooks',
    email: 'cmp_email_delivery',
    payments: 'cmp_payments',
  },
  templates: { api: 'tpl_elevated_api_errors', email: 'tpl_email_delays', payments: 'tpl_payments_unavailable' },
  incidents: { inc13: 'inc_0013', inc14: 'inc_0014' },
  maintenances: { m3: 'mnt_0003' },
};

// The confirmation token carries its issue time (R8's 7-day expiry); see subscribers.js.
export { makeConfirmToken };

export function seedDatabase(db, { now = Date.now(), baseUrl = process.env.BASE_URL || 'http://localhost:3100' } = {}) {
  const tz = SEED_TZ;
  const D = zonedParts(now, tz);
  // Wall-clock time on the seed day + dayOffset, in the page time zone.
  const at = (dayOffset, h, m = 0) => zonedToUtc(D.year, D.month, D.day + dayOffset, h, m, tz);
  const { team, groups, components: C, templates: T, incidents: I, maintenances: M } = SEED_IDS;

  transaction(db, () => {
    db.prepare(
      'INSERT INTO settings (id, page_name, company_name, logo, time_zone, support_url, from_email) VALUES (1, ?, ?, ?, ?, ?, ?)',
    ).run('Larkspur status', 'Larkspur', null, tz, 'https://larkspur.example/support', 'status@larkspur.example');

    const addMember = db.prepare('INSERT INTO team_members (id, name, email, role, active) VALUES (?, ?, ?, ?, 1)');
    addMember.run(team.nadia, 'Nadia Brooks', 'nadia@larkspur.example', 'admin');
    addMember.run(team.owen, 'Owen Price', 'owen@larkspur.example', 'responder');
    addMember.run(team.ivy, 'Ivy Chen', 'ivy@larkspur.example', 'responder');

    const addGroup = db.prepare('INSERT INTO component_groups (id, name, position) VALUES (?, ?, ?)');
    addGroup.run(groups.app, 'App', 1);
    addGroup.run(groups.delivery, 'Delivery', 2);

    const addTemplate = db.prepare('INSERT INTO templates (id, name, title, message, components) VALUES (?, ?, ?, ?, ?)');
    addTemplate.run(
      T.api,
      'Elevated API errors',
      'Elevated API error rates',
      "We're investigating increased error rates on API requests and will post an update within 30 minutes.",
      JSON.stringify([{ component_id: C.api, status: 'partial_outage' }]),
    );
    addTemplate.run(
      T.email,
      'Email delays',
      'Delayed invoice emails',
      "Invoice emails are being sent with a delay. They are queued, not lost, and we'll post an update within 30 minutes.",
      JSON.stringify([{ component_id: C.email, status: 'degraded_performance' }]),
    );
    addTemplate.run(
      T.payments,
      'Payments unavailable',
      'Payments unavailable',
      "Card payments can't be processed right now. We're investigating with our payment processor and will post an update within 30 minutes.",
      JSON.stringify([{ component_id: C.payments, status: 'major_outage' }]),
    );

    // All components were created more than 90 days ago and are operational now.
    const createdAt = at(-120, 9, 0);
    const addComponent = db.prepare(
      `INSERT INTO components (id, name, description, group_id, position, status, created_at, hidden, automation_token, auto_publish, template_id)
       VALUES (?, ?, ?, ?, ?, 'operational', ?, 0, ?, 0, ?)`,
    );
    const comps = [
      [C.dashboard, 'Dashboard', null, groups.app, 1, null],
      [C.api, 'API', null, groups.app, 2, T.api],
      [C.webhooks, 'Webhooks', null, groups.app, 3, null],
      [C.email, 'Email delivery', null, groups.delivery, 1, T.email],
      [C.payments, 'Payments', 'Processed by Stripe', groups.delivery, 2, T.payments],
    ];
    for (const [id, name, desc, group, pos, tpl] of comps) {
      addComponent.run(id, name, desc, group, pos, toIso(createdAt), randomToken(24), tpl);
      recordInitialStatus(db, { componentId: id, at: createdAt, actor: team.nadia });
      writeEvent(db, { at: createdAt, actor: team.nadia, type: 'component.created', data: { component_id: id, name } });
    }

    const addIncident = db.prepare(
      'INSERT INTO incidents (id, number, title, status, impact, started_at, resolved_at, postmortem, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)',
    );
    const addUpdate = db.prepare(
      'INSERT INTO incident_updates (id, incident_id, status, message, component_statuses, notify, published_at, author_id) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
    );

    const seedIncident = ({ id, number, title, impact, author, componentId, outage, updates }) => {
      const startedAt = updates[0].at;
      const resolvedAt = updates[updates.length - 1].at;
      addIncident.run(id, number, title, 'resolved', impact, toIso(startedAt), toIso(resolvedAt), author);
      writeEvent(db, { at: startedAt, actor: author, type: 'incident.created', data: { incident: number, title } });
      for (const u of updates) {
        const compStatus = u.status === 'resolved' ? 'operational' : outage;
        addUpdate.run(
          newId('upd'),
          id,
          u.status,
          u.message,
          JSON.stringify([{ component_id: componentId, status: compStatus }]),
          toIso(u.at),
          author,
        );
        setComponentStatus(db, { componentId, status: compStatus, at: u.at, actor: author, incidentId: id });
        writeEvent(db, {
          at: u.at,
          actor: author,
          type: u === updates[0] ? 'incident.published' : u.status === 'resolved' ? 'incident.resolved' : 'incident.updated',
          data: { incident: number, status: u.status, components: { [componentId]: compStatus } },
        });
      }
    };

    // INC-0013: API major outage 09:00 to 09:42, 27 days before the seed day (Fri Sep 18 in the examples).
    seedIncident({
      id: I.inc13,
      number: 'INC-0013',
      title: 'API errors for some requests',
      impact: 'major',
      author: team.ivy,
      componentId: C.api,
      outage: 'major_outage',
      updates: [
        { at: at(-27, 9, 0), status: 'investigating', message: "We're seeing errors on a share of API requests and are investigating." },
        { at: at(-27, 9, 18), status: 'identified', message: "A database connection limit was reached after a configuration change. We're rolling it back." },
        { at: at(-27, 9, 30), status: 'monitoring', message: "The change is rolled back and error rates are back to normal. We're monitoring." },
        { at: at(-27, 9, 42), status: 'resolved', message: 'This incident has been resolved.' },
      ],
    });

    // INC-0014: Email delivery partial outage 13:10 to 16:10, 13 days before the seed day (Fri Oct 2).
    seedIncident({
      id: I.inc14,
      number: 'INC-0014',
      title: 'Invoice emails delayed',
      impact: 'minor',
      author: team.owen,
      componentId: C.email,
      outage: 'partial_outage',
      updates: [
        { at: at(-13, 13, 10), status: 'investigating', message: "Invoice emails are being sent with a delay. We're investigating." },
        { at: at(-13, 13, 40), status: 'identified', message: 'Our email provider is working through a backlog; invoice emails are queued, not lost.' },
        { at: at(-13, 15, 20), status: 'monitoring', message: "The backlog has cleared and new invoice emails are going out normally. We're monitoring." },
        { at: at(-13, 16, 10), status: 'resolved', message: 'This incident has been resolved.' },
      ],
    });

    // M-0003: Database upgrade, 3 days after the seed day, 02:00 to 03:00, Dashboard and API.
    const mStart = at(3, 2, 0);
    const mEnd = at(3, 3, 0);
    const mMessage =
      "We're upgrading our main database. The dashboard and API may be briefly unavailable during this window.";
    db.prepare(
      'INSERT INTO maintenances (id, number, title, message, starts_at, ends_at, components, status, notify) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)',
    ).run(M.m3, 'M-0003', 'Database upgrade', mMessage, toIso(mStart), toIso(mEnd), JSON.stringify([C.dashboard, C.api]), 'scheduled');
    const scheduledAt = at(-4, 10, 0);
    writeEvent(db, {
      at: scheduledAt,
      actor: team.owen,
      type: 'maintenance.scheduled',
      data: { maintenance: 'M-0003', maintenance_id: M.m3, title: 'Database upgrade', starts_at: toIso(mStart), ends_at: toIso(mEnd), notify: true, emails: 3 },
    });

    // Subscribers: four confirmed, one pending.
    const addSub = db.prepare(
      `INSERT INTO subscribers (id, email, all_components, component_ids, confirm_token, confirmed_at, manage_token, unsubscribed_at, created_ip)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    );
    const subs = [
      ['sam@clientco.example', true, [], at(-60, 11, 0)],
      ['lee@agency.example', false, [C.api, C.webhooks], at(-45, 15, 30)],
      ['ana@studio.example', true, [], at(-30, 8, 15)],
      ['jo@freelance.example', false, [C.email], at(-20, 17, 45)],
      ['max@pending.example', true, [], null],
    ];
    const manageTokens = {};
    for (const [email, all, ids, confirmedAt] of subs) {
      const manage = randomToken(24);
      manageTokens[email] = manage;
      const confirmToken = confirmedAt ? null : makeConfirmToken(at(-1, 12, 0));
      addSub.run(newId('sub'), email, all ? 1 : 0, JSON.stringify(ids), confirmToken, confirmedAt ? toIso(confirmedAt) : null, manage);
    }

    // "The scheduled email has already gone out": the outbox holds it for the confirmed subscribers
    // of Dashboard or API (sam, lee, ana). No provider is configured, so status is "logged".
    const settings = { page_name: 'Larkspur status', company_name: 'Larkspur', time_zone: tz };
    for (const email of ['sam@clientco.example', 'lee@agency.example', 'ana@studio.example']) {
      const manage = `${baseUrl}/subscription/${manageTokens[email]}`;
      const unsub = `${baseUrl}/unsubscribe/${manageTokens[email]}`;
      const content = maintenanceEmail({
        settings,
        baseUrl,
        kind: 'scheduled',
        m: { number: 'M-0003', title: 'Database upgrade', message: mMessage, startsAt: mStart, endsAt: mEnd, componentNames: ['Dashboard', 'API'] },
        at: scheduledAt,
        manageLink: manage,
        unsubscribeLink: unsub,
      });
      const id = enqueueEmail(db, {
        kind: 'maintenance_scheduled',
        to: email,
        subject: content.subject,
        body: content.body,
        headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        ref: `maintenance:${M.m3}:scheduled`,
        at: scheduledAt,
      });
      db.prepare("UPDATE notifications SET status = 'logged' WHERE id = ?").run(id);
    }

    // Links in emails written later use the same base URL unless the app learns or is given another.
    if (!getState(db, 'base_url', null)) setState(db, 'base_url', baseUrl.replace(/\/+$/, ''));
    setState(db, 'next_incident_number', 15);
    setState(db, 'next_maintenance_number', 4);
    setState(db, 'seeded_at', toIso(now));
  });
}

// "Reset to seed data": wipe the business tables, reload the seed, and set the clock back to real time.
export function resetToSeed(db, opts = {}) {
  setClockOffset(db, 0);
  recreateDataTables(db);
  seedDatabase(db, { now: Date.now(), ...opts });
}

export function ensureSeeded(db, opts = {}) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM settings').get();
  if (row.n === 0) seedDatabase(db, { now: Date.now(), ...opts });
}
