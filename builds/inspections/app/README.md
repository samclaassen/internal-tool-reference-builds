# Inspections — Phases 1 to 4

Blueprint BP-033 (Inspections).

- **Phase 1:** the data model, sign-in, Templates with versions, Sites, People, Settings, the Inspection screen and the Inspection report, plus the development controls.
- **Phase 2:** corrective actions created from failed answers (section 6), the Actions screen with R4 (closing rules, overdue) and R7 (repeat failures), the "action created" and "repeat failure" emails written to the outbox (section 10), and the Outbox screen.
- **Phase 3:** Schedules (section 7) and the hourly job (R5), the Today screen (section 9, screen 1), the "inspection missed", "action due today" and "action overdue" emails (section 10), and the "site closed" edge case (section 13).
- **Phase 4:** the Sites screen (section 9, screen 5) with each site's latest scores, a 6-month score trend, open actions and repeat failures, and the CSV exports of inspections and actions (section 12).

Node 22 with no npm dependencies. It uses `node:http`, `node:sqlite` (one SQLite file) and server-rendered HTML with a little inline JS.

## Run

```bash
node server.js                      # http://localhost:3000, development mode
PORT=4000 DB_PATH=/tmp/insp.db node server.js
NODE_ENV=production node server.js  # hides and disables every /dev control
node --test tests/                  # automated tests (also: npm test)
```

Node prints an `ExperimentalWarning` for `node:sqlite`. You can ignore it.

| Env var | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `./data/app.db` | SQLite database file |
| `PHOTO_DIR` | `<dir of DB_PATH>/photos` | Private photo storage. It is never served statically. |
| `NODE_ENV` | (unset = development) | `production` turns off the dev bar, `/dev/*` routes and the clock offset |
| `COMPANY_EMAIL_DOMAIN` | `northline.example` | The only email domain allowed to sign in |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `BASE_URL` | unset | Turn on Google sign-in. The redirect URI is `BASE_URL/auth/google/callback`. `BASE_URL` also prefixes the links in emails. |
| `HOURLY_JOB` | `on` in production, `off` in development | The in-process timer that runs the hourly job at the top of every hour. In development the clock is moved by hand, so the job is run by hand ("Run hourly job now"). |
| `JOB_TOKEN` | unset | Lets an outside scheduler (cron) call `POST /jobs/hourly` with `Authorization: Bearer <JOB_TOKEN>`. |

**Email.** No email provider is built in. Every email is written to the outbox (the `notification` table) first and then marked **logged**, so nothing is sent. To send for real, pass a provider in code: `createApp({ emailProvider: { name, async send({ to, subject, body, kind }) {} } })`. Each email is then marked **sent**, or **failed** with the error. A failed email never undoes the change that caused it. Emails still `queued` when the app starts are delivered then.

If the database is empty when the app starts, it loads the section 14 seed data. Seed dates are relative to the app clock's "today". To match the spec's worked examples exactly, run `POST /dev/reset` with `at=2026-10-15T10:00`.

## Sign-in

- **Google sign-in** is offered when it is configured. It is limited to the company domain (the `hd` hint plus checks on the `hd`/`email_verified` claims).
- The signed-in email must match an **active** Person. Anyone else gets HTTP 403 and the message "Ask an admin to add you." (`data-testid="signin-error"`).
- **Development only:** the yellow dev bar has a "Sign in as" switcher listing every person. It also has a free-text email box for testing refusals. Both go through the same check as Google sign-in.

## Development controls (only when `NODE_ENV` is not `production`)

The dev bar sits at the top of every page. It holds the "sign in as" switcher, the app time, the **+1 hour / +1 day / +1 week** buttons, a **set clock** field (company time zone), **Real time**, **Run hourly job now**, and **Reset to seed data**. All of these are also HTTP endpoints:

| Method & path | Body (form or JSON) | Effect |
|---|---|---|
| `POST /dev/login` | `email` | Signs in as that person (303 → `/`). 403 with "Ask an admin to add you." if the email isn't an active person on the company domain. |
| `GET /dev/clock` | – | `{now, now_local, time_zone, today, offset_ms}` |
| `POST /dev/clock` | `advance=1h\|30m\|2d\|1w`, or `minutes`/`hours`/`days`, or `set=2026-10-15T21:01` (company time; ISO with `Z` also accepted), or `real=1` | Moves or sets the app clock. All "now" reads go through one function that adds this offset (section 11). |
| `POST /dev/jobs/hourly` | – | Runs the hourly job now, as of the app clock, and shows its result (`data-testid="job-run-result"`). JSON: `{ok, result}`. |
| `POST /dev/reset` | optional `at=2026-10-15T10:00` (America/New_York) | Optionally sets the clock first. Then it wipes all business data and photos and reloads the seed relative to the app's today. Sign-in sessions survive. |

Send `Accept: application/json` to get JSON instead of a redirect, for example:

```bash
curl -c j -b j -X POST -d at=2026-10-15T10:00 -H 'Accept: application/json' localhost:3000/dev/reset
curl -c j -b j -X POST -d email=sam@northline.example localhost:3000/dev/login
```

## Endpoints

All routes except `/login`, `/logout`, `/auth/*`, `/dev/*` and `/healthz` require sign-in. A GET without a session redirects to `/login`; any other request gets 401. Permission refusals return **403** and validation refusals return **400**. In both cases the page shows a visible message (`data-testid="error-message"`). Requests with `Accept: application/json` (or `X-Requested-With: fetch`) get `{ok:false, error}` instead.

