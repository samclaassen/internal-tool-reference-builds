# Inventory Tracker (BP-019), Phases 1 to 4

A shared stock list for Brightside Cleaning Co.: people, locations, suppliers and items, with
quantities per location kept as the sum of permanent movements. Zero dependencies: Node.js 22
(`node:http`, `node:sqlite`, `node:test`) and server-rendered HTML.

Phase 1 covers the data model, sign-in, People, Locations, Suppliers, Items (create, edit, photo
upload, archive), the Items list and the Item page, the seed data and the development controls.

Phase 2 adds recording stock: **Use** and **Move** (everyone) and **Adjust** (admins) on the Item page
and the Location page (`/l/<code>`), with no negative stock (R1), permanent movements (R2) and the
low stock email (R4) enforced on the server; the **Outbox** screen (`/outbox`, admins); **Labels**
(`/labels`, admins: US Letter sheets of 30 QR labels, 3 across by 10 down); and **Scan** (`/scan`:
camera via the browser's `BarcodeDetector`, plus a text box for typing or keyboard-style scanners).

Phase 3 adds **purchase orders** (`/purchase-orders`): blank drafts or drafts made from **reorder
suggestions** (`/reorder`, one draft per supplier), line editing, Send (emails the supplier), Receive
into a chosen location (everyone, partial receipts allowed), Close short and Cancel, with on order (R3),
suggestions (R5) and unit cost on receipt (R6) on the server. The purchase order emails and the overdue
reminder go to the outbox; a **daily job** (`/cron/daily`, protected by `CRON_SECRET`, plus a "Run daily
job now" button in the development bar) sends overdue reminders and retries failed emails.

Phase 4 adds **counts** (`/counts`, R7): anyone starts a blind count for one location, enters what they
count and submits it, which emails every admin "Count C-0001 at Van 1 is ready to review (2 differences)";
admins review the differences in units and value, recount or confirm any line flagged "Changed during
count", and approve, which posts one "count" movement per difference. It also adds **reports** (`/reports`,
admins): stock value by location and by supplier, low stock with on order, usage by item over the last 30 or
90 days, and the **movement export** (`/reports/movements.csv`).

## Run it

```sh
cd app
PORT=3100 CRON_SECRET=dev-cron-secret node src/server.js
# then open http://localhost:3100
```

On first start the database is created at `app/data/inventory.db` and loaded with the section 14
seed data, with all dates relative to today. In development, use the yellow development bar at the
top of every page to sign in as Dana, Marco, Priya or Tom.

Node prints an `ExperimentalWarning` for `node:sqlite`; it is harmless.

## Tests

```sh
cd app
npm test
```

Runs every `test/*.test.js` with `node --test`: seed data, the business rules (R1, R2, R4, R8, R9,
R10, uniqueness, validation, permissions), sign-in, and HTTP-level checks of the screens and the
development controls (including that they are absent in production). Phase 2 tests:

- `test/stock.test.js`: Use, Move and Adjust, R1 (including two workers with their own database
  connections taking the last units at the same moment), R2, R4 (one email per admin, cleared above
  the reorder point, sent again when low again), and failed emails never blocking the action.
- `test/phase2-http.test.js`: the six Phase 2 acceptance checks in order over HTTP, plus the
  Location page, Scan misses, Labels, Outbox and the JSON endpoints.
- `test/qr.test.js`: the built-in QR encoder. One test also decodes the codes with OpenCV when
  `python3` with `cv2` is installed, and is skipped otherwise.

Phase 3 tests:

- `test/purchasing.test.js`: R3, R5 (worked example, boundary, one draft per supplier), drafts and line
  editing, Send (expected date, supplier email), Receive (partial, over-receipt message, inactive
  location, all or nothing), R6 (cost and value change, cost history), Close short, Cancel (supplier
  email only when sent), R9 for purchase orders, and the daily job (overdue once, fallback recipients,
  failed email retry).
- `test/phase3-http.test.js`: the six Phase 3 acceptance checks over HTTP, in order, after the Phase 2
  checks; the cron endpoint's secret; the development bar button; staff visibility; draft editing;
  production mode.

Phase 4 tests:

- `test/counts.test.js`: R7 (expected stored at the start, blind presentation for staff and for everyone
  while open, one unfinished count per location, saving and submitting, "Changed during count" flags
  including a movement in the same millisecond, recount and confirm, a later movement needing a new
  confirmation, approval posting counted minus on hand), the count submitted email (subject, recipients,
  singular and "no differences" wording, failed email not blocking), cancelling, adding a found item, R4
  through a count, R1 and R2.
- `test/reports.test.js`: stock value by location and supplier against section 14, R6 revaluation, low
  stock with on order, usage windows (30 and 90 days, moved by the development clock), admin-only access,
  and the CSV export (columns, every movement, PO and count numbers, quoting, formula protection).
- `test/phase4-http.test.js`: the five Phase 4 acceptance checks over HTTP in order from a reset, staff
  visibility, cancelling, the Location page link and production mode.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3100` | HTTP port. |
| `NODE_ENV` | (unset) | Anything other than `production` is development mode: the development bar (sign in as, move the clock forward, run daily job now, reset to seed data) is shown and its `/dev/*` routes exist. In production they are not rendered and the routes return 404. |
| `DB_PATH` | `app/data/inventory.db` | SQLite database file. |
| `UPLOADS_DIR` | `uploads/` next to the database | Where item photos are stored. |
| `ALLOWED_EMAIL_DOMAIN` | `brightside.example` | Company email domain. Sign-in only accepts emails in this domain that match an active Person; new People must use it. Set to empty to allow any domain. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | (unset) | Enable "Sign in with Google" (OAuth 2.0 / OpenID Connect, `hd` restricted to the company domain). Without them, only the development switcher can sign people in. |
| `APP_URL` | `http://localhost:$PORT` | Public base URL, used for the Google redirect URI (`$APP_URL/auth/google/callback`) and to mark cookies `Secure` on https in production. |
| `APP_TIMEZONE` | `UTC` | Time zone for displaying times and for "today" in date calculations. Stored timestamps are always UTC. |
| `APP_URL` (labels) | (unset) | When set, label QR codes link to `$APP_URL/i/<sku>` and `$APP_URL/l/<code>`. When unset, they use the address the Labels page was opened on, so open it on the address phones will use. |
| `RESEND_API_KEY`, `EMAIL_FROM` | (unset) | Optional email provider (Resend's HTTP API). Without both, every email is written to the outbox with status `logged` and printed to the server log, not sent. |
| `CRON_SECRET` | (unset) | Protects the daily job endpoint `/cron/daily`. Send it as `Authorization: Bearer <secret>` or `X-Cron-Secret: <secret>`. Without it set, the endpoint answers 503. |

## How it is organised

- `src/server.js` starts the HTTP server; `src/app.js` has routing, sessions and page handlers.
- `src/db.js` is the schema (section 5) with append-only triggers on `movement` and `event`, and a trigger that refuses any movement taking a location below zero (R1 safety net).
- `src/domain.js` holds the business rules and is where permissions and R9 (no costs for staff) are enforced; `presentItem()` is the only place item data is shaped for output. `checkLowStock()` is R4.
- `src/purchasing.js` is purchase orders, reorder suggestions (R5), receiving (R6), the purchase order emails and the daily job; `presentPO()` is the only place purchase orders are shaped for output (R9).
- `src/counts.js` is counts (R7) and the count submitted email; `presentCount()` is the only place a count is shaped for output, and it leaves out expected quantities, differences and values for staff (and for everyone while the count is open).
- `src/reports.js` is the reports and the movement CSV export.
- `src/stock.js` is recording stock (Use, Move, Adjust with R1 and R2), the Location page data and the scan lookup.
- `src/outbox.js` writes every email to the `notification` table inside the action's transaction and delivers it after commit (logged when no provider is configured).
- `src/qr.js` is a small built-in QR code encoder (byte mode, SVG output) for labels; `src/public/app.js` is the progressive-enhancement script (quantity stepper, double-tap guard, print button, camera scanning).
- `src/seed.js` is the section 14 seed and the development reset.
- `src/clock.js` is the single "now" with the development clock offset (section 11).
- `src/auth.js` is Google sign-in plus sessions; every sign-in path ends in `completeSignIn()`.
- `src/views.js` and `src/public/app.css` are the screens.

JSON endpoints follow the same rules as the screens: `GET /api/me`, `GET /api/items`,
`GET /api/items/<sku>` (no cost fields for staff), `GET /api/items/<sku>/cost` (403 for staff), and
`POST /api/items/<sku>/use` (`location_id`, `quantity`), `/move` (`from_location_id`,
`to_location_id`, `quantity`) and `/adjust` (`location_id`, signed `quantity`, `reason`; 403 for
staff). They accept JSON or form bodies; a location may be given by id or code. Refusals return
409 with the message, such as `{"error": "Only 0 on hand at Van 2."}`.

## The daily job

Schedule one call a day (the app does not run a timer itself), for example with cron:

```sh
5 6 * * * curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://inventory.example.com/cron/daily
```

GET also works, for schedulers that can only GET (Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`).
The job (1) writes one overdue reminder per purchase order that is sent or partially received and whose
expected date is before today, to the admin who created it, once per order; and (2) puts every failed
email back in the queue and delivers it. It answers with a JSON summary. Running it again the same day
adds nothing. In development, "Run daily job now" in the development bar runs the same job without
the secret; move the clock forward first to make orders overdue.

## Screens added in Phase 4

| Path | Who | What |
|---|---|---|
| `/counts` | everyone | Start a count (location defaults to your default location, or `?location=<code>` from a Location page's "Count this location"), and every count with its status. Admins also see differences and their value. Starting a count where one is open or submitted is refused with a link to it. |
| `/counts/<number>` | everyone | Open: a blind entry table (one number box per item stocked at the location, no expected quantities), Save, Submit count, and "Add an item found here". Submitted, for admins: expected, on hand now, counted, difference and value per line, Recount on every line and Confirm on lines changed during the count, and Approve. Staff only ever see counted quantities. Cancel: admins, or the person who started it while it is open. |
| `/reports` | admins | Stock value by location and by supplier, low stock with on order, usage by item (`?days=30` or `?days=90`), and the export link. |
| `/reports/movements.csv` | admins | Every movement as CSV: date and time (app time zone), SKU, item, location, type, quantity, person, reason, purchase order number, count number. |

JSON: `GET /api/counts`, `GET /api/counts/<number>` (never any expected quantities for staff),
`GET /api/reports` (403 for staff).

How R7 works: when a count starts, each line stores the location's on-hand quantity as `expected`, and the
highest movement rowid is recorded in the `count.started` event. Any later movement of that item at that
location (rowids only grow, because movements are append-only) flags the line "Changed during count". An
admin must recount it (enter a new quantity) or confirm it (keep the counted quantity) after its latest
change before the count can be approved. Approval posts, per line, counted minus the on-hand quantity at
that moment, so the location ends at exactly the counted quantities.

## Screens added in Phase 3

| Path | Who | What |
|---|---|---|
| `/purchase-orders` | everyone | Admins: every order with status, expected date, creator, outstanding units and total (filter by status). Staff: only sent and partially received orders, without totals. |
| `/purchase-orders/new` | admins | A blank draft for a supplier. |
| `/purchase-orders/<number>` | everyone (drafts and cancelled orders: admins) | Lines and receipts. Drafts: edit quantities and unit costs, add and remove lines, notes, Send (expected date defaults to today plus the supplier's lead time), Cancel. Sent or partially received: Receive (everyone; location defaults to the Store room), and for admins Cancel (nothing received yet) or Close short (partly received). Staff never see costs or totals. |
| `/reorder` | admins | Reorder suggestions (R5) grouped by supplier, with a tick box per item, and "Create draft purchase orders" (one draft per supplier). |
| `/cron/daily` | scheduler with `CRON_SECRET` | The daily job (JSON). |

JSON: `GET /api/purchase-orders`, `GET /api/purchase-orders/<number>` (no cost fields for staff),
`POST /api/purchase-orders/<number>/receive` (`location_id`, `lines` as `{ "<line id or SKU>": qty }`),
`GET /api/reorder-suggestions` (403 for staff).

## Screens added in Phase 2

| Path | Who | What |
|---|---|---|
| `/i/<sku>` | everyone | Item page now has Use and Move (and Adjust for admins). Use starts on your default location (or `?location=<code>`), with a quantity stepper. |
| `/l/<code>` | everyone | Location page: every item there with its quantity and a one-tap "Use 1", items with none left, and Use, Move (and Adjust) forms. |
| `/scan` | everyone | Camera scanning where the browser has `BarcodeDetector` (Chrome on Android, for example; needs https). The text box accepts a barcode, SKU, location code or a label URL. |
| `/labels`, `/labels/sheet` | admins | Choose item and location labels and copies; the sheet prints on US Letter 1 × 2⅝ inch labels (30 per sheet). Print at 100% with no margins. |
| `/outbox`, `/outbox/<id>` | admins | Every email written, newest first, with its status (queued, sent, failed, logged) and full text. |
