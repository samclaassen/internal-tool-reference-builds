import { newId } from './util.js';
import { now } from './clock.js';

// Section 14 seed. All dates are relative to "now" (the spec's examples assume
// today is Thursday, October 15, 2026, so "Oct 1" = 14 days ago).

const DAY = 24 * 3600_000;
const daysAgo = (d, extraMinutes = 0) => new Date(now().getTime() - d * DAY + extraMinutes * 60_000).toISOString();

const FIRST = ['Alex', 'Priya', 'Jonas', 'Mei', 'Tomás', 'Grace', 'Leo', 'Sofia', 'Daniel', 'Aisha',
  'Marco', 'Hannah', 'Yuki', 'Ethan', 'Fatima', 'Lucas', 'Chloe', 'Ivan', 'Nora', 'Samuel'];
const LAST = ['Reed', 'Patel', 'Berg', 'Chen', 'Silva', 'Okoro'];
// Generic domains that match no known account.
const DOMAINS = ['example.com', 'example.net', 'example.org', 'mail.example', 'writers.example'];

export const SEED_CUSTOMERS = [
  { email: 'ana@acmebooks.example', name: 'Ana Lopez' },
  { email: 'ben@bluebird.example', name: 'Ben' },
  { email: 'kim@example.com', name: 'Kim' },
];