| Method & path | Who | What |
|---|---|---|
| `GET /` or `/today` | all | **Today** (section 9, screen 1): due and in-progress inspections at my sites, grouped "Overdue from earlier days", "Due today", "In progress" (started by hand, mine) and "Coming up (next 7 days)"; my open actions; Start inspection. JSON: `{today, now, inspections:[{number, group, template, site, site_id, status, due_at, overdue, missed_at, can_start, can_continue, can_mark_site_closed, …}], actions:[…]}` |
| `GET /inspections` | all | Inspections you can see (R6), filters `?site=&status=` (`due`, `in_progress`, `completed`, `missed`, `site_closed`), Start inspection form |
| `POST /inspections` | runs at site | Start an inspection by hand: `template_id`, `site_id` (optional `from=today` shows refusals on Today) → 303 to `/inspections/I-00xx` |
| `POST /inspections/:number/site-closed` | admin, or the manager of the site | Section 13: a scheduled inspection that is due (or already missed) is marked **site closed**: neither completed nor missed. Optional `from=today` returns to Today. |
| `GET /inspections/:number` | can see | Inspection screen (`?s=<section index>`). A due or missed inspection shows its start page. A completed one redirects to the report. JSON gives the inspection, template version, answers, failed ids and score so far. |
| `POST /inspections/:number/start` | can see + runs at site | Start a scheduled (due) inspection. It pins the currently published template version. |
| `POST /inspections/:number/answer` | the inspector (or admin) | `question_id` plus one of: `choice=yes\|no\|1..5\|na\|clear`; `choice=answer&value=…` (number/text); `op=note&note=…`; `op=photo` + multipart file `photo` (≤10 MB, image); `op=remove_photo&photo_id=…` |
| `POST /inspections/:number/signature` | the inspector (or admin) | `name` (typed) and optional `image` (PNG data URL from the signature pad), or `op=clear` |
| `POST /inspections/:number/complete` | the inspector (or admin) | R2 checks, then R3 scoring. 400 lists each problem. On success, one action is created per failed answer (section 6), repeat failures are flagged (R7), and their emails go to the outbox; then 303 to the report with a notice. JSON adds `actions` and `repeat_failure_question_ids`. |
| `GET /inspections/:number/report` | can see | Printable report: score, failed answers first (high priority first) with photos and their actions, then everything else, then the signature |
| `GET /photos/:number/:photoId` | can see the inspection | The only way to fetch a photo (R6) |
| `GET /actions` | all | Actions screen (section 9, screen 4), with filters `?site=&status=open\|overdue\|done&mine=1`. Order: overdue, then open, then done; within each, by site, then due date. Admins see every action, managers see actions at their sites, and inspectors see the actions assigned to them. JSON gives `{today, actions:[…, overdue, due_today, repeat_failure, previous_inspection]}`. |
| `GET /actions/:number` | can see the action | Action page: the failed answer (if you can see the inspection), the close form, the assign form, and history |
| `POST /actions/:number/close` | admin, or the manager of the action's site | R4. Multipart: `note` (required), `photo` (one or more files, ≤10 MB each, images only; at least one is required for high priority), optional `from=list`. A refusal gives 400 and shows the error on the list (`from=list`) or the action page. Another site's action gives 403. |
| `POST /actions/:number/assign` | admin, or the manager of the action's site | `assignee_id`: an active person who works at the site (the site's manager, an inspector assigned to it, or an admin) |
| `GET /actions/:number/photos/:photoId` | can see the action | Photos of the fix |
| `GET /outbox` | admin | Outbox (section 10), with filters `?kind=action_created\|repeat_failure\|inspection_missed\|action_due_today\|action_overdue&status=queued\|sent\|failed\|logged&to=` |
| `GET /schedules`, `POST /schedules` | admin | Schedules (section 7): list with when, assignee, next due, last created inspection, status and problems; add one. Fields: `template_id` (published), `site_id`, `every=daily\|weekly\|monthly`, `weekday` (1 = Monday … 7 = Sunday, weekly), `day_of_month` (1–31, monthly), `due_time` (HH:MM), `assignee_id` (an active person who can run inspections at the site), `active=1`. JSON gives `schedules` (with `next_due_at`, `next_created_at`, `last_inspection`) and `last_run`. |
| `GET /schedules/:id/edit`, `POST /schedules/:id` | admin | Edit (same fields). Leaving `active` out pauses it. A new assignee also takes over this schedule's due, not-started inspections. |
| `POST /jobs/hourly` | admin, or `Authorization: Bearer $JOB_TOKEN` | R5: run the hourly job now (the "Run job now" button on Schedules). Returns the result page or `{ok, result:{ran_at, today, trigger, created[], missed[], reminders[], skipped[], emails[]}}`. |
| `GET /jobs/hourly` | admin (anyone signed in during development) | The last run's result |
| `GET /templates`, `POST /templates` (`name`) | admin | List templates; create a new template as draft v1 |
| `GET /templates/:id`, `GET /templates/:id/v/:version` | admin | Versions list; read-only view of any version |
| `POST /templates/:id/edit` | admin | Create (or reopen) the draft for the next version |
| `GET/POST /templates/:id/draft` | admin | Editor. POST fields: `name`, `sections_count`, `s{i}_title`, `s{i}_count`, `s{i}_q{j}_{id,text,kind,weight,min,max,photo,high}`, `op=save\|publish\|add_section\|add_question:i\|remove_question:i:j\|remove_section:i`. A JSON body `{name, sections, op}` also works. |
| `POST /templates/:id/publish` · `/discard` · `/archive` · `/restore` | admin | Publish the draft as a new version (the previous one is archived); discard the draft; archive or restore the template |
| `GET /sites` | all (their sites, R6) | **Sites** (section 9, screen 5). A summary table (one row per site: manager, the latest score of each template, open and overdue actions, number of repeat failures), then one card per site with the score trend over the last 6 months (one row per template, one cell per month: average score of the inspections completed that month, how many were completed and how many were missed, and the change between the last two scored months) and the repeat-failure list for those 6 months. Figures only use the inspections and actions the viewer can see. JSON: `{today, months, templates, sites:[{id, name, address, manager_id, open_actions, overdue_actions, latest:{<template_id>:{number, score, completed_at, date}}, trend:{<template_id>:{'2026-10':{score, completed, missed}\|null}}, change, repeat_failures:[{template_id, template, question_id, question, count, occurrences:[{number, date, previous}], last_number, last_date, still_failing, latest_number, open_actions}]}]}` |
| `POST /sites` | admin | Add a site: `name`, `address`, `manager_id` |
| `GET /export` | admin, manager | **Export** (section 12): the form (site, from, to; defaults to this month) with "Download inspections CSV", "Download actions CSV", and the number of matching rows. `?site=&from=&to=` prefill it. JSON: `{filters, inspections, actions}` (counts). |
| `GET /export/inspections.csv` | admin, manager | CSV download (`Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="inspections_<site-or-all-sites>_<from>_to_<to>.csv"`). Filters: `site` (a site you can see; empty = all your sites), `from`, `to` (`YYYY-MM-DD`, company time, both inclusive, either may be empty). Columns: Number, Template, Version, Site, Inspector, Due, Completed, Score %, Failed count, Status. An inspection's date is its completion date, or its due date when not completed (so a missed checklist is dated the day it was due). |
| `GET /export/actions.csv` | admin, manager | Same filters and headers. Columns: Number, Site, Question, Priority, Assignee, Due, Status, Done at, Repeat, Overdue, Inspection. An action's date is the day it was raised (its inspection's completion date). |
| `GET /sites/:id/edit`, `POST /sites/:id`, `POST /sites/:id/remove` | admin | Edit a site. Changing the manager moves open actions to the new one. Removal is refused while open actions exist (R8). |
| `GET /people`, `POST /people`, `GET /people/:id/edit`, `POST /people/:id` | admin | `name`, `email` (company domain, unique), `role`, `site_ids` (repeatable), `active=1`. Deactivating or demoting a site manager is refused until the site has another manager (R8). |
| `GET/POST /settings` | admin | `company_name`, `time_zone`, `action_due_days_high`, `action_due_days_normal` |
| `POST /logout` | – | Sign out |
| `GET /auth/google`, `GET /auth/google/callback` | – | Google sign-in (only when configured) |
| `GET /healthz` | – | `{ok:true}` |

