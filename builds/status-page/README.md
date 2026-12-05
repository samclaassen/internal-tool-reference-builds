# Status Page: reference build

This is the code an AI builder produced from the [Status Page blueprint](https://personalsoftwarefactory.com/blueprints/status-page), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-11-03
- Browser acceptance checks: 18/18 passed
- Automated tests: 114
- Spec gaps the build exposed, fixed in the spec: 58

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-04 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install` in `app/`: succeeded.
- Automated tests: `npm test`: 114 of 114 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which shows "Larkspur status") loaded in headless Chromium.
- Browser acceptance checks: re-run on 2026-12-05 with Node.js 22.23.4, Chromium 156.0.8078.73 (headless) and playwright-core 1.65.2: 18 of 18 passed in one run on a fresh database, matching the build-test record. `verify-texts.mjs` confirmed the 18 check texts match `spec.md`. Reproduce: from `builds/status-page`, `(cd app && rm -f /tmp/sp.db && PORT=3100 DATABASE_PATH=/tmp/sp.db CRON_SECRET=dev-cron-secret npm start &)`, then `cd checks && export PLAYWRIGHT_BASE=/path/to/folder-with-playwright-core/package.json && node run.mjs 1 2 3 4 && node verify-texts.mjs`.

## Run it

Node.js 22 (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
cd app
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

Development mode shows "Development tools" at the bottom of every page: sign in as anyone, set the clock or move it forward, "Run scheduled job now" and "Reset to seed data" (the seed day is the real date in America/Chicago when it loads). The every-minute job for a real scheduler is `POST /api/cron/every-minute` with `X-Cron-Secret` or `Authorization: Bearer`. The monitor webhook is `POST /api/automation/<component_id>` with `X-Status-Token`; URLs and tokens are on Admin: Automation. See `app/README.md` for the environment variables.

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `app/`: the application and its automated tests.
- `checks/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`checks/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). They need `playwright-core` (install it anywhere and set `PLAYWRIGHT_CORE` to the module path, or `PLAYWRIGHT_BASE` to a file in a folder where it is installed, where the script supports it) and Chromium at `/usr/bin/chromium`. They were written for the test machine and may still contain machine-specific details such as /tmp paths. They were re-run for this repository on 2026-12-05: see "Build-test result" above.

Start the app on a fresh database (`cd app && rm -f /tmp/sp.db && PORT=3100 DATABASE_PATH=/tmp/sp.db CRON_SECRET=dev-cron-secret npm start &`), then `cd checks && export PLAYWRIGHT_BASE=/path/to/folder-with-playwright-core/package.json && node run.mjs 1 2 3 4`, then `node verify-texts.mjs` (it loads the same helpers, so it needs `PLAYWRIGHT_BASE` too). Results go to `checks/results-1234.json`. On another port, set `BASE=http://localhost:<port>` for the checks too.

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- Production sign-in: company-domain one-time links were built; the checks used the development switcher.
- A real monitoring tool calling the webhook, visitors in other time zones, hosting the status page separately from the product, and the 30-second production cache.

This is a starting point, not a product.
