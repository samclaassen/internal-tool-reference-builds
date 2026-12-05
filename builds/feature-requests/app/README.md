# Feature Requests (BP-030), Phases 1 to 4

A public feature request board for "Quill": customers sign in by one-time email link, post ideas (with similar-post suggestions), vote, comment and follow. Team members sign in with a company email and, on the Post page and in Admin, change statuses (emailing every voter and follower), merge duplicates, add votes on a customer's behalf, write internal comments, and (admins) hide posts and comments. Every email is written to the outbox first; admins see it at `/admin/outbox`. Phase 3 adds the accounts import and the revenue behind each idea (team only, sortable in Admin), a public roadmap at `/roadmap`, and a public changelog at `/changelog` with an editor in Admin that emails the voters of linked ideas when an entry is published. Phase 4 adds CSV exports for the team (all ideas from Admin, and one idea's voters from its Post page), enforces the daily posting limit (R5) with a countdown, and limits sign-in links to 5 per email per hour (section 13).

No dependencies: Node 22 (`node:http`, `node:sqlite`, `node:test`).

## Run

```sh
node server.js                      # http://localhost:3000, database ./data.db
PORT=4000 DB_PATH=/tmp/fr.db node server.js
NODE_ENV=production APP_SECRET=... node server.js   # hides all development controls
```

On startup the schema is created if missing, and the seed (section 14) is loaded if the database is empty. Seed dates are relative to today.

