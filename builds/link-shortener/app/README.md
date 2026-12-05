# Link Shortener (BP-021), Phases 1 to 4

- Phase 1, foundation and the link builder: the data model, sign-in under `/admin`, Links, New link and Edit link, the admin screens, seed data and development tools.
- Phase 2, redirects and counting: the public redirect, the not-found page and the root redirect (section 7), with clicks recorded after the response (R6, R7). Also QR codes as SVG and a 1,024-pixel PNG (section 12), destination changes with history (R4), and expiry (R5, without the email).
- Phase 3, reports and exports: the Link page chart and breakdowns (screen 3), Campaigns with source and medium breakdowns (screen 4), and the links and clicks CSV exports (section 12). Every report counts counted clicks and scans only.
- Phase 4, reminders, digest and safeguards: the daily job (section 10) with the expiry reminder and the Monday digest, behind `/api/cron/daily` and the CRON_SECRET header; the Outbox screen; the R4 confirmation before moving a scanned QR code to another domain; and R8 archiving (archive, restore, and delete only for links that were never used).

The admin screens and the short-domain paths are served by the same server: `/admin/...` is the app and every other path is public.

You need Node.js 22.13 or later. There are no npm dependencies.

## Run

```sh
npm start                    # http://localhost:3100/admin (PORT overrides the port); short links at http://localhost:3100/<slug>
NODE_ENV=production npm start   # turns off the dev tools and the dev clock
npm test                     # node:test suite
```

The SQLite database file is `data/link-shortener.db` (set `DB_PATH` to change it). On first start the app loads the section 14 seed data. In development it also sets the clock to 09:00 America/New_York on today's date.

Environment variables (all optional):

- `PORT`: default 3100.
- `NODE_ENV`: anything except `production` turns on the development tools.
- `DB_PATH`: path to the database file.
- `APP_URL`: base URL used in emailed sign-in links. The default is `http://localhost:PORT` in development and `https://<short_domain>` in production.
- `APP_NAME`: default "Northwind links".
- `COMPANY_EMAIL_DOMAIN`: default is the host of Settings → main site URL (`northwind.example`).
- `CRON_SECRET`: the secret the daily job endpoint expects (see "The daily job"). With no value the endpoint answers 503 and does nothing.
- `TRUST_PROXY`: set to `1` only when the app runs behind a proxy you control. The visitor's IP for the R7 hash is then the first `X-Forwarded-For` address. Otherwise it is the socket address.
- `GEO_COUNTRY_HEADER`: the request header (or a comma-separated list) holding the two-letter country from your host's geolocation. The default checks `CF-IPCountry`, `X-Vercel-IP-Country`, `CloudFront-Viewer-Country`, `X-AppEngine-Country` and `X-Country-Code`.

## Public paths (section 7)

| Request | Response | Recorded as |
|---|---|---|
| `GET /<slug>` (active) | 302 to the destination | `click`, counted unless it repeats the same visitor's counted click or scan on that link within 30 seconds |
| `GET /<slug>?qr=1` | 302 to the destination (without `qr=1`) | `scan`, counted on the same terms |
| A link-preview user agent (Slackbot, Twitterbot, LinkedInBot, facebookexternalhit, WhatsApp, Discordbot, TelegramBot, Applebot) | 302 | `preview`, not counted |
| Any other user agent containing bot, crawler or spider | 302 | `bot`, not counted |
| An expired link, or an active link past `expires_at` | 302 to Settings → expired fallback URL | `expired`, not counted |
| An unknown or archived slug | 404 page: "This link doesn't exist." with a link to the main site | nothing |
| `GET /` | 302 to Settings → main site URL | nothing |
| `HEAD` on any of these | the same status with no body | nothing |
| Other methods | 405 | nothing |

- Slugs match without regard to case or a trailing slash (`/Spring/` is `/spring`).
- Every redirect is a 302 with `Cache-Control: private, no-store` and no cookies.
- The lookup is one indexed query on `links.slug`, with no cache, so a destination change applies to the next click.
- Clicks go on an in-memory queue and are written on the next turn of the event loop, after the response has been sent.
- `visitor_hash` is SHA-256 of a random salt, the IP and the user agent. The salt is held only in memory and replaced when the team-time day changes, so IP addresses are never written anywhere.
- `/health` returns `ok`.

## Development tools

The yellow bar appears on every page when `NODE_ENV` is not `production`. It has:

- **Sign in as**: lists every user, including inactive ones.
- **Clock**: +1 hour, +1 day, +3 days, +7 days, or set a date and time in team time.
- **Reset to seed data**: reloads section 14 and sets the clock to 09:00 team time on the seed day.
- **Run daily job now**: runs the scheduled daily job at the development clock's time, exactly as `/api/cron/daily` does, and shows what it sent. It is on every admin page, next to Reset.
- **Outbox**: shows every email.

In production the dev routes (`/admin/dev/*`) return 404.

## Sign-in in production

