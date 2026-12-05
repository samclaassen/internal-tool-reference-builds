# Status Page (Blueprint BP-020), Phases 1 to 4

A public status page for Larkspur with a team admin area. Phase 1 covers the data model, team sign-in,
Settings, Team, Components and groups, the public Status page, Incident pages and History, the seed data and
the development tools. Phase 2 adds the admin Dashboard, the Incident editor with templates, the incident
actions (draft, publish, update, resolve, delete drafts, corrections), Maintenance with the every-minute job,
Templates and the Activity log. Phase 3 adds Subscribe and Manage subscription (double opt-in), the
Subscribers screen, every section 10 email written to the outbox, the Outbox screen, `/history.atom` and
`/api/v1/status.json`. Phase 4 adds the automation webhook for monitoring tools (R10), the Automation screen,
and postmortems on resolved incidents (incident page and Atom feed).

No npm dependencies: Node.js 22 built-ins only (`node:http`, `node:sqlite`, `node:test`).

## Run it

```sh
cd app
node --disable-warning=ExperimentalWarning src/server.js
# or: npm start
```

Open http://localhost:3100. On first start the database is created and the section 14 seed is loaded, with
dates relative to today.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3100` | HTTP port |
| `DATABASE_PATH` | `./data/status-page.db` | SQLite database file (created if missing) |
| `NODE_ENV` | (unset = development) | `production` turns the development tools off and enables 30-second public caching |
| `CRON_SECRET` | (unset) | Secret for `POST`/`GET /api/cron/every-minute`. Send it as `X-Cron-Secret: <secret>` or `Authorization: Bearer <secret>`. Unset = endpoint disabled (401) |
| `DISABLE_SCHEDULER` | (unset) | `1` stops the server from running the every-minute job itself (use when an external cron calls the endpoint; running both is safe) |
| `ALLOWED_EMAIL_DOMAIN` | `larkspur.example` | Only team members with an email at this domain can be added or sign in |
| `BASE_URL` | learned | Origin used for links in emails and the Atom feed (e.g. `https://status.example.com`). Unset: the origin of development requests or of signed-in team members is remembered. **Set it in production.** |
| `EMAIL_WEBHOOK_URL` | (unset) | Email provider: each email is POSTed as JSON `{from, to, subject, text, headers}`; a non-2xx answer marks it failed. Unset = no provider, emails are written to the outbox with status `logged` |
| `EMAIL_WEBHOOK_TOKEN` | (unset) | Sent as `Authorization: Bearer <token>` to the provider |
| `TRUST_PROXY` | (unset) | `1` = take the visitor IP for the subscribe rate limit from `X-Forwarded-For` (only behind a proxy you control) |
| `COOKIE_SECURE` | (unset) | Set to `1` in production behind HTTPS if `X-Forwarded-Proto` is not sent |

Example trial run on another port with a throwaway database:

```sh
PORT=3200 DATABASE_PATH=/tmp/sp.db node --disable-warning=ExperimentalWarning src/server.js
```

## Tests

```sh
npm test
```

Runs the `node:test` suites in `test/`: uptime maths, status rules and append-only history, permissions
(over HTTP), seed data, public pages and R11, the development tools, incidents (R4 to R6, R12, the Phase 2
acceptance checks over HTTP), maintenance (R7 job, CRON_SECRET endpoint, "Run scheduled job now"),
subscribers (R8, R9), emails and the outbox (section 10, retries, bounces) and the Phase 3 acceptance
checks over HTTP (subscribe, manage, Subscribers, Outbox, Atom feed, JSON API), the automation webhook
(R10, auto-publish off and on, the Automation screen, the Phase 4 acceptance checks 1 to 3 over HTTP) and
postmortems (acceptance check 4). 114 tests in 13 files.

## Every-minute job (R7)

Starts and completes maintenance at its times, emails the 1-hour reminder, delivers queued emails and
retries failed ones (up to 3 attempts per email), and is safe to run twice. It runs:

- inside the server at the top of every minute (unless `DISABLE_SCHEDULER=1`);
- from an external scheduler: `curl -X POST -H "X-Cron-Secret: $CRON_SECRET" https://status.example.com/api/cron/every-minute`
  (a session cookie is not enough; without the secret the answer is 401);
- in development, from the **Run scheduled job now** button, and straight after the clock is set or moved.

## Subscribers and emails (Phase 3)

- **Subscribe** at `/subscribe` (linked from the status page): email, then "All components" or the
  components you want. A hidden honeypot field and 5 attempts per IP address per hour (the 6th gets
  **429**). A confirmation email goes to the outbox; the link (`/subscribe/confirm/<token>`) expires after
  7 days. Subscribing again with the same address resends the confirmation, never a duplicate.
- **Manage** at `/subscription/<token>` (link in every email): change components, unsubscribe, subscribe
  again. **Unsubscribe** at `/unsubscribe/<token>` works in one click (GET), and mail apps can POST to it
  (`List-Unsubscribe` and `List-Unsubscribe-Post` headers).
- **Who is emailed (R9)**: confirmed, not unsubscribed subscribers who follow all components or a
  component the incident (or maintenance) affects, once per update, only when notify is on.
- **Outbox** (`/admin/outbox`, admins and responders): every email with recipient, subject, headers and
  body, with clickable links. With no provider every email is `logged`.
- **Subscribers** (`/admin/subscribers`, admins only): search, filter, export CSV, remove.
- **Feed and API**: `/history.atom` (one entry per incident and maintenance) and `/api/v1/status.json`
  (CORS `*`). Both cached 30 seconds in production.

## Automation webhook (Phase 4, R10)

Each component has a secret token. Admins see every component's full URL and token on **Automation**
(`/admin/automation`), with a copyable `curl` example, the last status reported, and the incident automation
opened. There they also choose the template used by automation, turn **Auto-publish** on or off, and
regenerate a token (the old one stops working at once). Responders get 403.

```sh
curl -X POST http://localhost:3100/api/automation/cmp_payments \
  -H "X-Status-Token: <token from the Automation screen>" \
  -H "Content-Type: application/json" \
  -d '{"status": "major_outage"}'
```

- `status` is one of `operational`, `degraded_performance`, `partial_outage`, `major_outage` (otherwise 400).
- A wrong or missing token gets **401** and changes nothing. Unknown component: 404. Hidden component: 409.
- A status equal to the last one reported is ignored (200 with `"ignored": true`). Before any report,
  `operational` is assumed.
- **Auto-publish off** (default): a problem creates one draft incident from the component's template and
  emails every active team member (`Monitor reports Payments: major outage (draft incident INC-0015)`). The
  public page does not change. A different problem while the draft exists updates the draft. A later
  `operational` emails the team about the recovery and leaves the draft for a person.
- **Auto-publish on**: a problem publishes the incident (or posts an update to the one automation opened)
  and sets the component's status; subscribers are emailed (R9). `operational` resolves the incident
  automation opened, and R6 decides what the component shows.
- The answer is JSON: `action` (`draft_created`, `draft_updated`, `published`, `updated`, `resolved`,
  `recovery_reported`, `reported_only`), `incident`, `incident_status`, `public_status`.
- Every accepted report is in the Activity log with the actor "automation" (filter: Who = automation).
  The page is cached at most 30 seconds in production, so the public page can lag by that much.

## Postmortems (Phase 4)

Open a resolved incident in the editor (`/admin/incidents/INC-0013`, admins and responders) and write the
postmortem in Markdown (headings, lists, bold, italic, code, https links; up to 20,000 characters). It is
shown on the public incident page below the updates, linked from History, and included in the incident's
`/history.atom` entry (whose `<updated>` time moves to when it was posted). Saving it empty removes it.
Every add, edit and removal is in the Activity log with the previous text. Subscribers are not emailed.
Open incidents and drafts can't have one yet (403).

