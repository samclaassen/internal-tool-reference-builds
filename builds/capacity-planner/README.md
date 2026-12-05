# Capacity Planner: reference build

This is the code an AI builder produced from the [Capacity Planner blueprint](https://personalsoftwarefactory.com/blueprints/capacity-planner), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-11-12
- Browser acceptance checks: 33/33 passed
- Automated tests: 222
- Spec gaps the build exposed, fixed in the spec: 89

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-04 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install` in `app/`: succeeded.
- Automated tests: `npm test`: 222 of 222 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which shows "Sign in · Capacity Planner") loaded in headless Chromium.
- Browser acceptance checks: re-run on 2026-12-05 (Node.js 22.23.4, Chromium 156.0.8078.73, playwright-core 1.65.2): 33 of 33 passed in one run on a fresh database (no `app/data/`; each phase starts with "Reset to seed data"). To reproduce, start the app as below with `PORT=3100` on a fresh database, then `BASE=http://localhost:3100 PLAYWRIGHT_CORE=<folder where playwright-core is installed>/node_modules/playwright-core node acceptance/run.js out.json 1 2 3 4`.

## Run it

Node.js 22 (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
cd app
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

An empty database is seeded on start; "Reset to seed data" in the development toolbar reloads it and sets the clock to Wed 18 Nov 2026, 09:00 New York time. `app/scripts/` holds the builder's smoke-test scripts. See `app/README.md` for the environment variables.

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `app/`: the application and its automated tests.
- `acceptance/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`acceptance/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). They need `playwright-core` (install it anywhere and set `PLAYWRIGHT_CORE` to the module path, or `PLAYWRIGHT_BASE` to a file in a folder where it is installed, where the script supports it) and Chromium at `/usr/bin/chromium`. They were re-run unchanged from this repository on 2026-12-05 (see "Build-test result"). The screenshot script `shots.js` was not re-run; it writes to a /tmp folder, and a failing check saves a screenshot to /tmp. These scripts read `PLAYWRIGHT_CORE` and `BASE` (default `http://localhost:3000`, so set it).

With the app running on port 3100: `BASE=http://localhost:3100 node acceptance/run.js out.json 1 2 3 4`.

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- Phones beyond one 390-pixel Chromium viewport.

This is a starting point, not a product.
