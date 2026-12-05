# Inventory Tracker: reference build

This is the code an AI builder produced from the [Inventory Tracker blueprint](https://personalsoftwarefactory.com/blueprints/inventory-tracker), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-11-05
- Browser acceptance checks: 21/21 passed
- Automated tests: 137
- Spec gaps the build exposed, fixed in the spec: 63

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-04 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install` in `app/`: succeeded.
- Automated tests: `npm test`: 137 of 137 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which shows "Sign in · Brightside Cleaning Co. Inventory") loaded in headless Chromium.
- Browser acceptance checks: re-run on 2026-12-05 on Node.js 22.23.4 and Chromium 156.0.8078.73 (headless, playwright-core 1.65.2): 21 of 21 passed in one run of phases 1 to 4 on a fresh database. The commands that reproduce it are under "Acceptance check scripts".

## Run it

Node.js 22 (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
cd app
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

Development mode shows a yellow bar on every page: sign in as Dana, Marco, Priya or Tom (or any email, to see the refusal), move the clock forward, "Reset to seed data" (dates relative to today, clock back to real time) and "Run daily job now". The daily job for a real scheduler is `GET` or `POST /cron/daily` with `Authorization: Bearer` or `X-Cron-Secret`. See `app/README.md` for the environment variables (Google sign-in, company domain, time zone, APP_URL for QR codes).

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `app/`: the application and its automated tests.
- `checks/`: the browser acceptance scripts from the build test.
- `spec.md`: the version of the blueprint spec the final build-test run checked against. The current spec is on the blueprint page.

## Acceptance check scripts

`checks/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). They need `playwright-core` (install it anywhere and set `PLAYWRIGHT_CORE` to the module path, or `PLAYWRIGHT_BASE` to a file in a folder where it is installed, where the script supports it) and Chromium at `/usr/bin/chromium`. They were written for the test machine and may still contain machine-specific details such as /tmp paths. They were re-run for this repository on 2026-12-05 (see "Build-test result").

Fresh database, all four phases in one run (each phase starts from "Reset to seed data"):

```
# once, in a folder outside the repository:
mkdir -p /tmp/pw && cd /tmp/pw && npm init -y && npm i playwright-core

# then, from this build's folder:
(cd app && rm -rf data && PORT=3100 CRON_SECRET=dev-cron-secret npm start) &
sleep 2   # give the server a moment to start
cd checks && export PLAYWRIGHT_BASE=/tmp/pw/package.json
node run.mjs 1 2 3 4
node verify-texts.mjs
```

To use another port, set `PORT` for the app and `BASE=http://localhost:<port>` for the checks. The QR check needs python3 with OpenCV (`cv2`); it decodes the label's QR code with `checks/qrdecode.py`. `verify-texts.mjs` loads the phase files, so it needs `PLAYWRIGHT_BASE` too.

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- Production sign-in: Google sign-in limited to the company domain was built; the checks used the development switcher.
- Real phone cameras and barcode scanners (codes were typed; a QR code was decoded with OpenCV), printing on real label stock, hosting on a public https address.
- Two people taking the last unit at once in a browser (covered by the build's own tests only).

This is a starting point, not a product.
