# Equipment Tracker (Phases 1 to 4)

Register of company equipment (blueprint BP-016).

- Phase 1: sign-in, Items, Item, add/edit items, Admin: Types, Admin: Settings, seed data and development controls.
- Phase 2: the section 6 actions (check out, check in, send to repair, back from repair, retire, mark lost, found, report a problem) with R2, R3, R5, R11 and R13 enforced on the server; assignment history; People and person pages with deactivate/activate; My equipment; the found-item message for QR links; printable labels with QR codes; check-out and problem-report emails through the outbox; Admin: Outbox.

- Phase 3: warranty states and reminders (R7, R8); the scheduled job (section 11) behind a CRON_SECRET, with a development **Run job now** control; asset checks (R10): start, progress by person, answering "I have it" / "I don't have it" on My equipment, dispute emails, the 7-day reminder, close with a summary, and past checks.

- Phase 4: CSV import with a preview (R12): upload a file or paste CSV text, see every row as Ready or Error (unknown type, bad date, duplicate serial, unknown or inactive holder, and the R6 field rules), then import only the ready rows in one transaction; rows with a holder_email are created checked out to that person. CSV exports of items and assignments (section 12) as downloads.

Zero npm dependencies. Needs Node 22.5 or later (`node:sqlite`). The QR encoder (`lib/qr.js`) is written from scratch.

## Run

```sh
node server.js                 # http://localhost:3101 (PORT overrides)
node --test                    # unit + HTTP tests (116)
```

- Database: `data/app.db` (SQLite). It is created and seeded on first start.
- Development mode is on unless `NODE_ENV=production`.
- In development, a yellow bar on every page has **Sign in as** (every person), **Move the clock forward** (N days) and **Reset to seed data** (reloads the seed with dates relative to the real today and sets the clock back to real time) and **Run job now** (runs the scheduled job with the development clock and shows a summary of what it did).

## Scheduled job

Call `/cron/hourly` every hour (GET or POST) with the header `X-Cron-Secret: $CRON_SECRET` (or `Authorization: Bearer $CRON_SECRET`), for example from cron:

```sh
0 * * * * curl -fsS -X POST -H "X-Cron-Secret: $CRON_SECRET" https://equipment.fernway.example/cron/hourly
```

Each run sends warranty reminders (R8, once per item and warranty end), asset check reminders (R10, once per person, seven days after the check started) and retries failed emails. The reminders are idempotent, so hourly calls amount to the daily run. The response is a JSON summary; the last run is also shown on Admin: Outbox. Without `CRON_SECRET` the endpoint refuses with 503.

## Sign-in

Rule (both modes): the signed-in email must be in the company domain (`ALLOWED_EMAIL_DOMAIN`, default `fernway.example`) and match an **active** Person. Anyone else sees "Ask IT to add you." A person who is deactivated while signed in sees the same message on their next request.

- **Development:** use the Sign in as switcher. The sign-in page (`/signin`) also has a "Sign in with this email" box that runs any email address through the same rule, to try the "Ask IT to add you." case.
- **Production (stub):** this app does not talk to Google itself. Put it behind an authenticating proxy that performs Google sign-in limited to the company domain (for example oauth2-proxy with `--email-domain=fernway.example`, or Google Cloud IAP) and passes the verified email in a header. Set `AUTH_EMAIL_HEADER` to that header's name (for example `X-Forwarded-Email`). Make sure the proxy strips that header from incoming requests so it cannot be forged. Without `AUTH_EMAIL_HEADER`, production shows a sign-in page explaining that sign-in is not configured.
- **QR links:** an item URL (`/items/NW-0004`) opened by someone who is not signed in, or by an employee who does not hold the item, shows only "This item belongs to Fernway. If you found it, contact it@fernway.example." If the proxy protects every path, let `/items/*` through unauthenticated if finders without an account should see that message.

## Who sees what

| | IT admin | Employee |
|---|---|---|
| `/` | Items | My equipment |
| Items, People, Labels, Asset checks, Import and export (incl. the CSV downloads), Types, Settings, Outbox | yes | 403 "Only IT can open this page." |
| Item page `/items/{tag}` | full page with actions | the holder: a reduced page with Report a problem; anyone else: the found-item message only |
| Status actions | yes | refused (403) |
| Report a problem | only for an item they hold | only for an item they hold |
| Answer an asset check (My equipment) | their own questions | their own questions |

## Import and export (CSV)

Open **Import and export** (`/import`) as an IT admin.

- **Import:** choose a CSV file or paste CSV text (not both), then **Preview**. The first row is the header; accepted columns are `type,make,model,serial_number,purchase_date,cost,supplier,warranty_end,location,holder_email` (type, make and model required, any order, other columns ignored and listed). Dates are YYYY-MM-DD; cost is in dollars. The preview lists every row with Ready or Error, its errors and the tag it will get. Nothing is written until **Import N ready rows**; then the ready rows are validated again and imported in one transaction (refused if what is ready has changed since the preview). Rows with a holder_email are created checked out to that person from the moment of the import (no email is sent). The result page lists the imported items. A blank template is at `/import/template.csv`. Files must be UTF-8, up to 1 MB and 2,000 rows.
- **Export:** `/export/items.csv` (every item and field, holder name and email, warranty state today) and `/export/assignments.csv` (every hand-over). Both download as attachments, UTF-8 with a byte order mark.

The CSV parser/writer (`lib/csv.js`) and the upload parser (`lib/multipart.js`) are written from scratch.

## Email

Every email is written to the outbox (`notification` table) first, in the same transaction as the action, and delivered after the action commits. No email provider ships with this app, so notifications are marked **logged** and a one-line summary is written to the server log; Admin: Outbox (`/admin/outbox`) shows them. `createApp({ emailSender })` accepts an async `({ to, subject, body })` function to plug a provider in; a throwing sender marks the notification **failed** and never blocks the action. The scheduled job retries failed notifications (and pending ones stuck for more than 10 minutes) on every run.

## Environment

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 3101 | HTTP port |
| `NODE_ENV` | (unset) | `production` turns off development controls |
| `ALLOWED_EMAIL_DOMAIN` | fernway.example | Company email domain for sign-in and for new people |
| `AUTH_EMAIL_HEADER` | (unset) | Production: header with the proxy-verified email |
| `SESSION_SECRET` | generated and stored in the DB | Signs the development session cookie |
| `CRON_SECRET` | (unset) | Secret the scheduler sends to `/cron/hourly`; the endpoint refuses while unset |
| `BASE_URL` | from the Host header | Absolute item URLs in QR codes, labels and emails (set it in production, e.g. `https://equipment.fernway.example`) |

## Layout

- `server.js`: HTTP server and routes.
- `lib/`: `db.js` (schema), `seed.js`, `repo.js` (reads and the add/edit actions), `actions.js` (section 6 actions, people, emails), `checks.js` (asset checks, R10), `job.js` (scheduled job, R8 reminders), `importer.js` (CSV import, R12), `exporter.js` (CSV exports), `csv.js` (RFC 4180 parser/writer), `multipart.js` (upload parsing), `outbox.js` (incl. retries), `lifecycle.js` (transition table and refusal messages), `names.js` (item names in messages), `qr.js` (QR encoder and SVG), `views.js` (pages), and pure helpers: `dates.js`, `money.js`, `tags.js`, `warranty.js`, `totals.js`, `filter.js`, `validate.js`, `auth.js`, `html.js`.
- `test/`: `node --test` suites, including the Phase 1, 2, 3 and 4 acceptance checks over HTTP.
- `test-support/qr-decode.js`: an independent QR decoder used by the tests.
