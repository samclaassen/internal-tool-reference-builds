# Shift Scheduling: reference build

This is the code an AI builder produced from the [Shift Scheduling blueprint](https://personalsoftwarefactory.com/blueprints/shift-scheduling), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-11-07
- Browser acceptance checks: 20/20 passed
- Automated tests: 66
- Spec gaps the build exposed, fixed in the spec: 84

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-04 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install` in `app/`: succeeded.
- Automated tests: `npm test`: 66 of 66 passed. In the first run today, made alongside 18 other builds on the same machine, one test (the calendar feed test) failed with a network error ("fetch failed") and the server could not bind its port; two later runs on their own passed 66 of 66 and started cleanly.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which shows "Sign in · Harbor Café") loaded in headless Chromium.
- Browser acceptance checks: re-run on 2026-12-05 with Node.js 22.23.4, Chromium 156.0.8078.73 (headless) and playwright-core 1.65.2: 20 of 20 passed in one run on a fresh database, matching the build-test record. It was run on its own, with no other build's tests or server running in parallel. Reproduce: from `builds/shift-scheduling`, `(cd app && rm -f /tmp/fresh.db && SEED_TODAY=2026-10-15 DB_PATH=/tmp/fresh.db PORT=3100 npm start &)`, then `SPEC=spec.md OUT=/tmp/run.json PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node checks/run.js 1 2 3 4`.

## Run it

Node.js 22 (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
cd app
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

Development controls (sign in as, move the clock forward, Run job now, reset to seed data) are in the yellow bar and documented in `app/README.md`. Seed dates are relative to today; start with `SEED_TODAY=2026-10-15` to get the spec's own dates (the acceptance checks quote them).

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `app/`: the application and its automated tests.
- `checks/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`checks/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). They need `playwright-core` (install it anywhere and set `PLAYWRIGHT_CORE` to the module path, or `PLAYWRIGHT_BASE` to a file in a folder where it is installed, where the script supports it) and Chromium at `/usr/bin/chromium`. They were written for the test machine and may still contain machine-specific details such as /tmp paths. They were re-run for this repository on 2026-12-05: see "Build-test result" above.

Start the app on a fresh database (`cd app && rm -f /tmp/fresh.db && SEED_TODAY=2026-10-15 DB_PATH=/tmp/fresh.db PORT=3100 npm start`), then, from this build's folder (not `app/`), `SPEC=spec.md OUT=/tmp/run.json PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node checks/run.js 1 2 3 4`. (`SPEC` can be left out: it defaults to the `spec.md` next to `checks/`.) Phases 1 and 2 start from a reset to the seed; Phases 3 and 4 continue on the same data, as the build plan says. On another port, set `BASE=http://localhost:<port>` for the checks too. Run it on its own: on a busy machine the app's port and the automated tests' local requests have clashed with other servers.

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.

This is a starting point, not a product.
