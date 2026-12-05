// Section 14 seed data. T is the moment the seed is loaded (read through the app clock).
import { newId, tx, dropAll } from './db.js';
import { DAY_MS } from './clock.js';

export const SEED_TEMPLATE = "Hi {contact_first_name}, you asked us about {theme_name}. It's now live. Thanks for telling us, it helped us decide. The {company_name} team";

export const SEED_PEOPLE = [
  { key: 'dana', name: 'Dana Ruiz', email: 'dana@northwind.example', is_admin: true, role: 'support lead' },
  { key: 'maya', name: 'Maya Chen', email: 'maya@northwind.example', is_admin: false, role: 'product' },
  { key: 'sam', name: 'Sam Okafor', email: 'sam@northwind.example', is_admin: false, role: 'product' },
  { key: 'jo', name: 'Jo Park', email: 'jo@northwind.example', is_admin: false, role: 'support' },
  { key: 'ben', name: 'Ben Cho', email: 'ben@northwind.example', is_admin: false, role: 'account manager' },
];

export const SEED_CUSTOMERS = [
  { key: 'acme', name: 'Acme Corp', domains: ['acme.example'], mrr_cents: 240000 },
  { key: 'ridgeway', name: 'Ridgeway', domains: ['ridgeway.example'], mrr_cents: 89000 },
  { key: 'olsen', name: 'Olsen & Co', domains: ['olsen.example'], mrr_cents: 14900 },
  { key: 'harbor', name: 'Harbor Studio', domains: ['harbor.example'], mrr_cents: 49000 },
];