## Seed (section 14)

- **Company and people.** Northline Retail (America/New_York). Dana Ruiz (admin), Luis Ortega (manager, Riverside), Amy Chen (manager, Harbor and Hilltop) and Sam Patel (inspector, Riverside and Harbor), all `firstname@northline.example`.
- **Templates.** "Monthly store audit" is published as **v3**, with v1 and v2 kept as archived history. It has 20 scorable questions plus a Sign-off section with a signature. "Daily opening checklist" is v1.
- **Schedules.** A daily checklist at each store due 09:00 (Sam at Riverside and Harbor, Amy at Hilltop). A monthly audit at each store, assigned to the site manager.
- **History.** The October audits are on today − 9 days: **I-0040** Harbor 95%, **I-0041** Hilltop 100%, **I-0042** Riverside 89%. Daily checklists are completed every day from today − 22, except Harbor yesterday (missed). Today's three checklists are due: **I-0070** Riverside, **I-0071** Harbor, **I-0072** Hilltop. The outbox and the hourly job's history start empty after a reset.
- **Actions.** A-0030 (Harbor, done), **A-0031** Fire exit clear (high, due the next day, done that day) and **A-0032** Stockroom tidy (normal, due +7, open, so overdue on Oct 15). New actions start at **A-0033**. The outbox starts empty, and new emails are numbered **N-0001** onwards.

## The hourly job (R5)

One run, in one database transaction, as of the app clock (section 11):

1. **Creates** each active schedule's next inspection (status `due`, assigned to the schedule's assignee, with the published template version): daily ones at 00:00 that day, weekly and monthly ones at 00:00 three days before the due date. An occurrence is created while it is between its creation time and its missed time, and never twice (the job looks for an inspection of that schedule due on that day).
2. **Marks missed** any scheduled inspection (due or started) not completed by its due time plus 12 hours, and emails the site manager "Missed: Daily opening checklist at Harbor, Oct 14".
3. **Reminds** (R4): on an open action's due date the assignee gets "Due today: …"; once it is past due the site manager gets "Overdue: … (due Oct 13)". Each is sent once per action and due date, recorded as an event.

Running it twice changes nothing the second time and sends no second email. Each run writes a `job.hourly_ran` event and keeps its result for `GET /jobs/hourly`. Emails go to the outbox first and are delivered after the run is saved.

Phase 3 acceptance checks with curl:

```bash
curl -X POST -d at=2026-10-15T10:00 localhost:3000/dev/reset          # seed, Thu Oct 15 10:00
curl -X POST -d set=2026-10-15T21:01 localhost:3000/dev/clock          # Harbor's checklist not done
curl -X POST -H 'Accept: application/json' localhost:3000/dev/jobs/hourly   # missed + emails
curl -X POST -H 'Accept: application/json' localhost:3000/dev/jobs/hourly   # nothing more
curl -X POST -d set=2026-11-03T09:00 localhost:3000/dev/clock
curl -X POST -H 'Accept: application/json' localhost:3000/dev/jobs/hourly   # November audits, due Nov 6
```

