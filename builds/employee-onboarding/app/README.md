# Employee Onboarding (BP-015)

A small web app that turns a new hire's start date into dated onboarding tasks with owners (IT, the manager, the people team, a buddy and the new hire), flags late ones, checks readiness three days before day one, emails everyone one digest a day, and exports CSVs for the people team. Built from the Employee Onboarding blueprint in four phases (all done).

Node 22, no npm dependencies: `node:http`, `node:sqlite`, server-rendered HTML, `node:test`. Works on a phone (tables become cards).

## Run

```sh
npm test                 # node --test (109 tests)
npm start                # http://localhost:3000, development mode
```

To stop a server you started in the background, start node directly so `$!` is the server itself:

```sh
PORT=3000 node --disable-warning=ExperimentalWarning src/server.js & echo $! > server.pid
kill $(cat server.pid)
```

(If you start it with `npm start &`, `$!` is npm, not node, and killing it can leave node running.)

On first start with an empty database in development, the seed data (section 14) loads automatically, relative to today in America/New_York, and the development clock is set to 08:00 on that day. `npm run seed` reloads it from the command line.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_PATH` | `./data/onboarding.db` | SQLite file (created if missing) |
| `NODE_ENV` | (unset) | `production` turns off all development tools, the development clock and the session-cookie sign-in |
| `APP_URL` | (unset) | Base URL put in front of links in emails, e.g. `https://onboarding.fernway.com`. Unset: links are paths like `/onboardings/onb_…` |
| `CRON_SECRET` | (unset) | Protects the scheduled job endpoint. Unset: the endpoint answers 503 (the development button still works) |
| `TRUSTED_EMAIL_HEADER` | (unset) | Production sign-in: the header your sign-in proxy sets with the verified email, e.g. `X-Forwarded-Email` |
| `ALLOWED_EMAIL_DOMAIN` | (unset) | Production sign-in: only emails at this domain, e.g. `fernway.com` |
| `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_NAME`, `BOOTSTRAP_COMPANY_NAME` | (unset) | Production, empty database only: create the first people-team member and Settings |

Production refuses to start without `TRUSTED_EMAIL_HEADER` and `ALLOWED_EMAIL_DOMAIN`. Put the app behind a proxy that authenticates users (for example Google sign-in) and strips the header from client requests.

Email: no provider is configured, so every email is written to the outbox and marked `logged` (Admin: Outbox shows them). `createApp(config, { mailer })` accepts a provider function `({ to, subject, body }) => Promise`; with one, emails become `sent`, or `failed` with the error, and the scheduled job retries failed ones. A failed email never blocks the action that caused it.

## Scheduled job (section 11)

Call it every hour from any scheduler, with the secret in a header:

```sh
curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://onboarding.example.com/api/jobs/hourly
# or: -H "X-Cron-Secret: $CRON_SECRET"; GET works too, for schedulers that only send GET
```

A missing or wrong secret gets 401 (`{"error": "…"}`); success returns 200 with a JSON summary of what the run did. Each run, in order:

1. **Status**: upcoming onboardings whose start date is today or earlier become in progress.
2. **Pre-start check**: for each upcoming onboarding starting in exactly 3 days with open tasks due before the start date, the manager and the people owner get "Priya Nair starts in 3 days: 5 tasks still open" listing them. Once per onboarding and start date (recorded as a system `reminded` event in the activity log).
3. **Digest**: at or after Settings' digest hour (team time zone), each active person with open tasks due today or overdue on upcoming or in-progress onboardings gets one "Your onboarding tasks for Tue Oct 13" email, and a DigestRun is written so they never get two the same day. People whose account has not opened yet (start date in the future) are skipped.
4. **Retry**: failed emails (and pending ones stuck for 10 minutes) written in the last 3 days are sent again.

Every step is idempotent, so extra or repeated calls send nothing new. Runs in one process never overlap (a second call waits for the first). All times come from `clock.now()`, which in development adds the development clock offset.

## Development tools