Go to `/admin/sign-in` and enter a company email. If it belongs to an active user, a one-time link (valid for 15 minutes) is written to the outbox and printed to the server log, because no email provider is configured. Opening the link and pressing **Sign in** starts the session. Any other email, or an inactive user, sees "Ask an admin to add you."

## Routes

| Route | What |
|---|---|
| `GET /admin/links` | Links: search plus campaign, owner, source, medium and status filters |
| `GET /admin/links/new`, `POST /admin/links` | New link |
| `GET /admin/links/:id/edit`, `POST /admin/links/:id` | Edit link (members: own links only) |
| `POST /admin/links/preview` | JSON live preview (final URL, warnings, errors, suggested slug, QR target and QR image URL) |
| `GET /admin/links/:id?days=30\|90` | Link page: short link and Copy, QR code with SVG and PNG downloads, destination, details, a daily chart of counted clicks and scans (30 or 90 days), top countries, top referring sites, previews (and bots, repeats, expired requests) left out, change history |
| `GET /admin/links/:id/qr.svg`, `GET /admin/links/:id/qr.png` | The link's QR code (add `?download=1` to download). The PNG is 1,024 × 1,024 |
| `GET /admin/qr.svg?slug=`, `GET /admin/qr.png?slug=` | QR preview for any valid slug (New link / Edit link) |
| `GET /admin/campaigns?period=30\|90\|all` | Campaigns: each campaign with its links and counted clicks and scans, broken down by source and by medium; add, archive or restore (admin or campaign owner) |
| `GET /admin/exports/links.csv` | Links export (section 12). Takes the Links filters (`q`, `campaign`, `owner`, `source`, `medium`, `status`) |
| `GET /admin/exports/clicks.csv?from=YYYY-MM-DD&to=YYYY-MM-DD` | Clicks export (section 12) for a date range in team time (default: the last 30 days). Also takes the Links filters |
| `/admin/utm`, `/admin/presets`, `/admin/users`, `/admin/settings` | Admin screens |
| `POST /admin/links/:id/archive`, `POST /admin/links/:id/restore` | R8: archive or restore (members: own links; admins: any) |
| `POST /admin/links/:id/delete`, `DELETE /admin/links/:id` | R8: delete a link that was never used; refused with 409 for links with counted clicks or scans, any recorded visits, or change history |
| `GET /admin/outbox?kind=&status=&q=` | Outbox: admins see every email, members the emails sent to them (everyone sees every email in development) |
| `GET` or `POST /api/cron/daily` | The daily job (section 10). Needs the CRON_SECRET header; answers with a JSON summary |
| `/admin/sign-in`, `/admin/sign-in/verify`, `POST /admin/sign-out` | Sign-in |
| `POST /admin/dev/sign-in-as`, `/admin/dev/clock`, `/admin/dev/reset`, `/admin/dev/run-daily-job` | Dev tools (development only) |
| `GET /health` | `ok` |

## Reports and exports (Phase 3)

- **Counting.** Reports use counted clicks and scans only (R6). Previews are shown separately; the Link page also lists bots, repeats and expired requests that were left out.
- **Days.** Reporting days are calendar days in the Settings time zone. "Last 30 days" is today and the 29 days before it, up to now (by the app clock). The Links list, the Link page, Campaigns and the default clicks-export range all use this window. Daylight-saving days of 23 or 25 hours are handled.
- **Link page.** A server-rendered SVG chart of counted clicks and scans per day (stacked bars; 30 or 90 days), with a hover title per day and a "Show the daily numbers" table. Top 10 countries and referring sites with clicks, scans, total and share; the rest are summed in one row. Clicks with no country show as "Unknown"; with no referrer as "No referrer (direct, apps, email)".
- **Campaigns.** Every campaign, archived ones included, with its links (counted clicks, scans, total), and breakdown tables by source and by medium. Period: last 30 days (default), last 90 days or all time.
- **Links export** (`links.csv`): `short link, title, destination, source, medium, campaign, term, content, owner, created, status, counted clicks, counted scans`. One row per link matching the Links filters. Counts are all time. `created` is `YYYY-MM-DD HH:MM` in team time.
- **Clicks export** (`clicks.csv`): `date, slug, counted clicks, counted scans, previews`. One row per link per team-time day that had a counted click, a counted scan or a preview, sorted by date then slug. Ranges are inclusive, at most 731 days.
- **CSV format.** RFC 4180, UTF-8, CRLF line endings, no byte-order mark. Text cells that start with `=`, `+`, `-`, `@`, a tab or a carriage return get a leading `'` so spreadsheets don't run them as formulas.
- Both exports are on the Links page under **Export CSV**. Any signed-in user can download them (members see every link and every report).

## The daily job (Phase 4)

Schedule one request a day (an hourly schedule works too; the job is safe to run any number of times):

```sh
curl -X POST -H "X-Cron-Secret: $CRON_SECRET" https://go.northwind.example/api/cron/daily
```