## Sites and export (Phase 4)

- **Latest score** is per site and template: the score of the most recently completed inspection of that template at the site. On the seed (Oct 15) the Monthly store audit column shows Riverside 89% (I-0042), Harbor 95% (I-0040) and Hilltop 100% (I-0041).
- **Trend:** the current month and the five before it (company time). A cell is the average score of the inspections completed that month, with how many were completed and how many were missed. Empty months show "—".
- **Repeat failures** use the same R7 rule as the inspection, the action and the actions export: a question that failed in a completed inspection and also in the previous completed inspection from the same template at the same site. The list covers inspections completed in the 6-month window, grouped by question, with how many times it repeated, the last time, whether it is still failing in the latest inspection, and its open actions.
- **Visibility (R6):** admins see every site, managers their sites, inspectors their assigned sites. Figures only use inspections and actions the viewer can see, so an inspector's scores come from their own inspections.
- **Export** is for admins and managers. Managers can only export their sites (`site=` for another site gives 403). Inspectors get 403 on `/export` and both CSV URLs. Each download writes an `export.downloaded` event.

Phase 4 acceptance checks with curl:

```bash
curl -c j -b j -X POST -d at=2026-10-15T10:00 localhost:3000/dev/reset
curl -c j -b j -X POST -d email=dana@northline.example localhost:3000/dev/login
curl -b j -H 'Accept: application/json' localhost:3000/sites                                   # latest audit scores 89/95/100, Riverside open_actions 1
curl -b j -OJ 'localhost:3000/export/actions.csv?from=2026-10-01&to=2026-10-31'                # A-0031 high done, A-0032 normal open
curl -b j -OJ 'localhost:3000/export/inspections.csv?from=2026-10-01&to=2026-10-31'            # I-0068 Harbor 2026-10-14 missed
curl -c j -b j -X POST -d email=sam@northline.example localhost:3000/dev/login
curl -b j -o /dev/null -w '%{http_code}\n' localhost:3000/export/actions.csv                    # 403
```

## Stable test ids (selection)

