# Link Shortener: reference build

This is the code an AI builder produced from the [Link Shortener blueprint](https://personalsoftwarefactory.com/blueprints/link-shortener), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-11-04
- Browser acceptance checks: 19/19 passed
- Automated tests: 151
- Spec gaps the build exposed, fixed in the spec: 69

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-04 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm install` in `app/`: succeeded.
- Automated tests: `npm test`: 151 of 151 passed.
- Start: `PORT=<port> CRON_SECRET=dev-cron-secret npm start`: the server started and the first screen (`/admin`, which shows "Sign in · Northwind links") loaded in headless Chromium.
- Browser acceptance checks: re-run on 2026-12-05 on Node.js 22.23.4 and Chromium 156.0.8078.73 (headless, playwright-core 1.65.2): 19 of 19 passed in one run of phases 1 to 4 on a fresh database. The commands that reproduce it are under "Acceptance check scripts".

## Run it

Node.js 22 (it uses the built-in `node:sqlite`). No npm dependencies, so `npm install` downloads nothing.

```
cd app
npm install
npm test
PORT=3100 CRON_SECRET=dev-cron-secret npm start   # http://localhost:3100/admin
```

Development mode shows a yellow bar on every admin page: sign in as anyone, move or set the clock, "Reset to seed data" (the seed day is the real date in America/New_York when it loads, clock 09:00) and "Run daily job now". Short links are served at the root of the same server (`/spring`, `/flyer?qr=1`); the admin screens are at `/admin`. The daily job for a real scheduler is `GET` or `POST /api/cron/daily` with `Authorization: Bearer` or `X-Cron-Secret`. See `app/README.md` for the environment variables.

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
(cd app && rm -f data/link-shortener.db* && PORT=3100 CRON_SECRET=dev-cron-secret npm start) &
sleep 2   # give the server a moment to start
cd checks && export PLAYWRIGHT_BASE=/tmp/pw/package.json DB_PATH=../app/data/link-shortener.db
node run.mjs 1 2 3 4
node verify-texts.mjs
```

To use another port, set `PORT` for the app and `BASE=http://localhost:<port>` for the checks. `checks/visitor.mjs` reads the app's database read-only, so `DB_PATH` must point at the same file the app uses (it defaults to `/tmp/ls-check.db`). The QR check needs python3 with OpenCV (`cv2`) and writes its downloads to `/tmp/ls-*`. `verify-texts.mjs` loads the phase files, so it needs `PLAYWRIGHT_BASE` too.

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- Production sign-in: company-domain one-time links were built; the checks used the development switcher.
- Hosting on a real short domain (https, the host's country header, a trusted proxy), redirect speed under load, and scanning the QR codes with a phone camera (they were decoded with OpenCV).

This is a starting point, not a product.
