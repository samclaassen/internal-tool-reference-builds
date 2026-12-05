# Equipment Tracker: reference build

This is the code an AI builder produced from the [Equipment Tracker blueprint](https://personalsoftwarefactory.com/blueprints/equipment-tracker), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-11-10
- Browser acceptance checks: 21/21 passed
- Automated tests: 116
- Spec gaps the build exposed, fixed in the spec: 82

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-04 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install`: succeeded.
- Automated tests: `npm test`: 116 of 116 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/`, which shows "Sign in · Fernway Equipment") loaded in headless Chromium.
- Browser acceptance checks: re-run on 2026-12-05 (Node.js 22.23.4, Chromium 156.0.8078.73, playwright-core 1.65.2, Python 3 with OpenCV 4.13.0): 21 of 21 passed in one run on a fresh database (no `data/`; each phase starts with a reset to the seed). To reproduce, start the app as below with `PORT=3101` on a fresh database, then `SPEC=acceptance/spec-tested.md PLAYWRIGHT_CORE=<folder where playwright-core is installed>/node_modules/playwright-core node acceptance/run.js 1,2,3,4 results.json`.

## Run it

Node.js 22 (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100
```

SQLite lives in `data/app.db`. Use the yellow development bar to sign in as any seed person, move the clock, run the job and reset to seed data. See `README-app.md` for the app's own notes.

## Stack

Node.js 22 standard library only: a `node:http` server rendering HTML on the server, a SQLite file through the built-in `node:sqlite`, and `node:test` for the tests. No npm dependencies and no build step.

## Files

- `./`: the application and its automated tests.
- `acceptance/`: the browser acceptance scripts from the build test.

## Acceptance check scripts

`acceptance/` holds the browser acceptance scripts the build test used (Playwright driving Chromium). They need `playwright-core` (install it anywhere and set `PLAYWRIGHT_CORE` to the module path, or `PLAYWRIGHT_BASE` to a file in a folder where it is installed, where the script supports it) and Chromium at `/usr/bin/chromium`. They were re-run unchanged from this repository on 2026-12-05 (see "Build-test result"). The Phase 2 label check decodes the QR code with `python3` and OpenCV (`cv2`), so both must be installed; it writes a temporary PNG to /tmp. The screenshot script `shots.js` was not re-run. These scripts read `PLAYWRIGHT_CORE` and `BASE` (default `http://localhost:3101`). `SPEC` is needed because there is no `spec.md` in this folder.

With the app running on port 3101: `SPEC=acceptance/spec-tested.md node acceptance/run.js 1,2,3,4 results.json`. `acceptance/spec-tested.md` is the spec the final run checked; `acceptance/spec-original.md` is the spec before the gaps were fixed.

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.

This is a starting point, not a product.
