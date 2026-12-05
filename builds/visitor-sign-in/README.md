# Visitor Sign-In: reference build

This is the code an AI builder produced from the [Visitor Sign-In blueprint](https://personalsoftwarefactory.com/blueprints/visitor-sign-in), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-12-04
- Browser acceptance checks: 17/17 passed
- Automated tests: 16
- Spec gaps the build exposed, fixed in the spec: 27

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-05 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm ci` in `app/`: succeeded.
- Automated tests: `npm test`: 16 of 16 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which redirects to the sign-in screen "Sign in · Visitor Sign-In") loaded in headless Chromium.
- Browser acceptance checks: 17 of 17 passed, in one pass on a fresh database (2026-12-05T01:47:27Z to 2026-12-05T01:47:50Z), with headless Chromium 156.0.8078.73, using the commands under "Acceptance check scripts" below.

## Run it

Node.js 22.5 or later (it uses the built-in `node:sqlite`). One npm dependency (`qrcode`).

```
cd app
npm ci
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

The database is the file in `DB_FILE`. Use the yellow development bar to sign in as Kim Olsen (admin), Raj Patel, Lena Fox, Tom Reed or the Reception iPad (the kiosk), move the clock forward and reset to seed data. The jobs run from the Jobs page (admins) or `POST /api/jobs/auto-sign-out` and `POST /api/jobs/retention` with the header `x-cron-secret: $CRON_SECRET` (default `dev-cron-secret`).

## Stack

Node.js 22: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. One npm dependency, `qrcode`, for the QR codes. No build step.

## Files

- `app/`: the application and its automated tests.
- `checks/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`checks/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). `checks/package.json` installs `playwright-core`; Chromium is expected at `/usr/bin/chromium`. `checks/shift.cjs` is test-harness only: preloaded with `node -r`, it makes "today" Thursday, October 15, 2026, 12:00 Chicago time, because the checks quote fixed dates.

To reproduce the re-run above (17 of 17), from this folder:

```
(cd app && npm ci) && (cd checks && npm ci)
cd app
rm -f /tmp/vsi.sqlite*
PORT=4104 DB_FILE=/tmp/vsi.sqlite node --no-warnings -r ../checks/shift.cjs server.js &
cd ../checks
BASE=http://localhost:4104 OUT=run.json node run.mjs   # all phases; or: node run.mjs 3
kill %1
```

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- The Slack webhook, a tablet camera and a label printer: codes were typed into the kiosk's fallback fields and badges were printed to a 62 x 100 mm PDF.
- The kiosk's 30-second timeout.

This is a starting point, not a product.