// Wipe every table and load the seed. Returns the ids it created, keyed by the short names above.
export function loadSeed(db, clock) {
  dropAll(db);
  clock.resetOffset();
  const T = clock.now().getTime();
  const at = (days, hours = 0) => new Date(T - days * DAY_MS + hours * 3_600_000).toISOString();
  const ids = { person: {}, customer: {}, theme: {}, feedback: {}, change: {} };

  tx(db, () => {
    db.prepare('INSERT INTO settings (id, company_name, time_zone, follow_up_template) VALUES (1, ?, ?, ?)')
      .run('Northwind', 'America/New_York', SEED_TEMPLATE);

    const insPerson = db.prepare('INSERT INTO person (id, name, email, is_admin, active) VALUES (?, ?, ?, ?, 1)');
    for (const p of SEED_PEOPLE) {
      ids.person[p.key] = newId('per');
      insPerson.run(ids.person[p.key], p.name, p.email, p.is_admin ? 1 : 0);
    }
    const P = ids.person;

    const insCustomer = db.prepare('INSERT INTO customer (id, name, mrr_cents, archived) VALUES (?, ?, ?, 0)');
    const insDomain = db.prepare('INSERT INTO customer_domain (domain, customer_id, position) VALUES (?, ?, ?)');
    for (const c of SEED_CUSTOMERS) {
      ids.customer[c.key] = newId('cus');
      insCustomer.run(ids.customer[c.key], c.name, c.mrr_cents);
      c.domains.forEach((d, i) => insDomain.run(d, ids.customer[c.key], i));
    }
    const C = ids.customer;

    const event = db.prepare('INSERT INTO event (id, actor_id, feedback_id, theme_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const logEvent = (actor, type, { feedback = null, theme = null, data = null, when }) =>
      event.run(newId('evt'), actor, feedback, theme, type, data ? JSON.stringify(data) : null, when);

    // Themes (created when their first piece of feedback was linked).
    const insTheme = db.prepare('INSERT INTO theme (id, name, description, created_by, created_at) VALUES (?, ?, NULL, ?, ?)');
    const themes = [
      { key: 'sso', name: 'Single sign-on', by: P.jo, when: at(9, 1) },
      { key: 'csv', name: 'CSV export', by: P.maya, when: at(30, 1) },
      { key: 'slack', name: 'Slack alerts', by: P.sam, when: at(6, 1) },
    ];
    for (const t of themes) {
      ids.theme[t.key] = newId('thm');
      insTheme.run(ids.theme[t.key], t.name, t.by, t.when);
      logEvent(t.by, 'theme_created', { theme: ids.theme[t.key], data: { name: t.name }, when: t.when });
    }
    const TH = ids.theme;

    // Feedback F1 to F5. F1 (Ticket) and F3 (Email) arrived through the inbound endpoint (captured_by null).
    const insFeedback = db.prepare(`INSERT INTO feedback (id, customer_id, source, from_name, from_email, quote, received_at,
      captured_by, external_id, state, theme_id, dismiss_reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`);
    const feedback = [
      { key: 'F1', customer: C.acme, source: 'ticket', from_name: 'Priya Shah', from_email: 'priya@acme.example',
        quote: 'We need SSO before we can roll this out to the whole company.', days: 9, captured_by: null,
        external_id: 'seed-ticket-f1', theme: TH.sso, linker: P.jo },
      { key: 'F2', customer: C.acme, source: 'call', from_name: 'Tom Becker', from_email: 'tom@acme.example',
        quote: "IT keeps asking when we'll support SSO with Okta.", days: 4, captured_by: P.ben, theme: TH.sso, linker: P.ben },
      { key: 'F3', customer: C.ridgeway, source: 'email', from_name: 'Ella Brooks', from_email: 'ella@ridgeway.example',
        quote: 'Is there any way to export our project list to CSV?', days: 30, captured_by: null,
        external_id: 'seed-email-f3', theme: TH.csv, linker: P.maya },
      { key: 'F4', customer: C.olsen, source: 'in_app', from_name: 'Kim Olsen', from_email: 'kim@olsen.example',
        quote: 'Would love Slack alerts when a client approves something.', days: 6, captured_by: P.jo, theme: TH.slack, linker: P.sam },
      { key: 'F5', customer: C.harbor, source: 'call', from_name: 'Rosa Diaz', from_email: 'rosa@harbor.example',
        quote: 'Can our clients see a progress link without logging in?', days: 1, captured_by: P.ben, theme: null },
    ];
    for (const f of feedback) {
      const id = newId('fb');
      ids.feedback[f.key] = id;
      const received = at(f.days);
      insFeedback.run(id, f.customer, f.source, f.from_name, f.from_email, f.quote, received, f.captured_by,
        f.external_id ?? null, f.theme ? 'linked' : 'inbox', f.theme, received);
      if (f.captured_by) logEvent(f.captured_by, 'captured', { feedback: id, data: { source: f.source, customer_id: f.customer }, when: received });
      else logEvent(null, 'inbound_received', { feedback: id, data: { source: f.source, customer_id: f.customer, external_id: f.external_id }, when: received });
      if (f.theme) logEvent(f.linker, 'linked', { feedback: id, theme: f.theme, data: { from_theme_id: null }, when: at(f.days, 1) });
    }

    // Votes on Single sign-on: Acme Corp and Harbor Studio.
    const insVote = db.prepare('INSERT INTO vote (theme_id, customer_id, recorded_by, created_at) VALUES (?, ?, ?, ?)');
    insVote.run(TH.sso, C.acme, P.ben, at(4, 2));
    logEvent(P.ben, 'vote_added', { theme: TH.sso, data: { customer_id: C.acme }, when: at(4, 2) });
    insVote.run(TH.sso, C.harbor, P.ben, at(1, 2));
    logEvent(P.ben, 'vote_added', { theme: TH.sso, data: { customer_id: C.harbor }, when: at(1, 2) });

    // Promotion and status history.
    const insChange = db.prepare('INSERT INTO status_change (id, theme_id, from_status, to_status, note, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const change = (key, theme, from, to, note, actor, when, owner = null) => {
      const id = newId('sc');
      ids.change[key] = id;
      insChange.run(id, theme, from, to, note, actor, when);
      if (from === null) logEvent(actor, 'promoted', { theme, data: { owner_id: owner, status_change_id: id }, when });
      else logEvent(actor, 'status_changed', { theme, data: { from, to, note, status_change_id: id }, when });
      return id;
    };
    // Single sign-on: promoted T-3 by Maya with Sam as owner, then Planned T-2 by Sam.
    db.prepare("UPDATE theme SET promoted_at = ?, owner_id = ?, status = 'planned' WHERE id = ?").run(at(3), P.sam, TH.sso);
    change('sso_promoted', TH.sso, null, 'under_review', 'Promoted to the roadmap', P.maya, at(3), P.sam);
    change('sso_planned', TH.sso, 'under_review', 'planned', 'Scheduled for this quarter', P.sam, at(2));
    // CSV export: promoted T-28 by Maya (owner), In progress T-14, Shipped T-1.
    db.prepare("UPDATE theme SET promoted_at = ?, owner_id = ?, status = 'shipped' WHERE id = ?").run(at(28), P.maya, TH.csv);
    change('csv_promoted', TH.csv, null, 'under_review', 'Promoted to the roadmap', P.maya, at(28), P.maya);
    change('csv_in_progress', TH.csv, 'under_review', 'in_progress', 'Started', P.maya, at(14));
    change('csv_shipped', TH.csv, 'in_progress', 'shipped', 'Released in version 2.14', P.maya, at(1));

    // CSV export's shipment has one pending follow-up: Ridgeway.
    db.prepare("INSERT INTO follow_up (id, theme_id, shipped_change_id, customer_id, status) VALUES (?, ?, ?, ?, 'pending')")
      .run(newId('fu'), TH.csv, ids.change.csv_shipped, C.ridgeway);
  });

  return ids;
}

export function isSeeded(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get()
    && !!db.prepare('SELECT 1 FROM settings WHERE id = 1').get();
}