At the bottom of every page (not in production), in `#dev-tools`: sign in as any person (`#dev-sign-in-as`; a real session cookie, with the same Person checks as production), sign in by email, the team-time clock (`#dev-clock`), Set clock, Move clock forward one day, **Run scheduled job now** (`#dev-run-job`: runs the same job at the development clock's time without the secret, then shows what it did, also kept as "Last run"), and Reset to seed data (also sets the clock to 08:00 on the seed day, team time).

## Screens

- **My tasks** (`/`, home for everyone but a new hire; also `/my-tasks`): your open tasks grouped Overdue, Today, This week, Later, with the new hire's name and start date, and Done / Skip (check-ins ask for a note).
- **Onboardings** (`/onboardings`): the onboardings you can see (R11) with new hire, title, manager, start date, status, progress and overdue count; filter by status. The people team also gets the CSV export links here.
- **Onboarding** (`/onboardings/:id`): new hire, manager, buddy, start date (Move start date for the people team), progress, tasks grouped Before day one / Day one / First week / First 90 days with owner, due date, status and the actions you are allowed (Done, Reopen, Skip, Reassign), Cancel (people team), and the activity log.
- **New onboarding** (`/onboardings/new`, people team): pick an existing person with a start date or add a new one, one base template, any add-ons, an optional buddy; Preview shows every task with its owner and due date and warns about tasks already overdue.
- **My first weeks** (`/` for a new hire whose onboarding is upcoming or in progress; always at `/my-first-weeks` for someone with an onboarding of their own): a welcome line with their manager and buddy, their own tasks, and "What others are doing for you" with only titles, first names and Done or Not yet (R10).
- **Templates** (`/templates`, people team): base templates and add-ons with their tasks, offsets and roles.
- **Admin: People** (`/admin/people`), **Admin: Settings** (`/admin/settings`: company, time zone, IT owner, people owner, digest hour), **Admin: Outbox** (`/admin/outbox`: every email with recipient, subject, body and status; filter by kind and status). People team only.

## CSV exports (section 12, people team only)

- `GET /exports/onboardings.csv`: Onboarding ID, New hire, Title, Manager, Start date, Status, Tasks done, Tasks skipped, Tasks open, Overdue.
- `GET /exports/tasks.csv`: Onboarding ID, Onboarding (the new hire), Title, Owner, Due date, Status, Done date.

Both take `?status=upcoming|in_progress|completed|cancelled` (the links on Onboardings carry the current filter). UTF-8 with a byte-order mark, CRLF lines, RFC 4180 quoting, dates as `YYYY-MM-DD`, and cells starting with `= + - @` prefixed with `'` so spreadsheets do not run them as formulas. Check-in notes, skip reasons and cancel reasons are never read by the export queries. Others get 403 "Only the people team can open this page."

## Rules enforced on the server

Section 7 and R3 (creation and owners), R1 (overdue), R2 (due dates and the weekend rule), R4 (completing, skipping, reopening), R5 (moving the start date), R6 (templates), R7 (reassigning), R8 (private check-in notes), R9 (status, completion, cancelling), R10 (the new hire's view), R11 (visibility: anyone else gets Not found), R12 (people and settings), R13 (append-only events). Emails for creation, reassignment, cancellation, the pre-start check and the digest go through the outbox.

## JSON and form endpoints

JSON (`GET`, signed in; errors are JSON `{ "error": "…" }` with 401/403/404):

- `/api/my-first-weeks`: the exact data My first weeks is rendered from (the R10 allowlist).
- `/api/tasks/:id/check-in-note`: a check-in's note for those R8 allows (the people team and the onboarding's manager); the new hire, buddy and IT get 403, anyone who cannot see the onboarding 404.
- `/api/jobs/hourly` (`POST` or `GET`, with the CRON_SECRET header): the scheduled job.

Forms (all `POST`, form-encoded or JSON): `/onboardings` (`action=preview|create`), `/onboardings/:id/start-date` (`start_date`), `/onboardings/:id/cancel` (`reason`), `/tasks/:id/done` (`note` for check-ins), `/tasks/:id/skip` (`reason`), `/tasks/:id/reopen`, `/tasks/:id/reassign` (`owner_id`). Task actions take `return_to` (`home` = My tasks, `first-weeks` = My first weeks, otherwise the onboarding). Refusals use 403 (not allowed), 404 (cannot see it), 422 (invalid or not possible now), 400 (malformed), with the message in `.alert` in `<main>`.

## Code

- `src/app.js`: server, auth, layout (signed-in name in `<header>`, content in `<main>`), development tools and their routes.
- `src/routes/`: screens and endpoints (`onboardings.js`, `firstWeeks.js`, `templates.js`, `admin.js`, `outbox.js`, `job.js` for the scheduled job and the "Run scheduled job now" button, `exports.js` for the CSVs).
- `src/services/`: rules and validation (`onboardings.js`, `firstWeeks.js` (the R10 view), `notifications.js` (outbox, sending, retries), `job.js` (section 11), `exports.js` (section 12), `templates.js`, `people.js`, `settings.js`).
- `src/seed.js` (section 14), `src/dates.js` (R2 and time zones), `src/rules.js` (shared rules such as R1 and R3), `src/clock.js` (the one time function), `src/db.js` (schema).
- `test/`: `node:test` suites per area, including every acceptance check of the four phases.