The secret is accepted as `Authorization: Bearer <secret>` (what Vercel Cron sends, with GET), `X-Cron-Secret: <secret>`, or a header named `CRON_SECRET`. A missing or wrong secret gets 401 and nothing runs. Each run:

1. Marks links whose expiry has passed as expired (R5).
2. **Expiry reminders.** Every active link whose `expires_at` is in the next 3 days gets one email to its owner: "go.northwind.example/q4-podcast expires on Oct 18". If the owner has been deactivated, the active admins get it instead. A link whose expiry is changed gets a new reminder for the new date. Archived and already expired links get none.
3. **Monday digest.** From Monday 08:00 until Tuesday 08:00 (Settings time zone), each active user whose links had counted clicks or scans in the previous Monday to Sunday gets "Your links last week: 2 links, 34 clicks" (", 5 scans" is added when there were scans), listing each link's counted clicks and scans. Links count for their current owner. The 24-hour window means a once-a-day schedule at any fixed time sends it once a week; to send it at 08:00, schedule the job at 08:00 team time or hourly.
4. Writes a `daily_job_ran` event with the counts.

Running it twice sends nothing new. Each reminder (link, expiry time, recipient) and digest (user, week) has a key stored in its `email_queued` event, and a unique index on that key stops a second copy, even from two runs at the same moment.

## Outbox (section 10)

Every email is written to `notifications` first, then sent. No email provider is configured, so each one is printed to the server log and marked `logged` (a provider would set `sent`, or `failed` with the error). The Outbox screen lists emails newest first with when each was queued, its kind (expiry reminder, weekly digest, user added, sign-in link), recipient, subject (open it for the body) and status. It can be filtered by kind and status and searched by recipient or subject. In production, sign-in link bodies are hidden.

## R4 confirmation and R8 archiving (Phase 4)

- **R4.** Saving a destination on a different domain (`www.` ignored) for a link with counted scans in the last 30 days stops with "This link is in a QR code that was scanned 57 times in the last 30 days." and a **Yes, change the destination** button. The confirmation is tied to that exact new destination. The live preview warns before you save.
- **R8.** The Link page has **Archive link** (owner or admin). An archived link returns the not-found page; its slug stays taken and its history and counts are kept. **Restore link** makes it active again, or expired if its expiry has passed. Both are recorded in the change history. **Delete link** appears only for a link that was never used: no counted clicks or scans (R8), no recorded visits of any kind and no change history (R9 keeps those for good). Any other delete request, including a direct one, is refused with 409.

## Layout

- `src/redirect.js`: the public paths (section 7), agent classification, the R7 visitor hash, the deferred click recorder (R6) and expiry (R5).
- `src/qr.js`: the QR encoder (byte mode, level M, versions 1 to 40, Reed-Solomon, masking, format and version information).
- `src/qr-render.js`: SVG and PNG output (a PNG writer built on `node:zlib`).
- `src/rules.js`: pure rules (R1 slugs, R2 destinations, R3 / section 6 UTM building).
- `src/reports.js`: Phase 3 reports (team-time day windows, the Link page report, Campaigns, both CSV exports).
- `src/charts.js`: the server-rendered SVG daily chart.
- `src/links.js`: the link service (validation, R8 ownership, R4 change history and the QR confirmation, archive, restore and delete, status after an expiry edit, the Links list).
- `src/jobs.js`: the daily job (expiry reminders, the Monday digest) and the CRON_SECRET check.
- `src/admin.js`: sources and mediums, presets, users, settings, campaigns and the outbox list with its filters.
- `src/store.js`: settings, events, and the outbox (`queueEmail` with one-off keys, `deliver`).
- `src/auth.js`: sign-in links and sessions.
- `src/seed.js`: section 14 seed data and the reset.
- `src/clock.js`: the single "now" with the dev offset.
- `src/db.js`: the schema.
- `src/app.js`: the HTTP routes.
- `src/views.js`: the HTML.

## Expiry (R5)

- At `expires_at` a link becomes `expired` and redirects to the expired fallback URL.
- The status is updated in three places: on the next click of that link (after the response), before every signed-in admin request, and once a minute in the running server.
- On Edit link, clearing the expiry of an expired link, or moving it later, makes the link active again. That status change is kept in the history.
- The reminder email 3 days before is sent by the daily job (see above).

## Tests

`npm test` runs the whole suite. The QR encoder is checked against standard reference values: format and version information, the Reed-Solomon generator and the "HELLO WORLD" 1-M codewords, the alignment table, and level M capacities. A test decoder then reads the modules back from the matrix, from the SVG and from the PNG pixels. When `python3` with OpenCV (`cv2`) is installed, one more test scans the PNGs with OpenCV's QR detector; otherwise that test is skipped.

`test/jobs.test.js` covers the daily job (the digest window across DST, reminders, digests, dedupe, the CRON_SECRET check), the R4 confirmation and R8 archiving. `test/phase4.test.js` walks the Phase 4 acceptance checks over HTTP from a fresh reset, plus the cron endpoint, the dev control on every admin page and the Outbox in production.
