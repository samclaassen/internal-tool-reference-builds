# Timesheets (Blueprint BP-017) — Phases 1 to 4

Weekly timesheets with manager approval.

- Phase 1 (foundation): the data model, sign-in, the admin pages (People, Clients and projects, Settings),
  the seed data and the development tools.
- Phase 2: My week (with a phone layout), entries, submit and withdraw (rules R1 to R8 and R14 on the
  server), the submit and withdraw emails in the outbox, and Admin: Outbox.

- Phase 3: Approvals and Projects; approve, reject and withdraw approval (rules R6, R9, R10 and R13) with
  their emails; billable values with rates fixed at approval; budget burn and the 80% / 100% budget warnings
  (checked right after every submit and approve).

- Phase 4: the hourly scheduled job (reminders R11, budget checks R10, retrying failed emails) behind a
  CRON_SECRET header, with a development-only "Run the hourly job now" control; Reports with a CSV export; the
  section 12 exports (approved hours for invoicing, and submitted-but-unapproved weeks); and the Activity log.


Node 22 built-ins only (no dependencies): `node:http`, `node:sqlite`, `node:test`.

## Run

```sh
npm start            # http://localhost:3000 (development mode unless NODE_ENV=production)
PORT=4000 npm start  # another port
npm test             # node --test
```

On first start in development the database is created at `data/timesheets.db` and loaded with the
seed data (section 14), and the clock is set to 09:00 on Tuesday of the current week (New York time).
Open http://localhost:3000, then pick a person under "Development: sign in as".

## Environment

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `NODE_ENV` | (development) | `production` hides and disables all development tools |
| `DATABASE_PATH` | `data/timesheets.db` | SQLite file |
| `COMPANY_EMAIL_DOMAIN` | `fernway.example` | Only emails in this domain can sign in |
| `TRUSTED_EMAIL_HEADER` | (none) | Header set by the platform's built-in auth / Google sign-in proxy with the verified email, e.g. `X-Forwarded-Email` |
| `SESSION_SECRET` | dev-only value; random in production | Signs session cookies |
| `ADMIN_EMAIL`, `ADMIN_NAME`, `COMPANY_NAME` | (none) | Production only: bootstrap the first admin into an empty database |
| `CRON_SECRET` | `dev-cron-secret` in development; none in production | Secret the hourly job endpoint requires. In production the endpoint answers 503 until it is set |
| `EMAIL_WEBHOOK_URL` | (none) | Email provider. When set, each email is POSTed as JSON `{ to, subject, text }`; otherwise emails are only logged (outbox status `logged`) |

## Sign-in

A verified email must match an active Person in the company domain; anyone else sees
"Ask an admin to add you." In production the verified email comes from the platform's auth via
`TRUSTED_EMAIL_HEADER`. In development, the "sign in as" switcher sets a signed session cookie, and the
"sign in with a verified email" form runs the same email check as production.

## Pages and routes

