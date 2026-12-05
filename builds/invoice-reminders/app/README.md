# Invoice Reminders (Phases 1 to 4)

Invoice Reminders blueprint (BP-026). Phase 1: foundation, invoices and import. Phase 2: schedule and templates, Today's run with its preview, the daily run, the job and the Outbox. Phase 3: invoice actions (record payment, promise, dispute, note, write-off), customer pausing, broken promises with the promise-broken email, and Needs a call. Phase 4: reports and exports: the aging report by customer and its CSV export, and the reminders-sent report and its CSV export. Node 22, built-in modules only (node:http, node:sqlite, node:test). No npm dependencies.

## Run

```
npm start          # http://localhost:3100 (set PORT to change)
npm test           # node --test
```

- Port: `PORT` (default 3100).
- Database: SQLite file at `data/invoice-reminders.db` (set `DB_PATH` to change). On first start an empty database is loaded with the seed data. In development the first start does the same as "Reset to seed data". New tables (such as `daily_run`) are added to an existing database on start.
- Development mode is anything where `NODE_ENV` is not `production`.

Production sign-in: put the app behind your company's Google sign-in proxy (for example oauth2-proxy limited to your domain) and set `AUTH_EMAIL_HEADER` to the header it sets with the user's email (for example `x-forwarded-email`). The email must be on the company domain (`COMPANY_EMAIL_DOMAIN`, default: the domain of Settings > from email) and match an active Person; anyone else sees "Ask the finance lead to add you." Set `SESSION_SECRET` in production.

### Environment

| Variable | Meaning |
|---|---|
| `PORT`, `DB_PATH`, `NODE_ENV` | As above. |
| `AUTH_EMAIL_HEADER`, `COMPANY_EMAIL_DOMAIN`, `SESSION_SECRET` | Sign-in (production). |
| `CRON_SECRET` | Protects the job endpoint. **In development it defaults to `dev-cron-secret`.** In production it must be set, otherwise the job endpoint answers 503 to every call. |
| `INTERNAL_SCHEDULER=1` | Optional: the server calls the job itself every `JOB_INTERVAL_MINUTES` (default 15). Off by default; normally an external cron calls the endpoint. |

## The job (spec section 10)

Call it every 15 minutes:

```
curl -X POST -H 'X-Cron-Secret: dev-cron-secret' http://localhost:3100/jobs/reminders
# or: -H 'Authorization: Bearer dev-cron-secret'   (GET also works, for cron services that only do GET)
```

Each call:

1. Marks broken promises (R4), every day including weekends: an invoice that is still open on the day after its promise date gets a "Promise broken" note, its promise date is cleared so reminders resume with the current step, and the account owner gets the email "Kestrel Schools didn't pay INV-1035 by Oct 20" (kind `promise_broken`, written to the outbox as `queued`; with no active account owner it goes to the admins). Each promise is marked broken once. Run now does this too, before its run.
2. On a business day (Monday to Friday, company time zone) at or after Settings > send time (09:00), does the daily run once. It is safe to call any number of times: a `daily_run` row per date means the run happens at most once a day, and ReminderSent is unique on invoice and step.
3. Sends whatever is queued in the outbox. No email provider is configured, so queued emails are marked `logged`, not sent. Nothing ever leaves the app.

It answers JSON: `promises_broken` lists the promises it marked broken; `daily_run` is `ran`, `already_ran`, `before_send_time` or `not_a_business_day`, plus a summary of the run and of the outbox step. Without the right header it answers 401.

## The daily run (spec section 6)

- The **current step** of an open invoice with a balance is the latest active step whose date (due date + offset days) is on or before the run date. A step date that falls on a weekend moves to the next business day.
- These are skipped, with the reason shown in the preview: customer paused, invoice disputed, promise date today or later, no step yet, current step already sent (and the Needs a call note when the Final notice went out more than 7 days ago), a later step already sent, no contact email, customer already emailed today. Paid and written-off invoices are never considered.
- One email per customer, using the template of the most overdue invoice's step, listing every invoice (number, due date, days overdue, balance) and the total. The To is the contact email; the Cc is the customer's cc emails, plus the account owner on the Final notice when "Copy the account owner on the Final notice" is on. The Final notice is the last step of the schedule (largest offset).
- One ReminderSent per invoice and step. With the sending switch off, the emails are written to the outbox with status `held`; with it on, `queued` (then `logged` by the outbox step, because there is no email provider).

## Pages