Optional environment: `BASE_URL` (used in email links; defaults to the request's host), `APP_SECRET` (signs unsubscribe links).

## Test

```sh
node --test
```

## Development controls (hidden when NODE_ENV=production)

A dark bar at the top of every page has:

- **Sign in as**: Nina Shah (admin), Omar Ali (member), Ana, Ben, Kim, or any email.
- **Clock**: +16 min, +1 h, +1 day or any number of minutes. Every "now" in the app goes through `src/clock.js`.
- **Reset to seed data**: rebuilds the database from the seed, signs everyone out and resets the clock.
- **Outbox**: `/dev/outbox` lists every email (to, subject, status, body). Sign-in links are clickable there.

Scriptable endpoints (form or JSON; send `Accept: application/json` for JSON responses):

| Endpoint | Field |
|---|---|
| `POST /dev/reset` | none |
| `POST /dev/clock` | `minutes` (integer to add), or `reset=1` |
| `POST /dev/login-as` | `email` |
| `GET /dev/outbox` | none |

## Routes

| Route | What |
|---|---|
| `GET /ideas` | Board: `?sort=votes|newest`, `?status=all|under_review|planned|in_progress|shipped|declined`, `?q=search` |
| `GET /ideas/new` | New idea form with live similar-post suggestions (`?title=` prefills it) |
| `POST /ideas` | Create an idea (`title`, `body`) |
| `GET /ideas/similar?q=` | JSON suggestions by title words |
| `GET /ideas/:number` | Post page (merged posts redirect to their final target) |
| `POST /ideas/:number/vote`, `/unvote`, `/follow`, `/unfollow`, `/comments` | Customer actions |
| `GET /api/posts`, `GET /api/posts/:number` | JSON views (filtered by who is signed in) |
| `GET /api/posts/:number/voters`, `/internal-comments` | Team only; 403 for everyone else |
| `GET /signin`, `POST /signin`, `GET /signin/verify?token=`, `POST /signout` | One-time email link sign-in |
| `GET /unsubscribe?email=&sig=` | Unsubscribe link included in every email |
| `GET /admin` | Admin screen (team): posts with votes, `?sort=votes|newest|status|title|last_change`; status, merge and vote-on-behalf forms; merged ideas; hidden items |
| `GET /api/admin/posts` | The same data as JSON (team only) |
| `POST /ideas/:number/status` | Team: `status`, `note` (section 7; declining needs a note) |
| `POST /ideas/:number/merge` | Team: `target` (number, `#` optional); merges this idea into the target (section 6) |
| `POST /ideas/:number/votes-on-behalf` | Team: `email`, `note` (required), `name` (optional) (R7) |
| `POST /ideas/:number/internal-comments` | Team: `body` (R8); `GET` returns them as JSON (team only) |
| `POST /ideas/:number/hide`, `/unhide` | Admins only (R8) |
| `POST /comments/:id/hide`, `/unhide` | Admins only (R8) |
| `POST /admin/status`, `/admin/merge`, `/admin/votes-on-behalf` | The Admin forms: same fields plus `post` (the idea number) |
| `GET /admin/outbox`, `GET /api/admin/outbox` | Outbox screen (admins): `?kind=sign_in|status_changed|merged|comment|changelog`, `?status=queued|sent|failed|logged`; sign-in links are hidden |
| `POST /admin/outbox/:id/retry` | Admins: resend a failed email |
| `GET /roadmap`, `GET /api/roadmap` | Roadmap (everyone): Planned, In progress, Shipped (last 90 days) columns |
| `GET /changelog`, `GET /api/changelog` | Changelog (everyone): published entries, newest first, linking their shipped ideas |
| `GET /admin?sort=revenue` | Admin ideas list sorted by revenue (also the "Most revenue" sort option and the Revenue column header) |
| `GET /admin/accounts`, `GET /api/admin/accounts` | Accounts (team): company, domain, MRR, customers, ideas voted on |
| `POST /admin/accounts/import` | Admins: `csv` (company, domain, mrr in dollars; optional header). `POST /api/admin/accounts/import` also takes a raw `text/csv` body |
| `POST /admin/accounts/:id/mrr` | Admins: `mrr` (dollars, e.g. `500` or `1,250.00`) or `mrr_cents` |
| `GET /admin/changelog`, `GET /api/admin/changelog` | Changelog editor (team): new-entry form, drafts with how many voters publishing would email, published entries |
| `GET /admin/changelog/:id` | Edit a draft |
| `POST /admin/changelog`, `POST /admin/changelog/:id` | Team: create / update a draft: `title`, `body`, `posts` (repeated, or a list like `3, 4`). With `intent=publish` (admins) it is saved and published in one step |
| `POST /admin/changelog/:id/publish` | Admins: publish a draft (R6) |
| `POST /admin/changelog/:id/delete` | Team: delete a draft |
| `GET /admin/export/posts.csv` (also `/api/admin/export/posts.csv`) | Team (admins and members): CSV download of the ideas in the Admin list. `?sort=` takes the Admin sort keys (default `votes`). Button: `data-testid="export-posts-csv"` on Admin |
| `GET /ideas/:number/voters.csv` (also `/api/posts/:number/voters.csv`) | Team: CSV download of one idea's voters. Button: `data-testid="export-voters-csv"` in the Post page's team panel |

All `/api/...` paths of the post actions also work (e.g. `POST /api/posts/3/status`).

Refusals return a non-2xx status: JSON requests get `{"error": "..."}`, form posts get the page with the message in `data-testid="flash"` (forms sent from Admin show the Admin screen). Successful form posts redirect with a confirmation in `data-testid="flash"`.

## Phase 2 rules in short

- **Statuses (section 7).** Team members and admins. Any status to any other (not to the same one). Each change writes a StatusChange row and an event, sets the post's public note (cleared when the change has no note), and emails every voter and follower once: subject `"<Status>: <title>"`, with the note. Declining requires a note: "Declining an idea requires a public note explaining why."
- **Merging (section 6).** Team. The duplicate's votes, comments and follows move to the target (a customer who voted for both counts once); the duplicate keeps its row with `merged_into_id` and its URL redirects to the final target. Its voters get "Your vote moved to <target>". Merging into a merged idea goes to its final target; merging into itself, into a hidden idea, or merging an already-merged idea is refused.
- **Votes on behalf (R7).** Team. Creates the customer if needed (matched to an account by domain), records `added_by_team_id` and the note (`Vote.note`). Refused if the customer already voted: "Kim already voted for this idea." (first name, or the email when no name is known); refused on shipped/declined ideas.
- **Internal comments (R8).** Team only; never shown to customers and never emailed.
- **Hiding (R8).** Admins only. Hidden posts and comments disappear from the board, stay visible (flagged) to the team, and are listed under Admin > Hidden items with Unhide buttons.
- **Emails (section 10).** Sign-in link, status changed, merged, and new comment on a followed post (followers except the commenter; public comments only). Rows are written to the outbox inside the action's transaction and sent after it commits; a failed send marks the row `failed` with the error and never undoes the action. Unsubscribed customers get no notification emails. The changelog email is sent when an entry is published (Phase 3).

## Phase 3 rules in short

- **Revenue (section 6, R4).** Revenue behind an idea = the sum of `mrr_cents` over the distinct accounts with at least one vote on it, using each voter's current account (matched by email domain) and the account's current MRR, so MRR edits show everywhere at once and past emails stay as they were. Shown only to the team: on the Post page (`data-testid="post-revenue"`, with the accounts it comes from), in the Admin list (`admin-post-revenue`, sortable with `sort=revenue`) and in the API. Customers and visitors never receive it. Amounts display as "$3,600 a month".
- **Accounts import.** Admins only (team members can view the accounts list). CSV columns company, domain, mrr (dollars a month; `$`, thousands commas and cents allowed); a header row is optional and may reorder columns or use `mrr_cents` for integer cents. Domains are normalized (`https://www.Acme.example/` becomes `acme.example`). Rows are matched to existing accounts by domain and updated, new domains are added, and accounts missing from the file are kept. If any row is invalid (missing company, bad domain, bad MRR, a domain twice, the team's own domain) nothing is imported and the message lists the line numbers. After an import every customer is re-matched to the account for their email domain. Admins can also change one account's MRR from the Accounts screen.
- **Roadmap (section 7, screen 4).** Planned and In progress columns list current ideas with that status, most votes first; Shipped lists ideas whose latest change to Shipped is within the last 90 days by the app clock, most recent first. Under review, Declined, hidden and merged ideas never appear.
- **Changelog (R6, screen 5).** Team members and admins write drafts; only admins publish. An entry has a title, a body and the shipped ideas it links (the post picker lists shipped, visible ideas; linking anything else is refused, and publishing re-checks it). Publishing sets `published_at`, shows the entry on `/changelog`, and writes one email per voter of the linked ideas ("New in Quill: <title>"), even if they voted for several; unsubscribed customers are skipped. This is separate from the status email sent when an idea was set to Shipped. Published entries can't be edited, deleted or published again.
- **Events (R10).** `accounts_imported`, `account_mrr_changed`, `changelog_draft_created`, `changelog_draft_updated`, `changelog_draft_deleted`, `changelog_published`.

## Phase 4 rules in short

- **CSV exports (section 12).** Team members and admins; customers get 403 and visitors 401 ("Only the team can export ideas." / "Only the team can export voters."), as JSON `{error}` or on a page with the message in `data-testid="flash"`. Responses are `Content-Type: text/csv; charset=utf-8` with `Content-Disposition: attachment; filename="..."`, RFC 4180 quoting and CRLF line endings, a header row and no byte-order mark.
  - **Ideas** (`quill-ideas-YYYY-MM-DD.csv`): `Number, Title, Status, Votes, Revenue (USD a month), Created (UTC), Last status change (UTC)`. The same ideas as the Admin list (merged duplicates left out, hidden ideas included), in the Admin sort order. Status is the label ("Under review"); revenue is a plain decimal in dollars (`3600.00`) computed like the Admin column; dates are ISO 8601 UTC; last status change is blank when the status never changed.
  - **Voters** (`quill-idea-2-export-to-word-voters-YYYY-MM-DD.csv`): `Email, Company, MRR (USD a month), Voted at (UTC), Added by`, one row per voter, oldest vote first. Company and MRR are the voter's current account (blank without one); "Added by" is the team member who voted on their behalf (blank for their own vote). A merged idea's number exports its final target's voters.
  - Text cells that start with `=`, `+`, `-`, `@`, tab or carriage return get a leading apostrophe so spreadsheets don't run customer-written titles as formulas.
  - Each download writes an event (`posts_exported`, `voters_exported`) with who exported and how many rows, as an audit trail for voter emails leaving the app.
- **Posting limit (R5).** At most `Settings.posts_per_day_limit` (5) new ideas per customer in any rolling 24 hours, by the app clock. Every idea the customer created counts, including ones later merged or hidden; votes don't. Team members aren't limited. The refusal (HTTP 429 with a `Retry-After` header) says when a slot frees up: "You've reached the daily limit of 5 new ideas. You can post another in 19 hours." A limit of 0 turns customer posting off (403, "Posting new ideas is turned off right now."). The New idea page shows how many ideas are left (`data-testid="daily-limit-remaining"`) or, at the limit, the same message (`data-testid="daily-limit-reached"`).
- **Sign-in link limit (section 13).** At most 5 links per email (case-insensitive) in any rolling 60 minutes, for customer and team emails alike. Every issued link counts, used or not; refused requests issue nothing, send nothing and don't count. The sixth request gets HTTP 429 with `Retry-After`: "Too many sign-in links for kim@example.com: we send at most 5 an hour. Try again in 35 minutes, or use a link you already have." Links already sent keep working. The development "sign in as" switcher sends no link and is not limited.
- Both limits live in `src/limits.js` (a sliding-window check shared by the two rules) and are checked inside the write transaction.

## Data model additions

Phase 4 adds two indexes (SignInToken by email and time, Post by customer author and time) for the limit checks; no new columns. Two nullable/defaulted columns beyond section 5, added automatically to Phase 1 databases on startup: `Vote.note` (where a vote on behalf came from) and `Comment.hidden` (R8).

## Layout

- `server.js`: entry point.
- `src/db.js`: schema (section 5 tables plus Follow, SignInToken, Session), reset.
- `src/seed.js`: section 14 seed.
- `src/auth.js`: one-time links, sessions, team sign-in, unsubscribe.
- `src/posts.js`: board, post view, voting, posting, follows, comments (with follower emails), privacy.
- `src/team.js`: Phase 2 team actions: statuses, merging, votes on behalf, internal comments, hiding, admin lists.
- `src/accounts.js`: Phase 3 accounts import (CSV parsing, money), MRR edits and revenue behind a post.
- `src/changelog.js`: Phase 3 roadmap and changelog (drafts, publishing, changelog emails).
- `src/exports.js`: Phase 4 CSV exports (ideas, voters) and the CSV writer.
- `src/limits.js`: Phase 4 rolling-window limits: daily posts (R5) and sign-in links (section 13).
- `src/similar.js`: similar-post matching.
- `src/outbox.js`: email outbox (logged when no provider is configured).
- `src/clock.js`: the single "now" with the development offset.
- `src/app.js`, `src/views.js`: HTTP routes and server-rendered HTML.
- `test/`: `node:test` suites: `engine.test.js` and `http.test.js` (Phase 1), `team.test.js` and `team-http.test.js` (Phase 2), `phase3.test.js` and `phase3-http.test.js` (Phase 3), `phase4.test.js` and `phase4-http.test.js` (Phase 4); each phase's HTTP suite includes its section 15 acceptance checks.
