# Internal Knowledge Base: Phases 1 to 4

Blueprint BP-039, built one phase at a time.

- **Phase 1:** the data model, sign-in, Admin → People (with teams), Admin → Collections, the seed data and the development toolbar.
- **Phase 2:** the Card page (with History, Compare and Activity), Collections, the Card editor and My cards. It also adds trust and the verification score (section 6) and every card action in section 7: create, edit draft, publish, edit, verify, flag, withdraw a flag, change owner, archive, restore, delete a draft, plus follow and unfollow.

- **Phase 3:** Search (home) with Recently changed, built on one pure search function with the word, term, matching and ranking rules of section 8; the SearchLog (R14), written only by a submitted search; Insights; and Admin → Export (the Cards CSV). Insights and Export are admin-only on the server.

- **Phase 4:** every notification in section 11, written to the outbox in the same transaction as its action and sent after it commits (R13, R17), with Admin → Outbox; the scheduled job at `/api/cron/tick` (section 13); the `/kb` Slack command (section 12) with Link Slack accounts in Admin → People; and two more toolbar tools, "Run scheduled job now" and the "Slack command tester".


It has no dependencies. It needs Node 22.13 or newer (built with v22.23), and uses `node:http`, the built-in `node:sqlite` and `node:test`.

## Run it

```sh
npm start                      # http://localhost:3000, development mode
```

On first start in development, an empty database is filled with the seed data automatically. Pick a person under **Development tools** at the bottom of any page to sign in. Dana Ruiz and Ben Cho are admins.

Environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_PATH` | `./data/kb.sqlite` | SQLite database file (created if missing) |
| `NODE_ENV` | (unset) | `production` turns off the development toolbar. Any other value means development. |
| `CRON_SECRET` | (unset) | The scheduled job's secret: `/api/cron/tick` needs `Authorization: Bearer <CRON_SECRET>`. Unset means every call gets 401 |
| `APP_URL` | `http://localhost:<PORT>` | The app's public address, used for card links in emails and Slack replies, e.g. `https://kb.pinecrest.example` |
| `RESEND_API_KEY`, `EMAIL_FROM` | (unset) | Optional email provider ([Resend](https://resend.com)'s HTTP API), e.g. `EMAIL_FROM="Knowledge Base <kb@pinecrest.example>"`. With either unset, no provider is configured and emails are marked `logged`, not sent |
| `SLACK_SIGNING_SECRET` | (unset; `dev-signing-secret` in development) | Checks that `/kb` requests come from Slack. Unset in production means every Slack request gets 401 |
| `SLACK_BOT_TOKEN` | (unset) | The Slack app's bot token (`xoxb-…`), used only by Admin → People → Link Slack accounts |
| `SLACK_API_BASE` | `https://slack.com/api` | Only for tests: where Link Slack accounts sends `users.lookupByEmail` |
| `TRUSTED_EMAIL_HEADER` | `x-forwarded-email` | Production only: the header your sign-in proxy uses to pass the signed-in email |
| `ALLOWED_EMAIL_DOMAIN` | (unset) | Production only: optional company domain, e.g. `pinecrest.example` |
| `SESSION_SECRET` | `dev-session-secret` | Signs the development sign-in cookie |
| `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_NAME` | (unset) | Production only: creates the first admin when the database has no people |
| `COMPANY_NAME` | `Our company` | Production only: company name used when the database is first created |

To load the seed data (section 15) by hand, run the script below. It deletes every row first. The toolbar's **Reset to seed data** runs the same `loadSeed()` function.

```sh
npm run seed                   # uses DATABASE_PATH
```

## Screens and routes

| Route | What |
|---|---|
| `GET /` | Search. With an empty box: Recently changed (the 10 most recently published versions you can see) |
| `GET /?q=vpn+not+working` | A submitted search: up to 20 results with number, title, collection, trust and "Updated …". Writes one SearchLog row when the query has a term (R14) |
| `GET /insights` | Admins: verification score overall and by collection, Needs review by owner, Searches with no results (last 30 days) |
| `GET /admin/export` | Admins: the Export page with the Cards CSV button |
| `GET /admin/export/cards.csv` | Admins: `cards-YYYY-MM-DD.csv`, one row per card in any status |
| `GET /collections` | Every collection you can see, with "5 cards · 2 verified (40%)" |
| `GET /collections/:id` | Its published cards A to Z with trust. Editors also get `?tab=drafts`, `?tab=archived` and New card |
| `GET /collections/:id/new`, `POST /collections/:id/cards` | Card editor for a new card (`action=save_draft` or `publish`) |
| `GET /cards/101` (or `/cards/KB-101`) | Card page: trust, body (Markdown), questions, tags, update line, owner, open flags, actions, History, Activity |
| `GET /cards/101/edit`, `POST /cards/101/edit` | Card editor (`action=save_draft` for drafts, `publish` to publish or to publish a new version) |
| `GET /cards/101/compare/2` | Version 2's body against version 1, line by line |
| `POST /cards/101/verify`, `/flag`, `/withdraw`, `/owner`, `/archive`, `/restore`, `/delete`, `/follow`, `/unfollow` | The other card actions |
| `GET /my-cards` | Your cards: Unverified (with the reason), Due soon, Verified, and drafts you created |
| `GET /admin/outbox`, `GET /admin/outbox/:id` | Admins: every notification, newest first (time, recipient, kind, subject, status, attempts, last error); a row opens its body |
| `POST /admin/people/link-slack` | Admins: Link Slack accounts (section 12, setup step 3) |
| `GET` or `POST /api/cron/tick` | The scheduled job. Needs `Authorization: Bearer <CRON_SECRET>`, otherwise 401 "Unauthorized" and nothing runs. Answers JSON with what it did |
| `POST /api/slack/command` | The `/kb` slash command. Signed by Slack; a bad signature or a timestamp more than 5 minutes from now gets 401 and does nothing |

Every action is checked on the server (R1). Send `Accept: application/json` to get `{"error": "..."}` or `{"ok": true}` instead of a page. `GET` card, collection and My cards pages also answer in JSON, which is handy for direct requests. Refusals return 403 (permission), 409 (wrong state or a newer version) or 400 (field rules). Cards you can't see return 404 "Not found".

### Production sign-in (placeholder)

With `NODE_ENV=production`, the app trusts the email in `TRUSTED_EMAIL_HEADER`. Put it behind a sign-in proxy, for example oauth2-proxy with Google sign-in limited to your company domain, and make sure clients can't set that header themselves. The email must match an active person, otherwise the visitor sees "Ask an admin to add you." In production the development toolbar and every `/dev/*` endpoint don't exist (they return 404), and the clock is the real time.

## Notifications and the outbox

Every notification in section 11 is written to the `notification` table as `queued` inside the action's own transaction, so a refused or rolled-back action writes none (R17). After the commit the app sends the new rows:

- With no email provider (the default here), each row is marked `logged` and nothing is sent. Read them in **Admin → Outbox**.
- With `RESEND_API_KEY` and `EMAIL_FROM` set, each send attempt adds 1 to `attempts`. Success sets `sent` and `sent_at`; failure sets `failed` and `last_error`. The action is never blocked or undone. The scheduled job retries `queued` and `failed` rows until they reach 5 attempts.

Recipients are always active people who can still see the card (R2, R13), and nobody is emailed about their own action.

## The scheduled job

Call it every hour from any scheduler that can request a URL:

```sh
curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<your-app>/api/cron/tick
```

From 08:00 in the team time zone, once per date, it queues review_due and review_overdue emails (at most one of each per review cycle, using `reminder_sent_for` and `overdue_sent_for`), deletes SearchLog rows older than 90 days and sets `last_daily_run_at`. On every call it retries unsent emails. In development, the toolbar's **Run scheduled job now** runs the same job with the development clock and shows what it did.

## Slack: the `/kb` command

The app answers `/kb how do I connect to the VPN`, `/kb post KB-101` and `/kb help` (section 12). In development you can try it without Slack: the toolbar's **Slack command tester** sends a real signed request to `/api/slack/command` as any linked person or as an unlinked user (`U0NOBODY`), with a good signature, a wrong one, or a timestamp 10 minutes old, and shows the HTTP status and the JSON reply.

### Slack app settings

Do this once, as a Slack workspace admin:

1. Go to <https://api.slack.com/apps>, click **Create New App**, pick **From scratch**, name it (for example "Knowledge Base") and pick your workspace.
2. **Features → Slash Commands → Create New Command**:

   | Field | Enter exactly |
   |---|---|
   | Command | `/kb` |
   | Request URL | `https://<your-app>/api/slack/command` (your `APP_URL` followed by `/api/slack/command`) |
   | Short Description | `Search the knowledge base` |
   | Usage Hint | `[question] or post KB-101` |
   | Escape channels, users, and links sent to your app | leave unticked |

   Click **Save**. Slack adds the `commands` scope for you.
3. **Features → OAuth & Permissions → Scopes → Bot Token Scopes**: click **Add an OAuth Scope** and add `users:read.email`. That is the only scope the app uses. If Slack also asks for `users:read` when you install, add it; it only lets the app see names.
4. **Settings → Install App** (or **OAuth & Permissions → Install to Workspace**): install it and allow. Copy the **Bot User OAuth Token** (starts with `xoxb-`) into the app's environment as `SLACK_BOT_TOKEN`.
5. **Settings → Basic Information → App Credentials**: click **Show** next to **Signing Secret** and copy it into the environment as `SLACK_SIGNING_SECRET`. (Not the Client Secret, and not the deprecated Verification Token.)
6. Set `APP_URL` to the app's public `https://` address so the links in replies work, and restart the app.
7. In the knowledge base, open **Admin → People** and click **Link Slack accounts**. Each active person without a Slack user ID is looked up by email; the Slack column then shows the ID, or the lookup error (for example `users_not_found`). You can also type an ID by hand on a person's page.

Nothing else is needed: no Event Subscriptions, Interactivity, Redirect URLs or App Home settings. Slack doesn't allow slash commands in threads, so people use `/kb` in a channel or a direct message.

The 5-minute timestamp check uses the app's clock. In development that is the frozen development clock, so a real Slack workspace pointed at a development server is refused unless you set the toolbar clock to the current time. Use production mode (the real clock) for a real workspace.

## Run the tests

```sh
npm test
```

The tests cover:

- Every Phase 4 acceptance check, run in order on one seed over HTTP (`test/phase4-acceptance.test.js`).
- The Slack command (`test/slack.test.js`): a valid signature, a wrong signature and an old timestamp (as pure checks and over HTTP, with no SearchLog row on a refusal), person lookup, help, search, post, escaping, and Link Slack accounts against a fake Slack API.
- The Phase 4 rules (`test/phase4-rules.test.js`): every section 11 notification and its recipients (R13, R2, nobody about their own action), R17 (same transaction, failed sends don't block, retries up to 5 attempts), Admin → Outbox, the job's Authorization header, once per date from 08:00, the review markers, the 90-day SearchLog clean-up, and production mode.
- Search (section 8): the word, term and scoring rules, and one test per worked-example row.
- Every Phase 3 acceptance check, run in order on one seed over HTTP.
- The Phase 3 rules: R14 (one SearchLog row per submitted search, none otherwise, no person stored), R18 (Search, Insights and Export write nothing; only `src/search-ops.js` writes SearchLog rows), R2 in search and Recently changed, admin-only Insights and Export, and the CSV format.
- The seed data, row by row.
- Trust and the verification score (section 6): one test per worked example, the time zone example, and the seed scores.
- Markdown display (R16) and the line-by-line diff.
- Every Phase 2 acceptance check, run in order on one seed over HTTP.
- The Phase 2 rules on the server: R1, R2, R4 to R11, R18 (reads write nothing) and R19 (one event per action).
- Time zone conversion and date formatting.
- The check that nothing outside `src/clock.js` reads the current time.
- Every Phase 1 acceptance check, run over HTTP against a temporary database.
- Production mode: no toolbar, `/dev/*` returns 404, sign-in comes from the header.

## Layout

```
server.js            entry point
scripts/seed.js      npm run seed
src/config.js        environment settings
src/db.js            schema (section 5), transactions
src/clock.js         the one now(); the development clock
src/time.js          time zone and date display helpers (no current-time reads)
src/seed.js          section 15 seed data (used by the script and the reset button)
src/auth.js          development cookie / production trusted header sign-in
src/admin-ops.js     people, teams and collections rules (R3, R15)
src/trust.js         trust and the verification score (section 6), pure functions
src/search.js        words, terms, matching and ranking (section 8), pure functions
src/search-ops.js    search inputs, the SearchLog write (R14) and Recently changed
src/search-pages.js  Search (home) screen
src/insights.js      Insights data and the Cards CSV
src/insights-pages.js Insights and Admin → Export screens
src/notifications.js the section 11 notifications: recipients and texts, queued in the action's transaction
src/outbox.js        sending the outbox after the commit: logged, sent or failed, and retries (R17)
src/outbox-pages.js  Admin → Outbox screen
src/job.js           the scheduled job (section 13) and the CRON_SECRET check
src/slack.js         the /kb command (signature, person, help, search, post) and Link Slack accounts
src/card-ops.js      card visibility (R2) and every section 7 action (R1, R4 to R11, R19)
src/card-pages.js    Card, Collections, Card editor and My cards screens
src/markdown.js      safe Markdown for card bodies (R16)
src/diff.js          line-by-line diff for Compare
src/html.js          HTML escaping, layout, development toolbar
src/app.js           routes and pages
test/                node:test suites
```