| Route | What |
|---|---|
| `GET /signin`, `POST /signout` | Sign in / out |
| `GET /`, `GET /week/:monday` | My week: this week, or the week starting `:monday` (any date redirects to its Monday); `?day=YYYY-MM-DD` picks the day shown in the day panel |
| `GET /people/:id/week/:monday` | Someone else's week, read-only, with each entry's rate and billable value (R7: their manager, admins, the week's approver, or a project owner for entries on their projects; anyone else gets Not found). Shows Approve/Reject to the week's approver and Withdraw approval to admins |
| `POST /entries` | Add an entry: `date`, `project_id`, `hours` (`1:45` or `1.75`; JSON may send `minutes`), `note` |
| `POST /entries/:id`, `POST /entries/:id/delete` | Edit (`project_id`, `hours`, `note`, `date` within the same week) or delete your own entry on a draft week |
| `POST /week/:monday/submit` | Submit your week (`empty_note` required, 5 to 200 characters, when it has no entries); emails the approver and checks budgets (R10) |
| `POST /week/:monday/withdraw` | Withdraw your submitted week back to draft; emails the approver |
| `GET /approvals` | Approvals: submitted weeks waiting for you (oldest first) with total and billable hours, Approve and Reject; admins also see approved weeks |
| `POST /weeks/:id/approve` | Approve (the week's approver only; `version` required, R13). Copies rates onto entries (R9), locks the week, emails the person, checks budgets (R10) |
| `POST /weeks/:id/reject` | Reject (the week's approver only; `version` and `comment` of 5 to 300 characters). Back to draft; emails the person the comment |
| `POST /weeks/:id/withdraw-approval` | Admins only; `version` and `reason` (5 to 300 characters). Back to draft, entry rates cleared; emails the person and the approver |
| `GET /projects`, `GET /projects/:id` | Projects: client, owner, rate, budget burn bar with the 80% mark, used and draft hours, billable value; a project shows hours by person and by week (owners and admins; others get Not found) |
| `GET /reports` | Reports: `from`, `to` (default the last 30 days), `group` (`client`, `project` or `person`). Hours (decimal and h:mm), billable hours, billable value, approved versus submitted, from submitted and approved weeks the viewer may see (R7). Admins also get the exports form with a preview |
| `GET /reports/export.csv` | The same report as CSV, with a Total row |
| `GET /exports/approved.csv` | Admins: approved entries for `from`, `to` and `client_id` (a client id, `internal` or `all`): Date, Client, Project, Person, Hours, Note, Rate, Value (rate fixed at approval) |
| `GET /exports/submitted.csv` | Admins: submitted-but-unapproved weeks for the same filters, with approver and hours, so finance can chase them |
| `GET /activity` | Admins: the Activity log, newest first, 50 per page; filters `type`, `person_id`, `project_id`, `week_id`, `from`, `to`, `page` |
| `GET` or `POST /cron/hourly` | The hourly job. Needs `X-Cron-Secret: <CRON_SECRET>` (or `Authorization: Bearer <CRON_SECRET>`); answers JSON with what it did |
| `GET /admin/outbox`, `GET /admin/outbox/:id` | Admin: Outbox (filter with `?status=pending|sent|logged|failed`) and one email's full text |
| `GET/POST /admin/people`, `GET/POST /admin/people/:id`, `POST /admin/people/:id/reassign` | Admin: People (manager, admin, capacity, active; R12) |
| `GET/POST /admin/clients`, `GET/POST /admin/clients/:id` | Admin: Clients and projects; add/rename/archive clients |
| `POST /admin/projects`, `GET/POST /admin/projects/:id` | Add and edit projects (R8) |
| `POST /admin/projects/:id/assignments`, `POST /admin/projects/:id/assignments/:personId/delete` | Assignments |
| `GET/POST /admin/settings` | Admin: Settings |

Rule failures re-render the page with the message in a red banner (400 for invalid input, 403 for a
project you aren't assigned to or someone else's entry you can see, 404 "Not found" for things you can't see,
409 for locked weeks, wrong-state actions such as submitting before Friday, and stale pages: "This timesheet changed. Reload to see the latest version.").
Approving or rejecting someone else's week answers 403 unless you are its approver, and your own week always answers 403.
Admin routes answer non-admins with 403 "Only admins can open this page." Forms post
`application/x-www-form-urlencoded`; the same routes accept JSON (`Content-Type: application/json`)
and answer with JSON (`{ "ok": true, ... }` or `{ "error": "..." }`).

## Development tools (only when `NODE_ENV !== 'production'`)

Shown at the bottom of every page, and available as endpoints for automated tests:

- `POST /dev/login` — `person_id=...` or `email=...`
- `POST /dev/clock` — `at=YYYY-MM-DDTHH:MM` (team time), or `add_days=N` / `add_hours=N`, or `real=1`
- `POST /dev/reset` — reload the seed data and set the clock to 09:00 Tuesday of the current week
- `POST /dev/run-job` — "Run the hourly job now": runs the same job as `/cron/hourly` at the development clock time
- `GET /dev/state` — JSON with the current clock and signed-in user

Send `Accept: application/json` to get JSON instead of a redirect. All time reads go through
`clock.now()` (`src/clock.js`), which adds the development offset.

## Scheduled job

Point any hourly scheduler (cron, a platform cron, a GitHub Action) at the job endpoint:

```sh
curl -fsS -X POST -H "X-Cron-Secret: $CRON_SECRET" https://your-app.example/cron/hourly
```

Each run:
1. Sends the R11 reminders that are due. On the Settings reminder day from the reminder time, each active person
   whose current week is still a draft gets one ("Please submit your timesheet for the week of Oct 12"), noting if
   their hours are below their weekly capacity. On Monday from 10:00, each active person whose previous week is still
   a draft gets one. `week.reminded_on` records the day, so running the job again the same day sends nothing new.
2. Checks every budgeted project for the 80% / 100% warnings (R10; also checked after every submit and approve).
3. Moves failed emails back to pending and delivers everything pending.

## Code

- `src/db.js` — schema (section 5) and constraints
- `src/seed.js` — seed data (section 14), relative to the current week
- `src/admin.js` — admin actions and all server-side rules (R8, R12)
- `src/timesheet.js` — entries, submit and withdraw, and their rules (R1 to R8, R14)
- `src/approval.js` — approve, reject and withdraw approval, and their rules (R6, R9, R13, R14); who can open a week
- `src/projects.js` — billable values (R9), budget burn and the budget warnings (R10)
- `src/approvalview.js` — Approvals and Projects pages
- `src/job.js` — the hourly job: reminders (R11), budget checks, retries; the CRON_SECRET check
- `src/reports.js` — report totals, R7 scoping, CSV, and the section 12 exports; `src/reportsview.js` — Reports and Activity log pages
- `src/activity.js` — Activity log filters, paging and plain-text event descriptions
- `src/outbox.js` — writes emails to the outbox, then delivers them (logged when no provider is configured)
- `src/weekview.js` — My week and Admin: Outbox pages
- `src/auth.js` — sign-in and session cookies
- `src/app.js` — HTTP routing; `src/views.js`, `src/html.js` — pages
- `tests/` — `node:test` unit and HTTP tests (`week.test.js` and `timesheet.test.js` cover Phase 2;
  `approval.test.js` and `projects.test.js` cover Phase 3; `job.test.js`, `reports.test.js` and `activity.test.js` cover Phase 4)
