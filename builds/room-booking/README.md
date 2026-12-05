# Room Booking: reference build

This is the code an AI builder produced from the [Room Booking blueprint](https://personalsoftwarefactory.com/blueprints/room-booking), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-12-04
- Browser acceptance checks: 17/17 passed
- Automated tests: 17
- Spec gaps the build exposed, fixed in the spec: 24

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-05 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install` in `app/`: succeeded.
- Automated tests: `npm test`: 17 of 17 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which redirects to the sign-in screen "Sign in · Room Booking") loaded in headless Chromium.
- Browser acceptance checks: 17 of 17 passed, in one pass on a fresh database (2026-12-05T01:47:50Z to 2026-12-05T01:48:02Z), with headless Chromium 156.0.8078.73, using the commands under "Acceptance check scripts" below.

## Run it

Node.js 22.5 or later (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
cd app
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

Development mode shows a bar with "Sign in as", "Move the clock forward", "Run job now" and "Reset to seed data". The database is `app/data/app.db`. The every-minute job is `POST /jobs/tick` with the header `x-cron-secret: $CRON_SECRET` (default `dev-cron-secret`). Emails are written to the Outbox. Set NODE_ENV=production to hide the development controls (production sign-in is not built).

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `app/`: the application and its automated tests.
- `checks/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`checks/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). `checks/package.json` installs `playwright-core`; Chromium is expected at `/usr/bin/chromium`. `checks/fake-date.cjs`, preloaded with `node -r`, starts the server's clock at `FAKE_START`: Thursday, October 15, 2026, 08:00 Chicago time, the date the checks quote. The unit tests run on any date.

To reproduce the re-run above (17 of 17), from this folder:

```
(cd checks && npm ci)                  # playwright-core
cd app
rm -rf data
FAKE_START=2026-10-15T13:00:00Z PORT=4105 node -r ../checks/fake-date.cjs server.mjs &
cd ../checks
BASE=http://localhost:4105 node run.mjs 1,2,3,4 run.json
kill %1
```

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- Calendar apps: the .ics files were not imported anywhere.
- Two booking requests at the same moment (the overlap trigger was tested with direct inserts).
- Daylight saving across Nov 1 (unit tests only).
- Real tablets and physical phones (one 390 x 844 Chromium viewport).

This is a starting point, not a product.
