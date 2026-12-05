# Approval Workflow: reference build

This is the code an AI builder produced from the [Approval Workflow blueprint](https://personalsoftwarefactory.com/blueprints/approval-workflow), kept as it was when it passed the build test. It is a starting point for your own version, not a product: read the "Not built or not tested" section before you use it.

## Build-test result

From the blueprint's build-test record on personalsoftwarefactory.com:

- Tested: 2026-10-12
- Browser acceptance checks: 20/20 passed
- Automated tests: 38
- Spec gaps the build exposed, fixed in the spec: 9

How the build test works: https://personalsoftwarefactory.com/how-we-test

Re-run on 2026-12-04 from this cleaned copy, on Node.js 22.23.4:

- Install: `npm ci`: succeeded.
- Automated tests: `npm test`: 38 of 38 passed.
- Start: `ENABLE_DEV_SIGNIN=1 CRON_SECRET=dev next dev -p <port>`: the server started and the first screen (`/`, which shows "Approvals") loaded in headless Chromium.
- Browser acceptance checks: `e2e/acceptance.mjs` re-run on 2026-12-05 (Node.js 22.23.4, Next.js 16.4.0 in development mode, Chromium 156.0.8078.73, playwright-core 1.64.0): 34 of 34 scripted checks passed in one run on a fresh database. These 34 are assertions from the build test's first run, not the blueprint's 20 checklist items; see "How the 34 scripted checks map to the blueprint's 20" below. The command is under "Acceptance check scripts".

## Run it

Node.js 22.5 or later (it uses the built-in `node:sqlite`).

```
npm ci
npm test
ENABLE_DEV_SIGNIN=1 CRON_SECRET=dev npm run dev   # http://localhost:3100
```

Set `ENABLE_DEV_SIGNIN=1` to show the "sign in as" switcher and allow `?now=` on the cron endpoint. The database is a SQLite file (`approvals.db`, or `DATABASE_PATH`), created and seeded with the people, rules and example requests from the spec on first run.

## Stack

Next.js (App Router) with React and TypeScript, a SQLite file through Node's built-in `node:sqlite`, and `node:test` with `tsx` for the tests. Slack through its Web API and signed interaction requests.

## Files

- `lib/engine/`: the blueprint as code. Routing, lifecycle, rules and seed data. Pure TypeScript, storage-agnostic.
- `lib/sqlite-store.ts`: database schema; the audit log is append-only via triggers.
- `lib/slack.ts`: Slack messages, signature verification, interactions, outbox delivery.
- `app/`: the screens, plus `/api/slack/interactions`, `/api/cron/tick`, `/api/export`.
- `tests/`: the automated tests. `e2e/`: browser acceptance and screenshot scripts.

## Acceptance check scripts

`e2e/acceptance.mjs` is the browser acceptance script from the build test's first final run, on 2026-10-12 (Playwright driving Chromium). It needs `playwright-core` (a dev dependency, so `npm ci` installs it) and Chromium at `/usr/bin/chromium`. `e2e/screens.mjs` takes the blueprint's screenshots; it was not re-run and writes to /tmp.

Besides driving the browser, the script reads the app's SQLite file, signs Slack requests, calls the cron endpoint, and listens on a local port as a stand-in for Slack's `response_url`. So the app has to run with the same database path and secrets as the script, and without a Slack bot token (one check expects notifications to be logged because Slack is not configured). On a fresh database (delete the file and its `-wal`/`-shm` files first):

```
ENABLE_DEV_SIGNIN=1 CRON_SECRET=test-cron SLACK_SIGNING_SECRET=test-signing-secret DATABASE_PATH=/tmp/aw-e2e.db npm run dev
node e2e/acceptance.mjs
```

The script reads `BASE` (default `http://localhost:3100`), `DATABASE_PATH` (default `/tmp/aw-e2e.db`), `HOOK_PORT` (default 3199), `CRON_SECRET` (default `test-cron`) and `SLACK_SIGNING_SECRET` (default `test-signing-secret`); the defaults are the values it was written with. The 2026-12-05 re-run used other ports and another database path through these variables, with the same secrets.

### How the 34 scripted checks map to the blueprint's 20

The blueprint page's 20/20 and this script's 34 come from two different runs:

- **2026-10-12, first final run:** this script, 34 assertions, all passed. The blueprint page first reported it as "34 of 34 acceptance checks passed".
- **2026-10-15, re-check:** a fresh database, each of the 20 checklist items checked by name with 65 browser assertions (including a direct approve call made as Ana and a mock of Slack's API). All 20 items passed. The blueprint page has said 20/20 since then. That 65-assertion script is not in this repository.

The checklist itself did not grow: the 2026-10-12 spec had the same 20 items, and the re-check only reworded two of them (items 14 and 16 below). Of this script's 34 assertions, 29 are mapped to 19 of the 20 items below, and 5 test behaviour from the phase prompts and section 9 that is not a checklist item. One checklist item (13) has no assertion in this script, so these 34 alone do not cover all 20.

| # | Blueprint acceptance check | Assertions in `e2e/acceptance.mjs` | Coverage |
|---|---|---|---|
| 1 | Seven people exist with the manager chain from section 14. | "seven people exist", "manager chain matches section 14" | Partial: the chain assertion compares Jo Park's manager (Maya Chen) and Dana Ruiz's (none) only. |
| 2 | Jo cannot open Admin pages; Dana and Ana can. | "Jo cannot open Admin pages" | Partial: Dana opening Admin → People is implied by the next assertion; Ana opening Admin pages is not checked. |
| 3 | Rules show in order IT → Finance → Executive. | "rules in order IT → Finance → Executive" | Full. |
| 4 | Deactivating a person removes them from approver pickers. | "deactivated person is not offered as an approver" | Full. |
| 5 | Jo submits "New laptop", $2,400, Hardware. The preview and the chain both show Maya → Ana. | "preview shows Maya → Ana", "submitted chain is Maya → Ana" | Full (the request is titled "E2E laptop"). |
| 6 | Signed in as Ana while Maya's step is active, there is no Approve button and a direct API call is refused. | "Ana has no Approve button while Maya's step is active", "laptop not in Ana's inbox yet" | Partial: no direct API call is made. |
| 7 | Maya approves. Ana's step becomes active and Ana sees it in her inbox. | "laptop is in Maya's inbox", "after Maya approves, Ana's step is active" | Full. |
| 8 | Ana tries to reject without a comment and is blocked. She sends back with a comment instead. Jo sees "Changes requested" and the comment. | "reject without a comment is blocked", "Jo sees Changes requested and the comment" | Full. |
| 9 | Jo edits the amount to $800 and resubmits. The new round's chain is Maya only. Maya approves and the request is approved. | "after editing to $800 the new round is Maya only", "Maya approves and the request is approved" | Full. |
| 10 | Jo cannot cancel the approved request. | "Jo cannot cancel the approved request" | Partial: checks that the Cancel button is absent; no direct request is made. |
| 11 | Ana submits $2,000 Services. The chain is Dana, with Finance shown as skipped ("Same approver as step 1"). | "Ana's preview shows Finance struck through", "Ana's chain is Dana with Finance skipped" | Full. |
| 12 | Every action above appears in the audit log with actor and time. | "audit log has every action with actor and time" | Partial: checks that the laptop request's log contains its seven actions; actor names and times are not asserted, and the other requests' logs are not read. |
| 13 | With Slack connected, submitting Jo's request DMs Maya within a few seconds. | None | Not covered: the run has no Slack token and no mock of Slack's API, so no DM is sent. |
| 14 | Maya taps Approve in Slack. The message changes to "Approved by Maya Chen" with the date and time, and the web app shows the step approved. | "Maya taps Approve in Slack → step approved", "Slack message updated to 'approved by Maya Chen'" | Partial: a correctly signed request stands in for the tap; the step's status is read from the database, not the web app; the date token is in the message but not asserted. |
| 15 | Tapping Approve again on an old message says it was already approved. | "tapping again says already approved" | Full (signed request). |
| 16 | Without Slack configured, nothing breaks; notifications are recorded with the status logged. | "without a Slack token, notifications are logged and nothing breaks" | Full. |
| 17 | Maya sets out of office until next week with Sam as delegate. Jo's new request goes to Sam, shown as "delegated from Maya". | "Jo's new request goes to Sam, delegated from Maya" | Full. |
| 18 | Running the job with now = 25 hours after activation sends one reminder; running it again at 26 hours sends none. | "at 25h one reminder is sent", "at 26h no new reminder" | Full. |
| 19 | Running it at 73 hours escalates the step to the assignee's manager and both people are notified. | "at 73h the step escalates to the assignee's manager", "both people are notified of the escalation" | Full. |
| 20 | The CSV opens in a spreadsheet with one row per request. | "CSV has a header and one row per request" | Partial: header and row count only; the file is not opened in a spreadsheet. |

The 5 assertions that are not checklist items:

- "wrong signature → 401" and "stale timestamp → 401": the interactions-endpoint tests the Phase 3 prompt asks for.
- "cron endpoint requires CRON_SECRET": the Phase 4 prompt's protected job.
- "non-admins can't export": the Phase 4 prompt's admin-only CSV.
- "Screens work on a phone (no horizontal overflow on the inbox)": section 9, "All screens must work on a phone".

Totals: 12 checklist items fully covered, 7 partly covered, 1 not covered. The blueprint's 20/20 rests on the 2026-10-15 re-check, not on this script.

## Environment

| Variable | Purpose |
|---|---|
| `DATABASE_PATH` | SQLite file path (default `approvals.db`) |
| `APP_URL` | Public URL, used in Slack links |
| `SLACK_BOT_TOKEN` | Bot token (`chat:write`, `im:write`, `users:read`, `users:read.email`) |
| `SLACK_SIGNING_SECRET` | Verifies requests to `/api/slack/interactions` |
| `CRON_SECRET` | Protects `/api/cron/tick` (sent as a Bearer token) |
| `ENABLE_DEV_SIGNIN` | `1` shows the "sign in as" switcher and allows `?now=` on the cron endpoint |

## Not built or not tested

- **Sign-in.** The app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested here.
- **Email.** Where the app sends email, it writes the message to an outbox and logs it instead of sending it. Connect an email provider yourself.
- **Scheduled jobs.** Where the app has timed work (reminders, digests, escalations), it runs from a "run job now" control or a protected endpoint. No scheduler is set up.
- **Storage.** SQLite in a single file on one machine. No backups, no multi-server setup.
- **Hosting.** Not deployed anywhere and not tested on a public address.
- **Security.** No security review has been done. See the repository's SECURITY.md before you put it anywhere other people can reach.
- A live Slack workspace: Slack was tested with signed requests, including Slack's documented example, and was not clicked in a real workspace.
- Serverless hosting: SQLite on one server. To host it serverless, implement the `Store` interface on Postgres.

This is a starting point, not a product.
