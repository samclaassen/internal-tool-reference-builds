# Client Onboarding Tracker: reference build

This is the code an AI builder produced from the [Client Onboarding Tracker blueprint](https://personalsoftwarefactory.com/blueprints/client-onboarding-tracker), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-10-29
- Browser acceptance checks: 28/28 passed
- Automated tests: 119
- Spec gaps the build exposed, fixed in the spec: 18

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-04 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install` in `app/`: succeeded.
- Automated tests: `npm test`: 119 of 119 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which shows "Sign in · Client Onboarding Tracker") loaded in headless Chromium.
- Browser acceptance checks: re-run on 2026-12-05 (Node.js 22.23.4, Chromium 156.0.8078.73, playwright-core 1.65.2): 28 of 28 passed in one run on a fresh database (no `app/data/`; each phase starts with "Reload seed data"). To reproduce, start the app as below with `PORT=3100` on a fresh database, then `cd checks && PLAYWRIGHT_BASE=<folder where playwright-core is installed>/package.json node run.mjs 1 2 3 4`.

## Run it

Node.js 22 (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
cd app
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

Development mode has the sign-in-as switcher, the clock control, "Reload seed data" (Admin → Settings) and "Run job now" (Admin → Outbox). Environment: PORT (3100), DATA_DIR or DB_PATH (app/data/app.db), CRON_SECRET (required for /api/cron/tick), APP_BASE_URL; for production sign-in GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ALLOWED_EMAIL_DOMAIN and BOOTSTRAP_ADMIN_EMAIL.

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `app/`: the application and its automated tests.
- `checks/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`checks/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). They need `playwright-core` (install it anywhere and set `PLAYWRIGHT_CORE` to the module path, or `PLAYWRIGHT_BASE` to a file in a folder where it is installed, where the script supports it) and Chromium at `/usr/bin/chromium`. They were re-run unchanged from this repository on 2026-12-05 (see "Build-test result"). The screenshot script `shots.mjs` was not re-run; it writes to a /tmp folder unless you pass one. These scripts read `PLAYWRIGHT_BASE` (not `PLAYWRIGHT_CORE`) and `BASE` (default `http://localhost:3100`).

With the app running on port 3100: `cd checks && node run.mjs 1 2 3 4`.

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- Production sign-in: Google sign-in was built; the checks used the development switcher.

This is a starting point, not a product.