| URL | Who |
|---|---|
| `/` Invoices (filters `?filter=overdue|disputed|promised|not_in_import`) | everyone signed in |
| `/invoices/:id` Invoice page: details, payments, reminders sent (with their outbox status), notes timeline, a "Needs a call" banner when it is on that list, and the action forms below | everyone signed in |
| POST `/invoices/:id/payments` record a payment: `amount` (dollars: `2500`, `2500.00`, `2,500.00` or `$2,500`), `date` (YYYY-MM-DD, default today, not in the future), `note` (optional). R1: more than the balance is refused; equal to the balance sets the invoice paid. Allowed on open and disputed invoices. | everyone signed in |
| POST `/invoices/:id/promise` promise to pay: `promise_date` (today to 30 days from today), `note` (optional). Open invoices only; a new promise replaces the old one. | everyone signed in |
| POST `/invoices/:id/dispute` mark disputed: `reason` (required). Stops reminders for the invoice. Open invoices only. | everyone signed in |
| POST `/invoices/:id/resolve-dispute` resolve a dispute: `note` (required). Reopens the invoice (status open). | everyone signed in |
| POST `/invoices/:id/notes` add a note: `text`, `kind` = `note` (default) or `call`. Any invoice. | everyone signed in |
| POST `/invoices/:id/write-off` write off: `reason` (required). Balance to $0.00, status written off. Open and disputed invoices. | **admin** (a member gets 403) |
| `/calls` Needs a call: open invoices whose Final notice was sent more than 7 days ago, oldest first, with the last call logged | everyone signed in |
| `/customers`, `/customers/:id` (the customer page has the pause / resume form) | everyone signed in |
| POST `/customers/:id/pause` pause reminders for every invoice of the customer: `reason` (required) | everyone signed in |
| POST `/customers/:id/resume` resume reminders: `note` (optional) | everyone signed in |
| `/run` Today's run: the preview of the next run (who gets what, and every skip with its reason), today's result once it has run, recent runs | everyone signed in |
| POST `/run` Run now (only on a business day, after the send time, once a day) | admin |
| `/aging` Aging report, totals by bucket (not yet due, 1 to 30, 31 to 60, 61 to 90, over 90 days overdue) | everyone signed in |
| `/aging?view=customer` Aging report by customer: one row per customer with an open balance, its balance in each bucket and its total, and a totals row (open and disputed invoices, paused customers included) | everyone signed in |
| `/aging/export.csv` Aging CSV export: columns `customer,not_yet_due,days_1_30,days_31_60,days_61_90,over_90_days,total`, one row per customer (as on the by-customer view, same order), then a `Total` row. Amounts as plain numbers (`12000.00`), as of today. | everyone signed in |
| `/reports/reminders` Reminders sent: one row per reminder email in a date range (by the day it went out): date, customer, invoices (each with its own step), step, to, cc, outbox status. Range: `?from=YYYY-MM-DD&to=YYYY-MM-DD` (inclusive) or `?range=this_week|last_week|this_month|last_30_days`; default this week (Monday to Sunday). A bad range answers 400. Admins also get a link to each email in the Outbox. | everyone signed in |
| `/reports/reminders/export.csv` Reminders-sent CSV export, same range parameters: columns `date,customer,invoices,step,to,status,cc` (invoices joined with `; `) | everyone signed in |
| `/import` (POST `/import/preview`, POST `/import/apply`, GET `/import/runs/:id`) | admin |
| `/schedule` Schedule and templates | admin |
| `/schedule/steps/new`, `/schedule/steps/:id` (GET form, POST save: `name`, `offset_days`, `template_id`, `active`) | admin |
| `/schedule/templates/new`, `/schedule/templates/:id` (GET form with a sample, POST save: `name`, `subject`, `body`). An unknown merge field is refused: "{amount_due} isn't a merge field." | admin |
| `/outbox` (filter `?status=held|queued|sent|logged|failed`), `/outbox/:id` | admin |
| `/settings` (GET, POST: company name, from name, from email, reply-to, time zone, send time, copy account owner on Final notice) | admin |
| POST `/settings/sending` the sending switch: `enabled=0` turns it off; `enabled=1` asks for confirmation and needs `confirm=yes` to turn it on (JSON callers get 409 without it) | admin |
| `/jobs/reminders` (POST or GET) the job | `CRON_SECRET` header |
| `/signin`, `/signout` | anyone |

