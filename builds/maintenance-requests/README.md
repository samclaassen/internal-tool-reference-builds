# Maintenance Requests: reference build

This is the code an AI builder produced from the [Maintenance Requests blueprint](https://personalsoftwarefactory.com/blueprints/maintenance-requests), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-12-04
- Browser acceptance checks: 17/17 passed
- Automated tests: 16
- Spec gaps the build exposed, fixed in the spec: 23

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-05 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm ci` in `app/`: succeeded.
- Automated tests: `npm test`: 16 of 16 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which redirects to the sign-in screen "Sign in · Maintenance") loaded in headless Chromium.
- Browser acceptance checks: 17 of 17 passed, in one pass on a fresh database (2026-12-05T01:46:07Z to 2026-12-05T01:46:26Z), with headless Chromium 156.0.8078.73, using the commands under "Acceptance check scripts" below.

## Run it

Node.js 22.5 or later (it uses the built-in `node:sqlite`). One npm dependency (`qrcode`, for the QR label SVGs).

```
cd app
npm ci
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

The database is `data/app.db` (or `DATA_DIR`); the seed is loaded on first start, relative to today. The development bar (sign in as, move the clock forward, Run daily job now, reset to seed data) is hidden when `NODE_ENV=production`. The daily job for a real scheduler is `POST /api/jobs/daily` with the header `x-cron-secret: $CRON_SECRET`.

## Stack

Node.js 22: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. One npm dependency, `qrcode`, for the QR codes. No build step.

## Files

- `app/`: the application and its automated tests.
- `checks/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`checks/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). `checks/package.json` installs `playwright-core`; Chromium is expected at `/usr/bin/chromium`. `checks/start.sh` preloads `checks/shift-date.cjs`, which starts the server's clock at Thursday, October 15, 2026, 09:00 Chicago time, the date the checks quote. The app itself is unchanged.

To reproduce the re-run above (17 of 17), from this folder:

```
(cd app && npm ci) && (cd checks && npm ci)   # the app's dependency, and playwright-core
cd checks
PORT=4101 ./start.sh                            # fresh ../data, clock at Oct 15, 2026; PID in ../server.pid
BASE=http://localhost:4101 node run.mjs 1 2 3 4 --out ../run.json
kill $(cat ../server.pid)
```

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- Photo uploads, printed QR labels and camera scanning: the QR link was opened by URL, and the photo limits have no acceptance check.
- The spec's section 13 edge cases (duplicates, deactivating an asset or technician, changing an interval): built, two covered by unit tests, no acceptance check.
- Phones beyond one 390-pixel Chromium viewport.

This is a starting point, not a product.