- **Inspections list:** `inspection-row-I-0042`, `inspection-status-I-0042`, `inspection-score-I-0042`, `start-template`, `start-site`, `start-button`, `start-scheduled-I-0070`.
- **Inspection screen:**
  - Summary: `failed-count`, `answered-count`, `inspection-status`, `save-status` (shown when an answer wasn't saved).
  - Sections: `section-tab-{i}`.
  - Questions: `question-{qid}`, `answer-{qid}-yes|no|na|1..5`, `answer-{qid}-input`, `answer-{qid}-save`, `failed-badge-{qid}`, `question-error-{qid}`.
  - Photos and notes: `photo-input-{qid}`, `photo-upload-{qid}`, `note-{qid}-input`, `note-{qid}-save`.
  - Signature: `signature-name`, `signature-pad`, `signature-submit`.
  - Completion: `complete-button`, `completion-errors`, `error-message`.
- **Report:** `report-score`, `report-version`, `failed-answers`, `report-failed-{qid}`, `other-answers`, `report-answer-{qid}`, `action-A-0031`, `report-signature`, `print-button`.
- **Templates:**
  - List: `template-row-{id}`, `template-version-{id}`, `template-status-{id}`.
  - Template page: `edit-template`, `version-row-{n}`, `version-status-{n}`.
  - Editor: `template-name`, `section-title-{i}`, `question-text-{i}-{j}`, `question-kind-{i}-{j}`, `question-weight-{i}-{j}`, `add-question-{i}`, `save-draft`, `publish-draft`.
- **Report (Phase 2):** `repeat-badge-{qid}`, `report-repeat-count`, `action-link-A-0033`, `action-overdue-A-0032`, `notice`.
- **Inspection screen (Phase 2):** `repeat-badge-{qid}`, `repeat-count`.
- **Actions list** (keyed by action number):
  - Rows and groups: `actions-table`, `actions-group-overdue|open|done`, `action-row-A-0032` (with `data-site`, `data-status`, `data-overdue="1|0"`), `action-link-A-0032`, `action-title-A-0032`, `action-site-A-0032`, `action-assignee-A-0032`, `action-due-A-0032`.
  - Badges: `action-priority-A-0032` (High/Normal), `action-status-A-0032` (Open/Done), `action-overdue-A-0032`, `action-due-today-A-0032`, `action-repeat-A-0032`.
  - Filters: `actions-filter-site`, `actions-filter-status`, `actions-filter-mine`, `actions-filter-button`, and `no-actions` when empty.
- **Close form** (in the list under `close-toggle-A-0032`, and on the action page): `close-form-A-0032`, `close-note-A-0032`, `close-photo-A-0032`, `close-submit-A-0032`, `close-error-A-0032` (list only), plus the page-level `error-message`.
- **Action page:** `action-A-0032`, `action-title`, `action-assignee`, `action-due`, `action-inspection-link`, `action-source`, `action-source-answer`, `action-done`, `action-done-note`, `action-done-photos`, `close-not-allowed`, `assign-select-A-0032`, `assign-submit-A-0032`, `action-history`.
- **Outbox** (keyed by notification id `N-0001`): `outbox-table`, `outbox-provider`, `outbox-row-N-0001` (with `data-kind`, `data-to`, `data-status`), `outbox-kind-N-0001`, `outbox-to-N-0001`, `outbox-subject-N-0001`, `outbox-body-N-0001`, `outbox-status-N-0001`, `outbox-error-N-0001`, `no-outbox`, and the filters `outbox-filter-kind|status|to|button`.
- **Nav:** `nav-today`, `nav-inspections` (now `/inspections`), `nav-actions`, `nav-schedules` (admin), `nav-outbox` (admin).
- **Today** (inspection rows keyed by inspection number, action rows by action number):
  - Page: `today-date`, `today-summary`, `today-inspections`, `today-group-overdue|due_today|in_progress|upcoming`, `no-today-inspections`, `today-actions`, `no-today-actions`, plus the Start inspection form `start-inspection`, `start-template`, `start-site`, `start-button`.
  - Inspection rows: `today-inspection-I-0071` (with `data-site`, `data-status`, `data-group`, `data-overdue="1|0"`), `today-inspection-link-I-0071`, `today-inspection-template-I-0071`, `today-inspection-site-I-0071`, `today-inspection-due-I-0071`, `today-inspection-missed-at-I-0071`, `today-inspection-status-I-0071`, `today-start-I-0071`, `today-continue-I-0071`, `today-site-closed-I-0071`.
  - Action rows: `today-action-A-0032` (with `data-site`, `data-overdue`), `today-action-link-A-0032`, `today-action-due-A-0032`, `today-action-overdue-A-0032`, `today-action-due-today-A-0032`, `today-action-status-A-0032`, `action-priority-A-0032`, `action-repeat-A-0032`.
- **Schedules** (rows keyed by schedule id, for example `sch_daily_harbor`, `sch_audit_riverside`):
  - Table: `schedules-table`, `schedule-row-{id}` (with `data-site`, `data-template`, `data-every`, `data-active="1|0"`), `schedule-template-{id}`, `schedule-site-{id}`, `schedule-every-{id}`, `schedule-assignee-{id}`, `schedule-problem-{id}`, `schedule-next-{id}`, `schedule-last-{id}`, `schedule-last-status-{id}`, `schedule-active-{id}`, `schedule-edit-{id}`, `no-schedules`.
  - Job: `run-job-button`, `schedules-last-run`, `schedules-timer`.
  - Add form: `new-schedule-template|site|assignee|every|weekday|day-of-month|due-time|active|save`. Edit form: `schedule-template|site|assignee|every|weekday|day-of-month|due-time|active|save`.
- **Job-run result:** `job-run-result` (with `data-created`, `data-missed`, `data-reminders`, `data-emails`), `job-summary`, `job-nothing`, `job-created-I-0073`, `job-missed-I-0071`, `job-reminder-overdue-A-0032` / `job-reminder-due_today-A-0033`, `job-email-N-0001`, `job-skipped-{scheduleId}`, `job-back-today`.
- **Scheduled inspection page:** `inspection-status`, `inspection-due`, `inspection-missed-at`, `start-scheduled-button`, `site-closed-button`, `site-closed-note`.
- **Dev bar:** `dev-run-job`.
- **Sites** (Phase 4; keyed by site id, for example `s_riverside`, and template id `t_audit` / `t_daily`):
  - Summary table: `sites-table`, `sites-template-{templateId}` (column headers), `site-row-{siteId}` (with `data-site`, `data-open-actions`, `data-overdue-actions`, `data-repeat-failures`), `site-name-{siteId}`, `site-manager-{siteId}`, `site-latest-{siteId}-{templateId}` (with `data-score`, `data-inspection`; shows "89%"), `site-latest-link-{siteId}-{templateId}`, `site-open-actions-{siteId}` (with `data-count`), `site-overdue-actions-{siteId}` (with `data-count`), `site-repeat-count-{siteId}` (with `data-count`), `edit-site-{siteId}` (admin), `no-sites`.
  - Site cards: `site-card-{siteId}` (with `data-open-actions`, `data-repeat-failures`), `site-actions-link-{siteId}`, `site-export-link-{siteId}` (admins and managers).
  - Trend: `trend-table-{siteId}`, `trend-row-{siteId}-{templateId}`, `trend-latest-{siteId}-{templateId}` (with `data-score`), `trend-{siteId}-{templateId}-{YYYY-MM}` (with `data-score`, `data-completed`, `data-missed`), `trend-change-{siteId}-{templateId}` (with `data-change`), `no-trend-{siteId}`.
  - Repeat failures: `repeat-failures-{siteId}`, `repeat-failure-{siteId}-{templateId}-{questionId}` (with `data-count`, `data-still-failing="1|0"`), `repeat-failure-last-{siteId}-{templateId}-{questionId}`, `repeat-failure-status-{siteId}-{templateId}-{questionId}` ("Still failing" / "Passed in I-00xx"), `repeat-failure-action-A-0033`, `no-repeat-failures-{siteId}`.
  - Add form (admin): `new-site-name`, `new-site-address`, `new-site-manager`, `new-site-button`.
- **Export:** `export-form`, `export-site`, `export-from`, `export-to`, `export-inspections-button`, `export-actions-button`, `export-preview-button`, `export-counts`, `export-count-inspections`, `export-count-actions`, `export-columns-inspections`, `export-columns-actions`, plus `error-message` for refusals (403 for inspectors or another site, 400 for bad dates).
- **Nav:** `nav-sites`, `nav-export` (admins and managers).
- **People and sign-in:** `person-row-{id}`, `signin-error`.
- **Dev bar:** `dev-signin-select`, `dev-signin-button`, `dev-signin-email`, `dev-clock`, `dev-clock-plus-hour|day|week`, `dev-clock-input`, `dev-clock-set`, `dev-clock-real`, `dev-reset-button`.

## Layout

- `server.js`: the entry point.
- `src/app.js`: routes, auth and handlers.
- `src/reports.js`: Phase 4. The Sites report (latest scores, 6-month trend, repeat failures by R7, open actions) and the CSV exports (rows, columns, CSV quoting). Pure.
- `src/schedules.js`: section 7 rules (due dates, creation and missed times, next occurrence, schedule form checks). Pure.
- `src/jobs.js`: the hourly job (R5) and its timer.
- `src/engine.js`: scoring, failures, R2 completion, template validation, and the action rules (actions from failures, repeat failures, overdue, close checks, ordering).
- `src/outbox.js`: email content, queueing and delivery (section 10).
- `src/permissions.js`: R6 and the role rules, including who can export (admins and managers), who can see, close and assign actions, who sees the outbox, who manages schedules and runs the job, and who can mark a site closed.
- `src/db.js`: schema (section 5, plus `session` and `app_meta`). Events are append-only via triggers. The inspection status also allows `site_closed` (section 13); older databases are migrated on start.
- `src/repo.js`: queries.
- `src/seed.js`: the section 14 seed.
- `src/clock.js`: the dev clock and time-zone helpers.
- `src/photos.js`: private storage.
- `src/views.js`: HTML.
- `tests/`: `node:test` suites (engine, schedules, permissions, seed, outbox, reports, HTTP end-to-end including the Phase 1, 2, 3 and 4 acceptance checks). `node --test tests/` runs 101 tests.
