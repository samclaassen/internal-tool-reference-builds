# Performance Reviews: reference build

This is the code an AI builder produced from the [Performance Reviews blueprint](https://personalsoftwarefactory.com/blueprints/performance-reviews), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-11-09
- Browser acceptance checks: 17/17 passed
- Automated tests: 122
- Spec gaps the build exposed, fixed in the spec: 64

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-04 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install` in `app/`: succeeded.
- Automated tests: `npm test`: 122 of 122 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which shows "Sign in · Pinecrest Studio Performance Reviews") loaded in headless Chromium.
- Browser acceptance checks: re-run on 2026-12-05 with Node.js 22.23.4, Chromium 156.0.8078.73 (headless) and playwright-core 1.65.2: 17 of 17 passed in one run on a fresh database, matching the build-test record. Reproduce: from `builds/performance-reviews`, `(cd app && rm -f /tmp/pr.db && PORT=3111 DB_PATH=/tmp/pr.db CRON_SECRET=devsecret node server.js &)`, then `PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node checks/run.js spec.md /tmp/run.json 1,2,3,4`.

## Run it

Node.js 22 (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
cd app
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

Use the development panel to sign in as a seed person, move the clock or reset to seed data (reset sets "today" to Thu Oct 15, 2026, 10:00 America/Chicago). Environment: PORT, DB_PATH, CRON_SECRET. See `app/README.md`.

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `app/`: the application and its automated tests.
- `checks/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`checks/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). They need `playwright-core` (install it anywhere and set `PLAYWRIGHT_CORE` to the module path, or `PLAYWRIGHT_BASE` to a file in a folder where it is installed, where the script supports it) and Chromium at `/usr/bin/chromium`. They were written for the test machine and may still contain machine-specific details such as /tmp paths. They were re-run for this repository on 2026-12-05: see "Build-test result" above.

Start the app on a fresh database (`cd app && rm -f /tmp/pr.db && PORT=3111 DB_PATH=/tmp/pr.db CRON_SECRET=devsecret node server.js &`), then, from this build's folder, `PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node checks/run.js spec.md /tmp/run.json 1,2,3,4`. The checks send the cron secret `devsecret`, so start the app with it. On another port, set `BASE=http://localhost:<port>` for the checks too.

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.

This is a starting point, not a product.
