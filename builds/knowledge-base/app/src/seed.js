// Seed data from section 15 of the blueprint. This is the one script used by both
// `npm run seed` (scripts/seed.js) and the development toolbar's "Reset to seed data".
import { createHash } from 'node:crypto';
import { wipe, tx, setMeta } from './db.js';
import { DEV_CLOCK_KEY } from './clock.js';
import { zonedToUtcMs, isoZ, localDate, addDays } from './time.js';

const TZ = 'America/New_York';

/** Stable UUID-shaped IDs for seed rows, so links survive a reset. */
export function seedId(key) {
  const h = createHash('sha1').update(`pinecrest-seed:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Seed actions happen at 10:00 New York time unless a time is given. */
const at = (date, time = '10:00') => isoZ(zonedToUtcMs(date, time, TZ));

const TEAMS = ['Operations', 'Engineering', 'Sales', 'Support', 'Design'];

// [key, name, email, team, is_admin, slack_user_id, active]
const PEOPLE = [
  ['dana', 'Dana Ruiz', 'dana@pinecrest.example', 'Operations', 1, 'U0DANA', 1],
  ['ana', 'Ana Lima', 'ana@pinecrest.example', 'Operations', 0, 'U0ANA', 1],
  ['ben', 'Ben Cho', 'ben@pinecrest.example', 'Operations', 1, 'U0BEN', 1],
  ['sam', 'Sam Okafor', 'sam@pinecrest.example', 'Engineering', 0, 'U0SAM', 1],
  ['jo', 'Jo Park', 'jo@pinecrest.example', 'Engineering', 0, 'U0JO', 1],
  ['rosa', 'Rosa Quinn', 'rosa@pinecrest.example', 'Sales', 0, 'U0ROSA', 1],
  ['lee', 'Lee Park', 'lee@pinecrest.example', 'Sales', 0, 'U0LEE', 1],
  ['priya', 'Priya Nair', 'priya@pinecrest.example', 'Support', 0, 'U0PRIYA', 1],
  ['tom', 'Tom Bennett', 'tom@pinecrest.example', 'Support', 0, 'U0TOM', 1],
  ['maya', 'Maya Chen', 'maya@pinecrest.example', 'Design', 0, null, 1],
  ['kai', 'Kai Brooks', 'kai@pinecrest.example', 'Operations', 0, null, 0],
];

// [key, name, visibility, teams, editors (in the order listed)]
const COLLECTIONS = [
  ['it', 'IT & Accounts', 'everyone', [], ['ben', 'sam', 'kai']],
  ['people', 'People & Policies', 'everyone', [], ['ana', 'dana']],
  ['sales', 'Sales playbook', 'teams', ['Sales'], ['rosa', 'lee']],
  ['finance', 'Finance', 'teams', ['Operations'], ['ana']],
];

const lines = (s) => s.split(' / ').join('\n');

// Cards. `published` is the date of version 1 (published, and for most cards verified, by the owner).
const CARDS = [
  {
    n: 101, coll: 'it', status: 'published', owner: 'ben', interval: 90,
    title: 'How do I connect to the VPN?', questions: ['VPN not working', 'Tailscale setup'], tags: ['vpn', 'remote'],
    body: lines("Install Tailscale from tailscale.com/download. / Sign in with your company Google account. / If your laptop isn't listed, message Ben Cho."),
    versions: [
      { by: 'ben', at: at('2026-07-06'), body: lines('Install Cisco AnyConnect from the Self Service app. / Sign in with your company email and password.'), verified: false },
      { by: 'ben', at: at('2026-10-13'), note: 'Moved from Cisco AnyConnect to Tailscale', verified: true },
    ],
    flags: [{ by: 'priya', at: at('2026-10-12', '15:00'), reason: 'Cisco AnyConnect stopped working for me.', resolvedBy: 'ben', resolvedAt: at('2026-10-13'), resolution: 'verified' }],
    follows: ['jo', 'lee'],
  },
  {
    n: 102, coll: 'it', status: 'published', owner: 'ben', interval: 180,
    title: 'How do I reset my laptop password?', questions: ['Locked out of my laptop'], tags: ['laptop', 'password'],
    body: lines('Restart the laptop and click Forgot password on the sign-in screen. / If that fails, message Ben Cho.'),
    versions: [{ by: 'ben', at: at('2026-07-20'), verified: true }],
  },
  {
    n: 103, coll: 'it', status: 'published', owner: 'ben', interval: 30,
    title: 'What is the office Wi-Fi password?', questions: [], tags: ['wifi', 'office'],
    body: lines('The network is Pinecrest-Guest. / The password is on the board by reception and changes on the first Monday of each month.'),
    versions: [{ by: 'ben', at: at('2026-09-04'), verified: true }],
  },
  {
    n: 104, coll: 'it', status: 'published', owner: 'ben', interval: 90,
    title: 'Who approves software purchases?', questions: ['Can I buy a software subscription?'], tags: ['software', 'purchasing'],
    body: lines('Under $500 a year: your team lead approves. / $500 a year or more: send the quote to Ana Lima in Finance.'),
    versions: [
      { by: 'ben', at: at('2026-08-03'), body: lines('Your team lead approves software purchases. / Send receipts to Ana Lima.'), verified: true },
      { by: 'sam', at: at('2026-10-13', '11:30'), note: 'Added the $500 yearly limit', verified: false },
    ],
  },
  {
    n: 105, coll: 'people', status: 'published', owner: 'ana', interval: 90,
    title: 'How do I submit an expense?', questions: ['How do I get reimbursed?'], tags: ['expenses', 'reimbursement'],
    body: lines('Upload the receipt in Brex within 30 days. / Meals are reimbursed up to $50 per person.'),
    versions: [{ by: 'ana', at: at('2026-09-14'), verified: true }],
    flags: [{ by: 'jo', at: at('2026-10-12'), reason: 'The meal limit changed to $60 in October.' }],
  },
  {
    n: 106, coll: 'people', status: 'published', owner: 'ana', interval: 365,
    title: 'How many vacation days do I get?', questions: ['How much PTO do I have?'], tags: ['vacation', 'pto', 'leave'],
    body: lines('Everyone gets 20 vacation days a year, plus public holidays. / Book them in the Time-Off Tracker.'),
    versions: [{ by: 'ana', at: at('2026-01-08'), verified: true }],
  },
  {
    n: 107, coll: 'sales', status: 'published', owner: 'rosa', interval: 90,
    title: 'What discount can we offer on annual plans?', questions: [], tags: ['discount', 'pricing'],
    body: lines("Up to 15% off an annual plan. / Anything above 15% needs Rosa Quinn's approval."),
    versions: [{ by: 'rosa', at: at('2026-07-27'), verified: true }],
  },
  {
    n: 108, coll: 'finance', status: 'published', owner: 'ana', interval: 180,
    title: "What is each team's card spending limit?", questions: [], tags: ['card', 'budget'],
    body: lines("Each team lead's card has a $2,000 monthly limit. / Ana Lima can raise it for one month."),
    versions: [{ by: 'ana', at: at('2026-10-05'), verified: true }],
  },
  {
    n: 109, coll: 'people', status: 'published', owner: 'dana', interval: null,
    title: 'How do I book a meeting room?', questions: [], tags: ['rooms', 'office'],
    body: lines('Use the Rooms calendar in Google Calendar. / Rooms are first come, first served.'),
    versions: [{ by: 'dana', at: at('2026-03-02'), verified: true }],
  },
  {
    n: 110, coll: 'people', status: 'draft', owner: 'ana', interval: 90,
    title: 'How do I get a parking pass?', questions: [], tags: ['parking', 'office'],
    body: lines('Ask Dana Ruiz for a pass. / Passes last until the end of the year.'),
    versions: [], createdBy: 'ana', createdAt: at('2026-10-13'),
  },
  {
    n: 111, coll: 'it', status: 'archived', owner: 'ben', interval: 90,
    title: 'Where is the old shared drive?', questions: [], tags: ['drive'],
    body: 'The old shared drive moved to Google Drive in June.',
    versions: [{ by: 'ben', at: at('2026-02-02'), verified: true }],
    archived: { by: 'ben', at: at('2026-10-05') },
  },
  {
    n: 112, coll: 'it', status: 'published', owner: 'kai', interval: 180,
    title: 'How do I set up two-factor sign-in?', questions: ['Two-factor setup'], tags: ['security', '2fa'],
    body: lines("Install Google Authenticator on your phone. / Scan the code on your laptop's account page."),
    versions: [{ by: 'kai', at: at('2026-04-06'), verified: true }],
  },
];

// [query, date, time]; all with 0 results.
const SEARCHES = [
  ['parking pass', '2026-10-12', '10:00'],
  ['parking pass', '2026-10-13', '09:00'],
  ['parking pass', '2026-10-13', '14:00'],
  ['payroll date', '2026-10-09', '10:00'],
  ['payroll date', '2026-10-13', '10:00'],
  ['dental plan', '2026-10-07', '10:00'],
  ['dental plan', '2026-09-07', '10:00'],
];

export const SEED_CLOCK = { date: '2026-10-14', time: '09:00', timeZone: TZ };
export const NEXT_CARD_NUMBER = 113;

/** Delete every row, load section 15, and set the development clock to Wed 14 Oct 2026, 09:00 New York. */
export function loadSeed(db) {
  wipe(db);
  tx(db, () => {
    db.prepare('INSERT INTO settings (id, company_name, time_zone, last_daily_run_at) VALUES (1, ?, ?, NULL)').run('Pinecrest Software', TZ);

    const teamId = (name) => seedId(`team:${name}`);
    const pid = (key) => seedId(`person:${key}`);
    const insTeam = db.prepare('INSERT INTO team (id, name) VALUES (?, ?)');
    for (const t of TEAMS) insTeam.run(teamId(t), t);

    const insPerson = db.prepare('INSERT INTO person (id, name, email, team_id, is_admin, active, slack_user_id, slack_lookup_error) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)');
    for (const [key, name, email, team, admin, slack, active] of PEOPLE) {
      insPerson.run(pid(key), name, email, teamId(team), admin, active, slack);
    }

    const cid = (key) => seedId(`collection:${key}`);
    const insColl = db.prepare('INSERT INTO collection (id, name, description, visibility) VALUES (?, ?, NULL, ?)');
    const insCollTeam = db.prepare('INSERT INTO collection_team (collection_id, team_id) VALUES (?, ?)');
    const insEditor = db.prepare('INSERT INTO collection_editor (collection_id, person_id) VALUES (?, ?)');
    for (const [key, name, visibility, teams, editors] of COLLECTIONS) {
      insColl.run(cid(key), name, visibility);
      for (const t of teams) insCollTeam.run(cid(key), teamId(t));
      for (const e of editors) insEditor.run(cid(key), pid(e));
    }

    const insCard = db.prepare(`INSERT INTO card (
      id, number, collection_id, status, title, body, questions, tags, owner_id, review_interval_days,
      verified_at, verified_by, verified_until, needs_verification, needs_verification_by, needs_verification_at,
      version, created_by, created_at, updated_by, updated_at, archived_by, archived_at, reminder_sent_for, overdue_sent_for
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`);
    const insVersion = db.prepare('INSERT INTO card_version (id, card_id, number, title, body, questions, tags, change_note, author_id, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const insFlag = db.prepare('INSERT INTO flag (id, card_id, person_id, reason, created_at, status, resolved_at, resolved_by, resolution) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const insFollow = db.prepare('INSERT INTO follow (card_id, person_id, created_at) VALUES (?, ?, ?)');
    const insEvent = db.prepare('INSERT INTO card_event (id, card_id, actor_id, created_at, type, data) VALUES (?, ?, ?, ?, ?, ?)');

    for (const c of CARDS) {
      const id = seedId(`card:${c.n}`);
      const vs = c.versions;
      const first = vs[0];
      const last = vs[vs.length - 1];
      const createdBy = c.createdBy || first.by;
      const createdAt = c.createdAt || first.at;

      // Latest verification: the last version published with "verified at the same time".
      const lastVerified = [...vs].reverse().find((v) => v.verified);
      const verifiedAt = lastVerified ? lastVerified.at : null;
      const verifiedBy = lastVerified ? pid(lastVerified.by) : null;
      const verifiedUntil = lastVerified && c.interval ? addDays(localDate(Date.parse(verifiedAt), TZ), c.interval) : null;

      // A later version by someone other than the owner leaves the card waiting for the owner (R8).
      let needs = null;
      let needsBy = null;
      let needsAt = null;
      if (last && !last.verified) {
        needs = vs.length === 1 ? 'not_verified' : 'edited';
        needsBy = pid(last.by);
        needsAt = last.at;
      }

      insCard.run(
        id, c.n, cid(c.coll), c.status, c.title, c.body, JSON.stringify(c.questions), JSON.stringify(c.tags),
        pid(c.owner), c.interval, verifiedAt, verifiedBy, verifiedUntil, needs, needsBy, needsAt,
        vs.length, pid(createdBy), createdAt,
        last ? pid(last.by) : pid(createdBy), last ? last.at : createdAt,
        c.archived ? pid(c.archived.by) : null, c.archived ? c.archived.at : null,
      );

      // Events in the order they happened.
      const events = [];
      events.push({ type: 'created', actor: createdBy, at: createdAt, data: {} });

      vs.forEach((v, i) => {
        const number = i + 1;
        const body = v.body ?? c.body;
        insVersion.run(seedId(`version:${c.n}:${number}`), id, number, c.title, body, JSON.stringify(c.questions), JSON.stringify(c.tags), v.note || '', pid(v.by), v.at);
      });

      (c.flags || []).forEach((f, i) => {
        const open = !f.resolution;
        insFlag.run(seedId(`flag:${c.n}:${i}`), id, pid(f.by), f.reason, f.at, open ? 'open' : 'resolved',
          f.resolvedAt || null, f.resolvedBy ? pid(f.resolvedBy) : null, f.resolution || null);
        events.push({ type: 'flagged', actor: f.by, at: f.at, data: { flag_id: seedId(`flag:${c.n}:${i}`) } });
      });

      vs.forEach((v, i) => {
        const number = i + 1;
        const flagsResolved = (c.flags || []).filter((f) => f.resolution === 'verified' && f.resolvedAt === v.at).length;
        const data = { version: number, verified: !!v.verified };
        if (v.verified) data.flags_resolved = flagsResolved;
        events.push({ type: number === 1 ? 'published' : 'updated', actor: v.by, at: v.at, data });
      });

      if (c.archived) events.push({ type: 'archived', actor: c.archived.by, at: c.archived.at, data: { flags_resolved: 0 } });

      // Stable sort by time keeps "created" before "published" when they share a timestamp.
      events
        .map((e, i) => ({ ...e, i }))
        .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.i - b.i))
        .forEach((e, k) => insEvent.run(seedId(`event:${c.n}:${k}`), id, pid(e.actor), e.at, e.type, JSON.stringify(e.data)));

      for (const f of c.follows || []) insFollow.run(id, pid(f), first.at);
    }

    const insSearch = db.prepare('INSERT INTO search_log (id, query, result_count, created_at) VALUES (?, ?, 0, ?)');
    SEARCHES.forEach(([q, d, t], i) => insSearch.run(seedId(`search:${i}`), q, at(d, t)));

    setMeta(db, 'next_card_number', String(NEXT_CARD_NUMBER));
    setMeta(db, DEV_CLOCK_KEY, at(SEED_CLOCK.date, SEED_CLOCK.time));
  });
}
