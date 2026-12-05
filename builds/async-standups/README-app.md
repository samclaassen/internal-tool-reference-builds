# Async Standups (blueprint BP-035), Phases 1 to 4

A written check-in app that replaces the daily standup call. Node 22 only, with no npm dependencies. It uses `node:http` for the server, `node:sqlite` for the database and `node:test` for the tests.

## Requirements

- Node.js 22.13 or later (`node:sqlite` is built in; Node prints an "experimental" warning for it, which is harmless).
- Nothing to install: there is no `npm install` step.

## Run the app (development)

```sh
cd app
CRON_SECRET=some-secret node server.js
```

- Open http://localhost:3101 (set `PORT` to change it).
- On first start, an empty database (`data/app.db`) is loaded with the seed data from section 15, and the development clock is set to Wed 14 Oct 2026, 14:00 UTC.
- The development toolbar at the top of every page lets you:
  - sign in as any person;
  - set the clock, or move it by +1 hour or +1 day;
  - "Reset to seed data";
  - "Run scheduled job now".
- `node seed.js` reloads the seed data at any time. It deletes every row first.

### Background server for manual testing

```sh
node server.js > server.log 2>&1 & echo $! > server.pid
# ... test ...
kill $(cat server.pid)
```

## Run in production mode

```sh
NODE_ENV=production CRON_SECRET=… SESSION_SECRET=… APP_URL=https://standups.example.com node server.js
```

In production mode:

- The development toolbar is not rendered and every `/dev/*` URL returns 404.
- `now()` returns the real time.
- The database is never seeded automatically. Run `node seed.js` once if you want the demo data.

The scheduled job is `GET` or `POST /api/cron/tick` with the header `Authorization: Bearer <CRON_SECRET>`. Call it every 5 minutes from any scheduler.

### Environment variables

| Variable | Meaning |
|---|---|
| `PORT` | HTTP port (default 3101) |
| `NODE_ENV` | `production` turns off the development toolbar and clock |
| `CRON_SECRET` | Required to run `/api/cron/tick`. Without it every call gets 401 |
| `SESSION_SECRET` | Signs the session cookie. If unset, a random secret is stored in the database |
| `APP_URL` | Base URL for links in emails (default `http://localhost:<PORT>`) |
| `DB_PATH` | SQLite file (default `data/app.db`) |
| `COMPANY_EMAIL_DOMAIN` | Optional. Limits the sign-in form to one email domain |

No email provider is configured, so emails are marked `logged` in Admin → Outbox. Slack posts go to the webhook saved in Standup settings.

## Run the tests

```sh
cd app
node --test
```

This runs every `test/*.test.js` file: **167 tests**.

- They need no network: Slack calls are stubbed, and HTTP tests start the app on a random local port.
- Each test file uses its own temporary database, so the development database in `data/` is never touched.

| File | What it covers |
|---|---|
| `test/schedule.test.js` | Section 6 instants (every worked example), gaps, overlaps, next check-in |
| `test/seed.test.js` | Section 15 seed data |
| `test/phase1.test.js` | Phase 1 acceptance checks, R1–R4, R13, R18, production mode |
| `test/daystatus.test.js` | Section 7 day status (pure function) |
| `test/phase2.test.js` | Phase 2 acceptance checks, R5–R11 |
| `test/creation.test.js` | Section 6 check-in creation rule (pure function) |
| `test/phase3.test.js` | Phase 3 acceptance checks: job, out of office, notifications, Slack, nudges, outbox |
| `test/participation.test.js` | Section 10 participation (every worked-example row, team row, counted 0), range rules, CSV helpers |
| `test/phase4.test.js` | Phase 4 acceptance checks: Insights, Export CSV, Pause/Resume (R15), refusals, R18 |

## Where things are

- `server.js` starts the app. `seed.js` loads the seed data.
- `src/app.js` holds routing, sessions, Standups, Standup settings (including Pause/Resume) and Admin → People.
- `src/pages-phase2.js`, `src/pages-phase3.js` and `src/pages-phase4.js` hold the screens added in each phase. `src/pages-phase4.js` has Insights and Export.
- `src/insights.js` has the section 10 participation function, the range rules and the CSV builder. All three are pure.
- `src/schedule.js`, `src/daystatus.js` and `src/job.js` hold the schedules, the day status and the scheduled job.