## Signing in

- **Visitors** never sign in. `/`, `/incidents/INC-0013` and `/history` are public and work without JavaScript.
- **Team members** go to `/sign-in` (or `/admin`, which redirects there), enter their work email, and get a
  one-time sign-in link valid for 15 minutes. Only active team members at `ALLOWED_EMAIL_DOMAIN` get a link.
  The link goes through the outbox (status `logged` with no provider) and is printed in the server log; in
  development it is also shown on the page. On the Outbox screen only the recipient can see it.
- Inactive team members are treated as signed out everywhere, at once.
- Admins see Dashboard, Incidents, Maintenance, Components and groups, Templates, Team, Settings,
  Subscribers, Automation, Activity log and Outbox. Responders see Dashboard, Incidents, Maintenance, a read-only Components and groups list,
  the Activity log and Outbox; Templates, Team, Settings, Subscribers, Automation and update corrections are not offered and direct requests get
  **403**. Actions the current state doesn't allow (deleting a published incident, updating a resolved one,
  moving an incident status backwards, cancelling maintenance that already started…) also get **403**.
  Signed-out requests to `/admin…` redirect to `/sign-in`.

## Development tools (only when `NODE_ENV` is not `production`)

At the bottom of every page, in `<section id="dev-tools">`:

- **Sign in as**: `<select id="dev-sign-in-as">` with each team member (e.g. "Owen Price (responder)") and
  "Sign out (visitor)", then **Sign in**. Posts to `/dev/sign-in`.
- **Set clock**: date and time in the page time zone (Settings), posts to `/dev/clock`.
- **+10 minutes / +1 hour / +1 day**: moves the app clock forward (`/dev/clock/advance`).
- `#dev-clock` shows the app clock in the page time zone.
- **Run scheduled job now**: runs the every-minute job at the app clock time (`/dev/run-job`). Setting or
  moving the clock also runs the job straight away.
- **Reset to seed data**: wipes the data, reloads the seed relative to today, and sets the clock back to real
  time (`/dev/reset`). Also available from the command line: `npm run seed`.

Every form posts and redirects back to the page you were on. In production the block is not rendered and
`/dev/*` returns 404.

## Layout

```
src/server.js      entry point and createServer() for tests
src/app.js         routing, request context, sign-in routes, dev tools routes
src/db.js          SQLite schema (section 5) and helpers
src/seed.js        section 14 seed and reset
src/clock.js       now() with the dev clock offset (section 11)
src/time.js        time-zone formatting and conversion (Intl)
src/status.js      R1 overall status, R3 uptime maths and the 90-day bars
src/model.js       queries, setComponentStatus (R2), events, outbox
src/rules.js       rule errors, numbering, R6 reconciliation (componentClaims, reconcileComponent)
src/incidents.js   section 7 incident actions (R4, R5, R6, R12)
src/maintenance.js maintenance actions and the every-minute job (R7)
src/emails.js      email content for section 10
src/subscribers.js R8 subscribe/confirm/manage/unsubscribe, rate limit, R9 recipients
src/notify.js      writes incident and maintenance emails to the outbox (R9)
src/automation.js  R10 automation webhook rules, automation settings and tokens
src/outbox.js      outbox: enqueue, deliver (logged/sent/failed), retries, bounces
src/auth.js        sessions, sign-in links, role permissions
src/routes/        public and admin screens (incidents.js: Dashboard and editor; maintenance.js;
                   templates.js; activity.js; admin.js: components, team, settings;
                   subscribe.js: public Subscribe/Manage; subscribers.js: Subscribers and Outbox;
                   feeds.js: /history.atom and /api/v1/status.json;
                   automation.js: the webhook and the Automation screen)
src/views/         page layout and dev tools
test/              node:test suites
```