export function seed(db) {
  db.exec('BEGIN');
  try {
    seedRows(db);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function seedRows(db) {
  db.prepare(
    `INSERT INTO Settings (company_name, board_title, from_email, company_domain, posts_per_day_limit)
     VALUES (?, ?, ?, ?, ?)`
  ).run('Quill', 'Quill ideas', 'ideas@quill.example', 'quill.example', 5);

  const team = {};
  for (const [key, name, role] of [['nina', 'Nina Shah', 'admin'], ['omar', 'Omar Ali', 'member']]) {
    team[key] = newId('tm');
    db.prepare('INSERT INTO TeamMember (id, name, email, role, active) VALUES (?, ?, ?, ?, 1)')
      .run(team[key], name, `${key}@quill.example`, role);
  }

  const accounts = {};
  for (const [company, domain, mrr] of [
    ['Acme Books', 'acmebooks.example', 240000],
    ['Bluebird', 'bluebird.example', 90000],
    ['Pine Labs', 'pinelabs.example', 30000],
    ['Harbor Studio', 'harborstudio.example', 150000],
  ]) {
    accounts[domain] = newId('acc');
    db.prepare('INSERT INTO Account (id, company, domain, mrr_cents) VALUES (?, ?, ?, ?)')
      .run(accounts[domain], company, domain, mrr);
  }

  const insCustomer = db.prepare(
    'INSERT INTO Customer (id, email, name, account_id, created_at, unsubscribed_at) VALUES (?, ?, ?, ?, ?, NULL)'
  );
  const customer = (email, name, createdDaysAgo) => {
    const id = newId('cus');
    const domain = email.split('@')[1];
    insCustomer.run(id, email, name, accounts[domain] ?? null, daysAgo(createdDaysAgo));
    return id;
  };

  const ana = customer('ana@acmebooks.example', 'Ana Lopez', 210);
  const ben = customer('ben@bluebird.example', 'Ben', 160);
  customer('kim@example.com', 'Kim', 30); // has voted for nothing
  const raj = customer('raj@acmebooks.example', 'Raj Mehta', 150); // second Acme Books voter
  const lee = customer('lee@pinelabs.example', 'Lee Wong', 140);   // Pine Labs voter

  // Pool of customers with no known account.
  const pool = [];
  for (let i = 0; i < 60; i++) {
    const first = FIRST[i % FIRST.length];
    const last = LAST[Math.floor(i / FIRST.length) % LAST.length];
    const email = `${first.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}.${last.toLowerCase()}@${DOMAINS[i % DOMAINS.length]}`;
    pool.push(customer(email, `${first} ${last}`, 220 - i));
  }

  const insPost = db.prepare(
    `INSERT INTO Post (id, number, title, body, author_customer_id, author_team_id, status, status_note,
                       merged_into_id, hidden, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, 0, ?)`
  );
  const insVote = db.prepare('INSERT INTO Vote (post_id, customer_id, created_at, added_by_team_id) VALUES (?, ?, ?, NULL)');
  const insChange = db.prepare('INSERT INTO StatusChange (post_id, "from", "to", note, "by", at) VALUES (?, ?, ?, ?, ?, ?)');

  const posts = {};
  const makePost = ({ number, title, body, status, note = null, createdDaysAgo, voters, changes = [] }) => {
    const id = newId('post');
    posts[number] = id;
    insPost.run(id, number, title, body, voters[0], status, note, daysAgo(createdDaysAgo));
    // The author's automatic vote first, then the rest spread between creation and today.
    voters.forEach((cid, i) => {
      const age = i === 0 ? createdDaysAgo : Math.max(1, createdDaysAgo - Math.round(((i + 1) * createdDaysAgo) / (voters.length + 1)));
      insVote.run(id, cid, daysAgo(age, i === 0 ? 0 : 5 + i));
    });
    let from = 'under_review';
    for (const c of changes) {
      insChange.run(id, from, c.to, c.note ?? null, `team:${team.nina}`, daysAgo(c.daysAgo));
      from = c.to;
    }
    return id;
  };

  makePost({
    number: 1, title: 'Dark mode', status: 'planned', createdDaysAgo: 200,
    body: 'A dark theme for the editor and the sidebar. Writing at night with a white page is hard on the eyes.',
    voters: [pool[0], ana, ...pool.slice(1, 47)], // 48 votes; Ana is the only known-account voter
    changes: [{ to: 'planned', daysAgo: 30 }],
  });
  makePost({
    number: 2, title: 'Export to Word', status: 'under_review', createdDaysAgo: 150,
    body: 'Export a document as .docx with headings, comments and tracked changes intact, so we can send drafts to people outside Quill.',
    // 31 votes; exactly four at known accounts: 2 Acme Books, 1 Bluebird, 1 Pine Labs.
    voters: [pool[10], ana, raj, ben, lee, ...pool.slice(11, 37)],
  });
  makePost({
    number: 3, title: 'Offline editing', status: 'planned', createdDaysAgo: 120,
    body: 'Keep writing on a plane or a train and sync when the connection comes back.',
    voters: pool.slice(20, 42), // 22 votes
    changes: [{ to: 'planned', daysAgo: 20 }],
  });
  makePost({
    number: 4, title: 'Comment mentions', status: 'shipped', createdDaysAgo: 90,
    body: 'Type @ and a teammate\'s name in a comment to notify them.',
    voters: pool.slice(30, 45), // 15 votes
    changes: [
      { to: 'planned', daysAgo: 60 },
      { to: 'in_progress', daysAgo: 35 },
      { to: 'shipped', daysAgo: 14 }, // Oct 1 when today is Oct 15
    ],
  });
  const linuxNote = "We're focusing on the web app for now.";
  makePost({
    number: 5, title: 'Native Linux app', status: 'declined', note: linuxNote, createdDaysAgo: 180,
    body: 'A desktop app for Linux, like the Mac and Windows apps.',
    voters: pool.slice(50, 56), // 6 votes
    changes: [{ to: 'declined', note: linuxNote, daysAgo: 40 }],
  });
  makePost({
    number: 6, title: 'Dark theme please', status: 'under_review', createdDaysAgo: 20,
    body: 'Please add a dark theme!',
    // 3 votes; pool[0] also voted for Dark mode, the other two did not.
    voters: [pool[47], pool[0], pool[48]],
  });

  // One public and one internal comment, so the privacy rules (R9) can be checked.
  const insComment = db.prepare('INSERT INTO Comment (id, post_id, author, body, internal, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  // The public commenter (pool[57]) has voted for nothing, so no voter's name is on the page.
  insComment.run(newId('com'), posts[2], `customer:${pool[57]}`,
    'Our printers only accept .docx files, so we copy every manuscript out by hand today.', 0, daysAgo(40));
  insComment.run(newId('com'), posts[2], `team:${team.omar}`,
    'Internal: Acme Books raised this again on a support call; they say it blocks a wider rollout.', 1, daysAgo(12));

  db.prepare('INSERT INTO ChangelogEntry (id, title, body, published_at, post_ids) VALUES (?, ?, ?, ?, ?)')
    .run(newId('chg'), 'Mentions in comments',
      'Type @ and a teammate\'s name in any comment to notify them by email.',
      daysAgo(14, 30), JSON.stringify([posts[4]]));

  db.prepare('INSERT INTO Event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)')
    .run(newId('evt'), now().toISOString(), 'system', 'seed_loaded', '{}');
}
