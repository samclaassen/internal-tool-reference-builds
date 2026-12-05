# Shift Scheduling (BP-018)

A weekly shift schedule for one location with 10 to 100 hourly staff. The manager builds a week in draft, with conflicts checked as shifts are assigned, then publishes it. Staff see their published shifts on their phones, claim open shifts, and ask to swap or drop. The manager approves every change. Hours and labor cost are visible before publishing. The app also has a personal calendar feed, a CSV export for payroll and a one-page print view.

All four phases of the spec's build plan are built:

| Phase | What |
|---|---|
| 1 | People and positions, availability, time off (R5), deactivation rule (R8), templates, settings, outbox, sign-in, seed data, development bar |
| 2 | Schedule grid, conflict checks (section 6), override notes (R4), publishing (R2), labor cost (R6), publish, changed-shift and open-shift emails, event log |
| 3 | My shifts (phone-first staff home), Requests for managers, claims, swaps and drops (section 7), R3 visibility |
| 4 | Calendar feed (R7) with link regeneration, CSV export and one-page landscape print view (section 12) |

## Requirements

Node.js 22.13 or later. There are no dependencies and nothing to install: the app uses `node:http`, `node:sqlite` and `node:test`.

## Run it

```sh
npm start          # http://localhost:3100
npm test           # all automated tests
```

`npm start` creates the SQLite database at `data/shift-scheduling.db`. In development, it loads the seed data (section 14) on first start.

To match the spec's dates word for word (published week of Oct 12, draft week of Oct 19), start with:

```sh
SEED_TODAY=2026-10-15 npm start
```

Then press **Reset to seed data** in the development bar. Without `SEED_TODAY`, the seed is placed relative to today, and the development bar shows how the spec's dates map to the seeded ones.

Note that `npm start` runs node as a child of npm. To stop a server by PID, run `node --disable-warning=ExperimentalWarning server.js` directly and kill that PID.

### Environment variables

| Variable | Meaning |
|---|---|
| `PORT` | Port (default 3100) |
| `DB_PATH` | SQLite file (default `data/shift-scheduling.db`) |
| `NODE_ENV=production` | Hides the development bar and its routes, starts with no seed data, and uses the real clock |
| `SEED_TODAY=YYYY-MM-DD` | Development only: the date the seed treats as today |
| `PUBLIC_URL` | Base URL used in calendar feed links, for example `https://shifts.example.com`. Default: the request's own host, honouring `X-Forwarded-Proto` and `X-Forwarded-Host` |
| `CRON_SECRET` | Protects `POST /jobs/retry-notifications`, the hourly retry of failed emails (header `x-cron-secret` or `Authorization: Bearer`) |
| `EMAIL_WEBHOOK_URL` | Optional stand-in email provider (a JSON POST). Without it, emails are written to the outbox with status `logged` |
| `BOOTSTRAP_MANAGER_EMAIL`, `BOOTSTRAP_MANAGER_NAME` | Creates the first manager on an empty production database |

## Development bar

The development bar appears only when `NODE_ENV` is not `production`. It has:
- **Sign in as** any person;
- **Move clock forward** by minutes, hours, days or weeks (every "now" goes through `src/clock.js`);
- **Run job now** for the email retry job;
- **Reset to seed data**, which also sets the clock to 09:00 on the Thursday of the current week.

Sign-in itself is an email form that stands in for the real identity provider. The email must belong to an active person.

## Screens

| Screen | Path | Who |
|---|---|---|
| Schedule (manager home): week grid, hours panel, labor footer, add, copy last week, publish, **Export CSV**, **Print** | `/`, `/schedule?week=YYYY-MM-DD` | managers (staff get a read-only published view) |
| My shifts (staff home) | `/` (staff), `/my-shifts` | everyone |
| Requests | `/requests` | managers |
| Calendar feed page: your private link, subscribe, preview, make a new link | `/calendar` | everyone, for their own feed |
| People and positions | `/people` | managers |
| Availability, Time off | `/availability`, `/time-off` | everyone (managers see all) |
| Templates, Settings, Outbox, Event log | `/templates`, `/settings`, `/outbox`, `/events` | managers |

## Phase 4 endpoints

| Route | What |
|---|---|
| `GET /calendar/<calendar_token>.ics` | R7 feed: the person's published shifts from 14 days ago to 60 days ahead, with position and times. Needs no sign-in, because the token is the key. Unknown, regenerated or inactive-person tokens return `404 Not found.` Add `?view=text` to read it in a browser. |
| `POST /calendar/regenerate` | Makes a new token for the signed-in person. The old link returns Not found from then on. |
| `POST /people/<id>/calendar-link` | Lets a manager disable someone's link, for example after a lost phone. The person sees the new link on their own Calendar page. |
| `GET /schedule/export.csv?week=YYYY-MM-DD` | Managers only. CSV columns: `Person,Position,Date,Start,End,Hours,Cost`, one row per shift, with open shifts as `Open`. |
| `GET /schedule/print?week=YYYY-MM-DD[&costs=1]` | Managers only. A standalone page sized to fit the week grid on one landscape page. Labor cost is included only with `costs=1`. |

## Code layout

```
server.js               HTTP server entry
src/app.js              router, sessions, layout, development bar
src/db.js               schema (section 5), events (append-only), helpers
src/clock.js            the one "now" (development offset)
src/time.js             time zone and date helpers
src/seed.js             section 14 seed, relative to today
src/rules.js            R5, R8, parsing and formatting
src/schedule.js         conflict checks, R2, R4, R6, week summaries, emails
src/requests.js         claims, swaps, drops (section 7)
src/export.js           calendar feed (R7) and CSV export (section 12)
src/notify.js           outbox and sending
src/routes/*.js         screens and routes (export.js holds Phase 4)
public/app.css          styles (phone first)
test/*.test.js          node:test suites; test/flows.js replays earlier phases' checks
```

## Tests

`npm test` runs every suite in `test/`. The Phase 4 suite replays the Phase 2 and Phase 3 acceptance checks on the same data before running the Phase 4 checks. If Chromium is installed at `/usr/bin/chromium`, it also prints the print view to PDF and checks that the PDF has one landscape page. Without Chromium, those checks are skipped.
