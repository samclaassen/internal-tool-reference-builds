# Document Requests: reference build

This is the code an AI builder produced from the [Document Requests blueprint](https://personalsoftwarefactory.com/blueprints/document-requests), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-12-04
- Browser acceptance checks: 14/14 passed
- Automated tests: 23
- Spec gaps the build exposed, fixed in the spec: 33

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-05 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install` in `app/`: succeeded.
- Automated tests: `npm test`: 23 of 23 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which redirects to the sign-in screen "Sign in · Ledger & Co") loaded in headless Chromium.
- Browser acceptance checks: 14 of 14 passed, in one pass on a fresh database (2026-12-05T01:46:28Z to 2026-12-05T01:46:59Z), with headless Chromium 156.0.8078.73, using the commands under "Acceptance check scripts" below.

## Run it

Node.js 22.5 or later (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
cd app
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

Development mode has the sign-in-as switcher, the clock control, "Reset to seed data" and "Run daily job now". The seed is relative to today; `npm run start:oct15` starts with the clock at Thursday, October 15, 2026, 15:00 UTC, as the checks expect. Production needs NODE_ENV=production, SESSION_SECRET, JOB_SECRET (a scheduler calls `POST /jobs/daily` with `X-Job-Secret`), BASE_URL and a real sign-in in front of `/signin`; none of that was tested.

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `app/`: the application and its automated tests.
- `checks/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`checks/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). `checks/package.json` installs `playwright-core`; Chromium is expected at `/usr/bin/chromium`. `checks/serve.sh` starts the app on a fresh database with `app/test/fake-today.cjs` preloaded, which sets "today" to Thursday, October 15, 2026, 15:00 UTC. `run.js` reads the checklist lines from `spec.md` and resets to the seed before each phase.

To reproduce the re-run above (14 of 14), from this folder:

```
(cd checks && npm ci)                  # playwright-core
PORT=4102 checks/serve.sh              # fresh database, clock at Oct 15, 2026; PID in server.pid
PORT=4102 node checks/run.js 1,2,3,4 run.json
kill $(cat server.pid)
```

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- File contents: uploads are checked by extension and size only, with no virus scan.
- Storage failures (a full disk, an upload cut off halfway).
- The five-try code limit, a client deleting their own file, and Cancel: built, with no acceptance check or unit test.
- Phones beyond one 390-pixel Chromium viewport.

This is a starting point, not a product.
