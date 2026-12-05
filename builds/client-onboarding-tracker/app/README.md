# Client Onboarding Tracker

A small web app that tracks client onboarding (blueprint BP-006) for a team of 2 to 25 people. Each client engagement is a project copied from a template. It moves through four fixed stages, Kickoff → Setup → Training → Live, and a strict gate at the end of each stage. The app has:

- a Board, My tasks, Projects (with CSV export for admins) and Handoffs
- project pages with checklists, handoffs, holds, date shifts and an activity log
- email notifications and a daily digest, sent through an outbox
- a read-only client progress link at `/p/<token>`, which needs no sign-in

It uses Node 22 with no npm dependencies: `node:http`, `node:sqlite`, pages rendered on the server, and `node:test`.

## Run it

```sh
npm start            # http://localhost:3100
```

In development (any `NODE_ENV` except `production`), an empty database is seeded the first time the app starts. You sign in with the "Sign in as" switcher. Admin → Settings has the clock control and "Reload seed data", and Admin → Outbox has "Run job now".

Environment variables (all optional in development):

| Variable | Purpose |
|---|---|
| `PORT` | Port to listen on (default 3100). |
| `NODE_ENV` | `production` turns off the development tools and requires Google sign-in. |
| `DATA_DIR` / `DB_PATH` | Where the SQLite database lives (default `data/app.db`). |
| `APP_BASE_URL` | The public base URL, e.g. `https://onboarding.example.com`. Used for the Google callback and for the client links shown on project pages. Without it, the client-link base comes from the request's Host header. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ALLOWED_EMAIL_DOMAIN` | Google sign-in limited to your company domain (production). |
| `SESSION_SECRET` | Signs session cookies (otherwise a random secret is kept in `data/.session-secret`). |
| `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_NAME` | Create the first admin when the production database is empty. |
| `CRON_SECRET` | Protects the scheduled job. Call `GET` or `POST /api/cron/tick` every hour with `Authorization: Bearer <secret>` (or `X-Cron-Secret`). |

No email provider is configured, so notifications are marked "logged" in the outbox instead of being sent.

## Test it

```sh
npm test
```

This runs every `test/*.test.js` file with `node:test`, one file at a time, against in-memory databases. It doesn't touch `data/`.
