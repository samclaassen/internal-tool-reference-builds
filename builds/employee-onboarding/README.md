# Employee Onboarding: reference build

This is the code an AI builder produced from the [Employee Onboarding blueprint](https://personalsoftwarefactory.com/blueprints/employee-onboarding), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-11-02
- Browser acceptance checks: 20/20 passed
- Automated tests: 109
- Spec gaps the build exposed, fixed in the spec: 44

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-04 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install` in `app/`: succeeded.
- Automated tests: `npm test`: 109 of 109 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which shows "Sign in · Fernway Onboarding") loaded in headless Chromium (the signed-out sign-in screen, served with HTTP 401 by design).
- Browser acceptance checks: re-run on 2026-12-05 (Node.js 22.23.4, Chromium 156.0.8078.73, playwright-core 1.65.2): 20 of 20 passed in one run on a fresh database (a new `DATABASE_PATH` file; each phase starts with "Reset to seed data"), and `verify-texts.mjs` confirmed the 20 scripted check texts match the 20 in `spec.md`. To reproduce, start the app as below with `PORT=3100` and a `DATABASE_PATH` that does not exist yet, then `cd checks && PLAYWRIGHT_BASE=<folder where playwright-core is installed>/package.json node run.mjs 1 2 3 4 && node verify-texts.mjs`.

## Run it

Node.js 22 (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
cd app
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

Development mode shows "Development tools" at the bottom of every page: sign in as anyone, set the clock or move it a day, "Reset to seed data" (the seed day is the real date when it loads; the clock goes to 08:00 New York on that day) and "Run scheduled job now". The hourly job for a real scheduler is `POST /api/jobs/hourly` with `X-Cron-Secret` or `Authorization: Bearer`. Environment: PORT, DATABASE_PATH, NODE_ENV=production (turns the tools off), CRON_SECRET, TRUSTED_EMAIL_HEADER and ALLOWED_EMAIL_DOMAIN (production sign-in behind a proxy), BOOTSTRAP_* (production's first person). See `app/README.md`.

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `app/`: the application and its automated tests.
- `checks/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`checks/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). They need `playwright-core` (install it anywhere and set `PLAYWRIGHT_CORE` to the module path, or `PLAYWRIGHT_BASE` to a file in a folder where it is installed, where the script supports it) and Chromium at `/usr/bin/chromium`. They were re-run unchanged from this repository on 2026-12-05 (see "Build-test result"). The screenshot script `shots.mjs` was not re-run. These scripts read `PLAYWRIGHT_BASE` (not `PLAYWRIGHT_CORE`) and `BASE` (default `http://localhost:3100`).

With the app running on port 3100 on a fresh database: `cd checks && node run.mjs 1 2 3 4`, then `node verify-texts.mjs`.

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- Production sign-in: a trusted-header path was built; the checks used the development switcher.
- Daylight saving time and time zones other than the seed's.

This is a starting point, not a product.