Add `?format=json` (or send `Accept: application/json`) to any page for a JSON version (the CSV exports are CSV only). The CSV exports are UTF-8 with a byte order mark (so Excel reads accented names), CRLF line ends, quoted where needed; a text cell starting with `=`, `+`, `-` or `@` gets a leading `'` so a spreadsheet never runs it as a formula. The action endpoints take a form or a JSON body; browsers are redirected back to the page with a message (errors in red, nothing changed), JSON callers get `{ ok, message, ... }` or `{ error, field }` with status 400 (invalid), 403 (not allowed), 404 (unknown) or 409 (not possible in the invoice's current status). Every permission is checked on the server: a member gets 403 on every admin URL, GET or POST.

## Development controls

Shown as a yellow bar on every page when not in production, and available as HTTP endpoints (all return 404 in production). They answer JSON to scripts and redirect browsers.

| Control | Endpoint | Body |
|---|---|---|
| Current clock, signed-in person, people | `GET /dev/state` | |
| Sign in as | `POST /dev/sign-in-as` | `person_id=per_maya` (or `per_nina`, `per_theo`) or `email=theo@northwind.example`. Returns a `Set-Cookie` session. |
| Move the clock | `POST /dev/clock` | `days=1` (any whole number, keeps the local time), or `date=2026-10-19&time=09:30` (company time zone), or `iso=2026-10-19T13:30:00Z`, or `real=1` (back to real time) |
| Run job now | `POST /dev/run-job` | none. Runs the same job as `/jobs/reminders` (no secret needed in development) and reports what it did. |
| Reset to seed data | `POST /dev/reset` | none. Wipes the database, sets the clock to Thu Oct 15 2026 10:00 America/New_York and reloads the seed. |
| Sign in with any email (tests the "Ask the finance lead to add you." check) | `POST /signin` | `email=someone@example.com` |

Example (the Phase 2 acceptance checks):

```
curl -X POST localhost:3100/dev/reset
curl -c jar -X POST -d person_id=per_maya localhost:3100/dev/sign-in-as
curl -b jar 'localhost:3100/run?format=json'                 # preview: Acme $7,300 and Bluebird Final notice
curl -X POST -H 'X-Cron-Secret: dev-cron-secret' localhost:3100/jobs/reminders
curl -b jar 'localhost:3100/outbox?status=held&format=json'  # the two held emails
curl -X POST localhost:3100/dev/run-job                      # again: already_ran, nothing added
curl -X POST -d 'date=2026-10-17&time=10:00' localhost:3100/dev/clock && curl -X POST localhost:3100/dev/run-job   # Saturday: nothing
curl -X POST -d 'date=2026-10-19&time=09:00' localhost:3100/dev/clock && curl -X POST localhost:3100/dev/run-job   # Monday: Acme "Due today" for INV-1041
```

Example (the Phase 3 acceptance checks):

```
curl -X POST localhost:3100/dev/reset
curl -c jar -X POST -d person_id=per_theo localhost:3100/dev/sign-in-as
curl -b jar -X POST -H 'Accept: application/json' -d amount=2500 localhost:3100/invoices/inv_1032/payments   # INV-1032 paid
curl -b jar 'localhost:3100/run?format=json'                                    # Acme: INV-1041 only
curl -b jar -X POST -H 'Accept: application/json' -d amount=20000 localhost:3100/invoices/inv_1029/payments   # refused (400)
curl -b jar 'localhost:3100/calls?format=json'                                  # INV-1025, "Final notice sent Sep 30"
curl -b jar -X POST -H 'Accept: application/json' -d reason=x localhost:3100/invoices/inv_1025/write-off      # Theo: 403
curl -X POST -d 'date=2026-10-21&time=10:00' localhost:3100/dev/clock && curl -X POST localhost:3100/dev/run-job   # Kestrel's promise broken, Theo emailed, 14 days overdue reminder held
```

Email goes to the `notification` table (outbox) only. No email provider is configured: the "Import finished" email is stored as `logged`, reminders are `held` while the sending switch is off and `logged` when it is on; the promise-broken email to the account owner is internal, so it is `queued` and then `logged` whatever the sending switch says.

Example (the Phase 4 acceptance checks):

```
curl -X POST localhost:3100/dev/reset
curl -c jar -X POST -d person_id=per_theo localhost:3100/dev/sign-in-as
curl -b jar 'localhost:3100/aging?view=customer&format=json'   # Bluebird $12,000 in 1 to 30, Olsen & Co $900 in 31 to 60
curl -b jar localhost:3100/aging/export.csv                     # the same rows, then Total 11300.00,19600.00,900.00,0.00,0.00,31800.00
curl -X POST localhost:3100/dev/run-job                         # today's run: Acme and Bluebird, held
curl -b jar 'localhost:3100/reports/reminders?format=json'      # this week: Acme (INV-1032, INV-1041, 7 days overdue) and Bluebird (INV-1029, Final notice), held
curl -b jar localhost:3100/reports/reminders/export.csv         # the same as CSV
```
