# Contract Tracker: reference build

This is the code an AI builder produced from the [Contract Tracker blueprint](https://personalsoftwarefactory.com/blueprints/contract-tracker), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-12-04
- Browser acceptance checks: 15/15 passed
- Automated tests: 94
- Spec gaps the build exposed, fixed in the spec: 53

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-05 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install`: succeeded.
- Automated tests: `npm test`: 94 of 94 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which redirects to the sign-in screen "Sign in · Contract Tracker") loaded in headless Chromium.
- Browser acceptance checks: 15 of 15 passed, in one pass on a fresh database (2026-12-05T01:47:00Z to 2026-12-05T01:47:24Z), with headless Chromium 156.0.8078.73, using the commands under "Acceptance check scripts" below.

## Run it

Node.js 22.5 or later (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

The HTTP tests listen on port 4103, so stop anything on that port before `npm test`.

Use the yellow development bar to sign in as a seed person, move the clock forward, run the daily job and reset to seed data. Data lives in `data/` (or `DATA_DIR`); with `EMAIL_PROVIDER` unset, emails are logged in the outbox; `SCHEDULER=off` turns off the in-server 08:00 job; `NODE_ENV=production` hides the development bar.

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `./`: the application and its automated tests.
- `e2e/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`e2e/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). `e2e/package.json` installs `playwright-core`; Chromium is expected at `/usr/bin/chromium`. `e2e/shift-date.js`, preloaded with `node -r`, starts the server's clock at Thursday, October 15, 2026, 09:00 Chicago time, the date the checks quote. `run.js` reads the checklist lines from `spec.md`.

To reproduce the re-run above (15 of 15), from this folder:

```
(cd e2e && npm ci)                     # playwright-core
rm -rf check-data
PORT=4103 DATA_DIR=check-data SCHEDULER=off node -r ./e2e/shift-date.js server.js &
node e2e/run.js http://localhost:4103 1,2,3,4 run.json
kill %1
```

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- The calendar feed in a real calendar app: it was fetched and read only.
- Editing an end date, owner reassignment and Undo: covered by the build's automated tests only.
- Phones beyond one 390-pixel Chromium viewport.

This is a starting point, not a product.
