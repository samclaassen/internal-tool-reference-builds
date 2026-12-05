# Capacity Planner: Phases 1 to 4 (foundation; capacity, bookings and the Schedule; projects, budgets and Who has time; notifications and export)

Node 22 built-ins only (no npm dependencies): `node:http`, `node:sqlite` (DatabaseSync), `node:test`.

## Run

```
npm start            # http://localhost:3000 (PORT to change it), development mode
npm test             # node --test, 222 tests
npm run seed         # wipe the database and load the section 14 seed data
NODE_ENV=production npm start   # production: no dev toolbar, /api/dev/* answer 404
```

Environment: `PORT` (default 3000), `NODE_ENV` (`production` turns development features off),
`DATABASE_PATH` (default `data/capacity-planner.db`), `TEAM_TIME_ZONE` (default `America/New_York`),
`COMPANY_EMAIL_DOMAIN` (default `larkspur.example`, used by the production sign-in path).

In development an empty database is seeded on start. Use the toolbar's "Sign in as" to sign in.
Optional browser checks (need `/usr/bin/chromium`): `node scripts/ui-smoke.js http://localhost:3000` (Phase 1, fresh seed)
and `node scripts/ui-smoke-phase2.js http://localhost:3000` (Phase 2; presses Reset to seed data itself)
and `node scripts/ui-smoke-phase3.js http://localhost:3000` (Phase 3 acceptance checks; also presses Reset first)
and `DEVTOOLS_PORT=3297 node scripts/ui-smoke-phase4.js http://localhost:3000` (Phase 4 acceptance checks, CSV downloads and
Retry failed; presses Reset first).

Email: no provider is configured, so every notification is marked `logged` and written to the server log
(`[email logged] to … · kind · subject`). The sender is pluggable: `createApp({ emailProvider: { send(message) } })`
where `send` may return a promise; a throw or rejection marks the notification `failed` with the error.
`message` is `{notification_id, to, to_name, kind, subject, body}`. In development the toolbar's Email switch
(`POST /api/dev/email`) swaps in a sender that always fails or one that succeeds (`sent`), for trying Retry failed.

## Layout

- `src/db.js`: schema (section 5 tables plus `app_setting` for the clock and `session` for sign-in)
- `src/context.js`: `ctx.now()`, the one clock read; `today()`, `currentWeek()`; dev clock set/advance
- `src/dates.js`: strict dates, calendar-day stepping, R13 formats, hours parsing, time-zone conversion
- `src/auth.js`: sessions, dev sign-in as, production sign-in stub, `Admins only.` / `Planners only.` guards
- `src/admin.js`: Admin → People, Skills, Holidays actions (R2 for holiday dates, R3, R8, R9)
- `src/calc.js`: section 6 as pure functions (day capacity and label, week capacity, a booking's minutes in a week,
  week totals and status, utilization) plus the section 7 budget arithmetic. No database, no clock.
- `src/planner.js`: reads rows and computes the Schedule, the week detail and phase totals with `calc.js` (R11)
- `src/bookings.js`: booking checks (R2 to R5), live preview, add / change (R12 updated_at) / delete
- `src/timeoff.js`: Time off list, add and remove (R7)
- `src/projects.js`: Projects list, project page, create / edit, Confirm / Mark lost / Close, phases (R5, R10, R12);
  budget numbers from `planner.phaseTotals` and `calc.projectBudget`
- `src/whohastime.js`: Who has time input checks (R2, at most 26 weeks); the search itself is `planner.whoHasTime`
  using `calc.availability`, `calc.freeLabel` and `calc.sortByFree`
- `src/views-projects.js`: HTML for Projects, the project page and Who has time
- `src/notify.js`: section 11. `change(ctx, fn)` runs a change and writes its notifications (`queued`) in one
  transaction, then sends them after the commit (`logged` with no provider, `sent`, or `failed` + error, attempts + 1;
  a failure never throws back into the change). The "becomes Over" comparison is the pure `newlyOver(before, after,
  currentWeek)`; `snapshot` / `compareOver` take before/after week totals with the Schedule's functions. Message
  builders, the outbox list and `retryFailed` (failed with fewer than 5 attempts)
- `src/export.js`: screen 8, the two CSV files (R2, at most 52 weeks); `src/views-ops.js`: HTML for Outbox and Export
- `src/seed.js`: section 14 seed data; `src/views.js` (layout, admin pages) and `src/views-planning.js`
  (Schedule, week detail, booking form, Time off): HTML; `src/server.js`: routes

## JSON API

All errors are `{ "error": "<message>" }` with a 4xx status. Requests need the `cp_session` cookie
(401 `Sign in first.`; 403 `Ask an admin to add you.` once the person is inactive or unknown).
Admin endpoints answer 403 `Admins only.` to anyone else.

| Method | Path | Body / notes |
|---|---|---|
| GET | `/api/me` | signed-in person, `today`, `current_week` |
| POST | `/api/sign-out` | |
| POST | `/auth/google` | production sign-in stub: always 501 `Google sign-in isn't set up yet.` |
| GET | `/api/admin/people` | everyone, active and inactive, sorted by name |
| POST | `/api/admin/people` | `{name, email, title?, role?, on_schedule?, hours?: {mon..sun}, skill_ids?: []}` (hours per day, steps of 0.25) |
| GET | `/api/admin/people/:id` | |
| PATCH (or PUT) | `/api/admin/people/:id` | same fields, all optional: missing fields keep their values. E.g. `{"hours": {"fri": 4}}` |
| POST | `/api/admin/people/:id/deactivate` | |
| POST | `/api/admin/people/:id/reactivate` | |
| GET | `/api/admin/skills` | `[{id, name, active_people, all_people}]` |
| POST | `/api/admin/skills` | `{name}` |
| PATCH (or PUT) | `/api/admin/skills/:id` | `{name}` (rename) |
| GET | `/api/admin/skills/:id/delete-question` | `{question: "Remove Illustration from 1 person?"}` |
| DELETE | `/api/admin/skills/:id` | removes it from everyone |
| GET | `/api/admin/holidays?year=2026` | year optional |
| POST | `/api/admin/holidays` | `{date: "YYYY-MM-DD", name}` |
| DELETE | `/api/admin/holidays/:id` | |

Phase 2 (every signed-in person may read; every booking change is planners and admins only, else 403 `Planners only.`):

| Method | Path | Body / notes |
|---|---|---|
| GET | `/api/schedule?start=YYYY-MM-DD&skill=<id or name>` | 8 weeks from `start` (a Monday; default the current week): `weeks`, `rows[].cells[]` (`text` "40/36", `status` `over`/`tentative_over`/`off`/null, `status_label`), `rows[].eight_weeks` (`text` "52%", `tentative_text` "74% with tentative"), `team` |
| GET | `/api/week-detail?person_id=<id>&week=YYYY-MM-DD` | heading, `days[].text` ("Fri 20 Nov: 4 h (time off 4 h)"), `capacity_text`, `bookings[].text`, `booked_text`, `status_text` |
| GET | `/api/booking-options` | planners: people (active, on the schedule) and tentative/confirmed projects with phases |
| POST | `/api/bookings/preview` | planners: same body as a save (plus `booking_id` when editing); writes nothing. Returns `weeks[].text` ("Week of 7 Dec: 36 h of 16 h · Over by 20 h") and `phase.text` ("Orchard app redesign (Design): 164 h of 160 h · Over by 4 h") |
| POST | `/api/bookings` | planners: `{person_id, phase_id, first_week, last_week, unit: "per_day"/"per_week", hours, tentative?, note?}` (`last_week` empty = `first_week`; `tentative` left out = ticked on a tentative project). 201 `{booking, after}` (after = the preview of the saved state) |
| GET | `/api/bookings/:id` | the booking with `updated_at` |
| PATCH (or PUT) | `/api/bookings/:id` | planners: same fields, all optional (missing keep their values), **`updated_at` required** (R12: missing or different → 409 `Someone else changed this booking. Reload to see the latest.`) |
| DELETE | `/api/bookings/:id` | planners; gone → 404 `This was already deleted.` |
| GET | `/api/time-off` | `{upcoming, past}`; each row has `id`, `text` ("Maya Chen · Mon 23 – Wed 25 Nov · full days"), `can_remove` |
| POST | `/api/time-off` | `{person_id?, start_date, end_date?, kind: "full"/"part", part_day_hours?}` (person defaults to you; members only themselves) |
| DELETE | `/api/time-off/:id` | R7 for members; gone → 404 `This was already deleted.` |

Phase 3 (every signed-in person may read; every change is planners and admins only, else 403 `Planners only.`).
Status changes and phase deletes re-read the project inside the same transaction as the change (R12):

| Method | Path | Body / notes |
|---|---|---|
| GET | `/api/projects` | `{active: [...], closed_and_lost: [...]}` sorted by name; each `{id, name, client, status, status_text, budget, booked, flag, budget_text ("530 h"/"No budget"), booked_text ("564 h"), flag_text ("Over budget"/"Tentative over budget"/"")}` (minutes in the number fields; lost projects have no flag) |
| POST | `/api/projects` | `{name, client?, status: "tentative"/"confirmed", phase_name, phase_budget?}` (budget in whole hours, empty = no budget). 201 with the project page data |
| GET | `/api/projects/:id` | the project page: the fields above plus `phases[]` (`budget_text`, `confirmed_text`, `tentative_text`, `left_text` ("16 h left"/"Over by 24 h"/"–"), `used_text` ("90%"/"–"), `flag_text`), `bookings[]` (`person_name`, `phase_name`, `weeks_text` ("weeks of 16 Nov to 14 Dec"), `amount_text` ("8 h a day"), `status_text`, `total_text` ("184 h")), `actions {confirm, mark_lost, close}`, `editable`, `lost_note` |
| PATCH (or PUT) | `/api/projects/:id` | `{name?, client?}` (fields left out keep their values) |
| POST | `/api/projects/:id/confirm` | tentative → confirmed; every booking on it becomes confirmed in the same transaction |
| POST | `/api/projects/:id/mark-lost` | tentative → lost |
| POST | `/api/projects/:id/close` | confirmed → closed; refused while any booking runs after the current week |
| POST | `/api/projects/:id/phases` | `{name, budget?}` (201) |
| PATCH (or PUT) | `/api/phases/:id` | `{name?, budget?}` (`budget: ""` removes the budget) |
| DELETE | `/api/phases/:id` | R10; gone → 404 `This was already deleted.` |
| GET | `/api/who-has-time?skill=<id or name>&first_week=YYYY-MM-DD&last_week=YYYY-MM-DD&count_tentative=1` | all optional: any skill, the current week to 3 weeks later, `count_tentative` 1 (0/false unticks). Returns `weeks[]`, `rows[]` (`name`, `title`, `skills_text`, `capacity_text`, `confirmed_text`, `tentative_text`, `free_text` ("24 h free"/"Over by 12 h"), `weeks[].text` ("-4")), `empty_text` ("Nobody on the schedule has this skill." when there are no rows). Writes nothing |

Phase 4. Notifications are written by the change endpoints above (bookings add/change/delete, time off add/remove,
holidays add, people edit when working hours change, project confirm); their responses are unchanged.

| Method | Path | Body / notes |
|---|---|---|
| GET | `/api/admin/outbox` | admins: `{notifications: [...], total, failed, retryable}`, newest first. Each `{id, created_at, time_text ("Wed 18 Nov 09:00", team time zone), recipient_id, recipient_name, recipient_email, kind, subject, body, status ("queued"/"sent"/"logged"/"failed"), attempts, error, sent_at}` |
| GET | `/api/admin/outbox/:id` | admins: one notification (same fields) |
| POST | `/api/admin/outbox/retry-failed` | admins: sends again every failed notification with fewer than 5 attempts. `{retried, sent, logged, failed, notifications}` |
| GET | `/api/export/check?first_week=YYYY-MM-DD&last_week=YYYY-MM-DD` | planners: checks the range (R2, "Pick up to 52 weeks."; empty `last_week` = `first_week`) and returns `{first_week, last_week, filenames: {weekly_load, bookings}, weekly_load_url, bookings_url, weekly_load_rows, bookings_rows}` |
| GET | `/api/export/weekly-load.csv?first_week=…&last_week=…` | planners: `text/csv`, `Content-Disposition: attachment; filename="weekly-load-2026-11-16-to-2026-11-23.csv"` |
| GET | `/api/export/bookings.csv?first_week=…&last_week=…` | planners: `text/csv`, `attachment; filename="bookings-2026-11-16-to-2026-11-23.csv"` |

CSV format: header row always present, rows separated by LF with no line break after the last row, UTF-8 without BOM,
fields with commas, quotes or line breaks quoted (`"` doubled). Errors from the CSV endpoints are JSON `{error}` with 4xx.

Development only (404 in production, like any unknown route):

| Method | Path | Body |
|---|---|---|
| GET | `/api/dev/people` | everyone, for the switcher |
| POST | `/api/dev/sign-in-as` | `{person_id}` or `{email}`; inactive/unknown: 403 `Ask an admin to add you.` (and signs out) |
| GET | `/api/dev/clock` | `{now, today, time, current_week, label: "Today: Wed 18 Nov 2026"}` |
| POST | `/api/dev/clock` | `{local: "2026-11-18T09:00"}` or `{date, time}` in the team time zone |
| POST | `/api/dev/clock/advance` | `{days: 1}` (+1 day) or `{days: 7}` (+1 week) |
| POST | `/api/dev/reset` | reload seed data (empties the outbox), clock to Wed 18 Nov 2026 09:00, email back to `log` |
| GET | `/api/dev/email` | `{mode}`: `log` (no provider: notifications are `logged`), `fail` (every send fails: "Simulated send failure."), `send` (a test sender that succeeds: `sent`) |
| POST | `/api/dev/email` | `{mode: "log" / "fail" / "send"}` |

## Pages

- `/sign-in`
- `/` Schedule (home). Query: `start=YYYY-MM-DD` (first week shown; any date is moved to its Monday),
  `skill=<skill id or name>`, and `person=<person id>&week=YYYY-MM-DD` to open the week detail panel
  (e.g. `/?person=<Priya's id>&week=2026-11-23`). Clicking a cell opens the same URL.
- `/bookings/new` booking form, add. Prefill with `person=<id>`, `week=YYYY-MM-DD` (first and last week),
  or `first_week=`/`last_week=`, `project=<id>`, `phase=<id>`, `unit=per_week`, and `back=<path>` (where to go after saving;
  default `/`). E.g. `/bookings/new?person=<Sam's id>&week=2026-12-07`.
- `/bookings/<booking id>/edit` booking form, edit (with Delete). Optional `back=<path>`.
  Members get HTTP 403 and "Planners only." on both. Bookings on closed or lost projects show
  "Pinecrest campaign is lost, so it can't change." and no form.
- `/time-off`
- `/projects` Projects (screen 4); `/projects/<project id>` the project page (screen 5). Rows link to their page
  (`project-link-<slug>`); ids are also in `GET /api/projects` and `data-project-id`.
- `/who-has-time` (screen 6). Query: `skill=<id or name>`, `first_week`, `last_week`, `count_tentative=1|0`.
  The form submits with `searched=1`, so an unticked box (no `count_tentative`) means "not busy". No query: the defaults.
  Book links go to `/bookings/new?person=<id>&first_week=…&last_week=…&back=<this search>`.
- `/admin/people`, `/admin/skills`, `/admin/holidays?year=YYYY`, `/admin/outbox` (screen 12; `?retried=N` shows the
  Retry failed result). Non-admins get HTTP 403 and "Admins only." on admin pages.
- `/export` (screen 8, planners and admins; members get HTTP 403 and "Planners only."). Query: `first_week`, `last_week`
  (default: the current week and the 7 after it).

Ids: `GET /api/dev/people` lists every person's id; `GET /api/schedule` gives row person ids; booking ids are on
week-detail lines (`data-booking-id`) and in `GET /api/week-detail`.

## data-testid reference

Slugs are the lower-cased name with non-alphanumerics replaced by `-` (`Lee Park` → `lee-park`).

Everywhere
- `dev-toolbar` (development only), `dev-sign-in-as` (select), `dev-sign-in-button`,
  `dev-clock` (text "Today: Wed 18 Nov 2026"), `dev-clock-input` (datetime-local), `dev-clock-set`,
  `dev-clock-plus-day`, `dev-clock-plus-week`, `dev-reset`, `dev-email-mode` (select: `log` "none configured (logged)",
  `fail` "every send fails", `send` "test sender (sent)"), `dev-toolbar-error`
- `nav-schedule`, `nav-projects`, `nav-who-has-time`, `nav-time-off`, `nav-export` (planners and admins), `nav-admin` (admins only),
  `signed-in-as`, `sign-out`
- `page-error`: page-level message ("Admins only.", "Planners only.", "Ask an admin to add you.", read-only booking)
- `signin-error` on `/sign-in` ("Ask an admin to add you." after a refused sign-in), `google-sign-in` (production)
- `admin-tab-people`, `admin-tab-skills`, `admin-tab-holidays`, `admin-tab-outbox`

Admin → People
- `people-table`; rows `person-row-<slug>` (attribute `data-person-id` holds the id); cells
  `person-name`, `person-email`, `person-title`, `person-role`, `person-on-schedule` (Yes/No),
  `person-weekly-hours` ("40 h a week"), `person-skills` ("Illustration, UI design"), `person-active` (Active/Inactive)
- buttons `person-add`, `person-edit-<slug>`, `person-deactivate-<slug>`, `person-reactivate-<slug>`
- `people-error`: errors from deactivate/reactivate
- form `person-form`, `person-form-heading`, `person-form-name`, `person-form-email`, `person-form-title`,
  `person-form-role`, `person-form-on-schedule`, `person-form-mon` … `person-form-sun` (hours),
  `person-form-skill-<skill-slug>` (checkboxes), `person-form-save`, `person-form-cancel`, `person-form-error`

Admin → Skills
- `skills-table`; rows `skill-row-<slug>` (attribute `data-skill-id`); cells `skill-name`, `skill-count` (active people)
- `skill-rename-<slug>`, `skill-rename-panel`, `skill-rename-input`, `skill-rename-save`, `skill-rename-cancel`
- `skill-delete-<slug>`, `skill-delete-panel`, `skill-delete-question` ("Remove Illustration from 1 person?"),
  `skill-delete-confirm`, `skill-delete-cancel`
- `skill-name-input`, `skill-add`, `skills-error`

Admin → Holidays
- `holiday-year` (select), `holidays-table`; rows `holiday-row-<YYYY-MM-DD>` (attribute `data-holiday-id`);
  cells `holiday-date` ("Fri 25 Dec", "Fri 1 Jan 2027"), `holiday-name`; `holiday-delete-<YYYY-MM-DD>`; `holidays-empty`
- `holiday-date-input`, `holiday-name-input`, `holiday-add`, `holidays-error`

Schedule (`/`) — `<slug>` is the person slug (`lee-park`), `<week>` the Monday `YYYY-MM-DD`
- controls: `schedule-prev` (Previous 4 weeks), `schedule-this-week`, `schedule-next` (Next 4 weeks),
  `schedule-skill-filter` (select; option text "Any skill" or the skill name), `schedule-add-booking` (planners and admins only)
- `schedule-table`; headers `schedule-week-<week>` ("16 Nov", "4 Jan 2027"; attribute `data-current="true"` on the current week),
  `schedule-8w-header`
- rows `schedule-row-<slug>` (attributes `data-person-id`, `data-me="true"` on the signed-in person's row, class `me`);
  `schedule-person-name-<slug>`, `schedule-person-sub-<slug>` ("Designer · 24 h a week")
- cells `cell-<slug>-<week>` (attribute `data-status`), link `cell-link-<slug>-<week>` (opens the week detail),
  `cell-hours-<slug>-<week>` ("40/36"), `cell-status-<slug>-<week>` ("Over", "Tentative over", "Off" or empty)
- 8 weeks: `cell-8w-<slug>`, `cell-8w-util-<slug>` ("52%"), `cell-8w-tentative-<slug>` ("74% with tentative"; only present
  when the person has tentative hours in the 8 weeks)
- Team row: `team-row`, `team-cell-<week>`, `team-hours-<week>` ("138/282"), `team-util-<week>` ("49%"),
  `team-8w`, `team-8w-util` ("31%"), `team-8w-tentative` ("36% with tentative")
- `schedule-empty` ("Nobody on the schedule has this skill.")

Week detail panel (on `/` with `person` and `week`)
- `week-detail` (attributes `data-person-id`, `data-week`), `week-detail-heading` ("Priya Nair, week of 23 Nov")
- `week-detail-days`; day lines `week-detail-day-<YYYY-MM-DD>` ("Mon 23 Nov: 6 h")
- `week-detail-capacity` ("Capacity: 12 h")
- `week-detail-bookings`; per booking, keyed `<project-slug>-<phase-slug>` (a repeat gets `-2`, `-3`):
  line `week-detail-booking-row-<key>` (attribute `data-booking-id`), text `week-detail-booking-<key>`
  ("Studio website (Refresh): 4 h · 2 h a day · Confirmed"), `week-detail-edit-<key>` (planners/admins, not on closed projects);
  `week-detail-no-bookings`
- `week-detail-booked` ("Booked: 4 h of 12 h"), `week-detail-status` ("Over by 4 h", "Tentative over by 4 h", "Off" or empty)
- `week-detail-add-booking` (planners/admins; prefilled with the person and week), `week-detail-close`

Booking form (`/bookings/new`, `/bookings/<id>/edit`)
- `booking-form-heading` ("Add booking" / "Edit booking"), `booking-form`, `booking-form-error`
- fields: `booking-person` (select), `booking-project` (select; tentative projects read "Name (tentative)"),
  `booking-phase` (select), `booking-first-week`, `booking-last-week` (date inputs, YYYY-MM-DD),
  `booking-hours` (text), `booking-unit` (select: `per_day` "a day" / `per_week` "a week"),
  `booking-tentative` (checkbox; ticked and disabled on a tentative project), `booking-tentative-note`, `booking-note`,
  hidden `booking-id`, `booking-updated-at`
- preview: `booking-preview`, `booking-preview-hint`, `booking-preview-error`, `booking-preview-weeks`,
  week lines `booking-preview-week-<week>` ("Week of 7 Dec: 36 h of 16 h · Over by 20 h"; attribute `data-status`),
  `booking-preview-phase` ("Orchard app redesign (Design): 164 h of 160 h · Over by 4 h")
- `booking-save`, `booking-cancel`; edit only: `booking-delete`, `booking-delete-panel`, `booking-delete-question`,
  `booking-delete-confirm`, `booking-delete-cancel`; read-only bookings: `booking-summary`
- Fields fire the preview on `input`/`change` events (debounced 200 ms) when person, phase, first week and hours are filled.

Time off (`/time-off`) — `<key>` is `<person-slug>-<first day>` (`lee-park-2026-11-20`; a repeat gets `-2`)
- lists `time-off-upcoming`, `time-off-past`; rows `time-off-row-<key>` (attribute `data-time-off-id`),
  text `time-off-text-<key>` ("Lee Park · Fri 20 Nov · 4 h"), `time-off-delete-<key>` (only where R7 allows);
  `time-off-upcoming-empty`, `time-off-past-empty`
- `time-off-error` (remove errors), `time-off-delete-panel`, `time-off-delete-question` ("Remove Lee Park's time off, Fri 20 Nov?"),
  `time-off-delete-confirm`, `time-off-delete-cancel`
- form `time-off-form`: `time-off-person` (select; disabled for members, who can only pick themselves), `time-off-start`,
  `time-off-end`, `time-off-kind-full` / `time-off-kind-part` (radios), `time-off-hours` (enabled for a part day),
  `time-off-save`, `time-off-form-error`

Projects (`/projects`) — `<slug>` is the project slug (`brightline-website`; a repeat gets `-2`)
- tables `projects-table` (tentative and confirmed; `projects-empty` when none) and, inside the section
  `projects-closed-lost` (heading "Closed and lost"), `projects-closed-lost-table` (`projects-closed-lost-empty` when none)
- rows `project-row-<slug>` (attributes `data-project-id`, `data-status`); cells `project-name-<slug>` (holds the link
  `project-link-<slug>`), `project-client-<slug>`, `project-status-<slug>` ("Confirmed"), `project-budget-<slug>` ("530 h" / "No budget"),
  `project-booked-<slug>` ("564 h"), `project-flag-<slug>` ("Over budget", "Tentative over budget" or empty)
- planners and admins: `project-new` (button), form `project-form`: `project-form-name`, `project-form-client`,
  `project-form-status` (select: `tentative` "Tentative" / `confirmed` "Confirmed"), `project-form-phase-name`,
  `project-form-phase-budget`, `project-form-save`, `project-form-cancel`, `project-form-error`. After a save the list reloads.

Project page (`/projects/<id>`) — phase `<k>` is the phase slug (`design`); booking `<k>` is `<person-slug>-<phase-slug>`
(`tom-bennett-build`; a repeat gets `-2`)
- `project-back`, `project-heading` (name), `project-client`, `project-status` ("Tentative", "Confirmed", "Closed", "Lost"),
  `project-total-budget`, `project-total-booked`, `project-flag`
- actions (planners and admins, only those the status allows): `project-confirm`, `project-mark-lost`, `project-close`,
  `project-edit`; each status action opens the inline panel `project-action-panel` with `project-action-question`,
  `project-action-confirm` ("Yes"), `project-action-cancel`; refusals show in `project-action-error`
- edit form `project-edit-form`: `project-edit-name`, `project-edit-client`, `project-edit-save`, `project-edit-cancel`, `project-edit-error`
- `project-lost-notice` ("Lost: these hours don't count on the schedule.", lost projects only)
- `phases-table`; rows `phase-row-<k>` (attribute `data-phase-id`); cells `phase-name-<k>`, `phase-budget-<k>` ("100 h" / "No budget"),
  `phase-confirmed-<k>`, `phase-tentative-<k>`, `phase-left-<k>` ("16 h left", "0 h left", "Over by 24 h", "–"),
  `phase-used-<k>` ("124%", "–"), `phase-flag-<k>` ("Over budget", "Tentative over budget" or empty)
- phase controls (planners and admins, tentative and confirmed projects only): `phase-add`, `phase-edit-<k>`, `phase-delete-<k>`;
  `phase-error` (delete refusals); delete panel `phase-delete-panel`, `phase-delete-question` ("Delete the Discovery phase?"),
  `phase-delete-confirm`, `phase-delete-cancel`; form `phase-form` (add and edit): `phase-form-heading` ("Add phase"/"Edit phase"),
  `phase-form-name`, `phase-form-budget`, `phase-form-save`, `phase-form-cancel`, `phase-form-error`
- bookings: `project-bookings-table` (or `project-bookings-empty`); rows `project-booking-row-<k>` (attribute `data-booking-id`);
  cells `project-booking-person-<k>`, `project-booking-phase-<k>`, `project-booking-weeks-<k>` ("weeks of 26 Oct to 9 Nov" / "week of 7 Dec"),
  `project-booking-amount-<k>` ("20 h a week"), `project-booking-status-<k>` ("Confirmed"/"Tentative"), `project-booking-total-<k>` ("60 h");
  `project-booking-edit-<k>` and `project-add-booking` (planners and admins, tentative and confirmed projects only)

Who has time (`/who-has-time`) — `<slug>` is the person slug, `<week>` the Monday `YYYY-MM-DD`
- form `wht-form`: `wht-skill` (select; "Any skill" or a skill name), `wht-first-week`, `wht-last-week` (date inputs),
  `wht-count-tentative` (checkbox, ticked by default), `wht-search`, `wht-error` (R2 / "Pick up to 26 weeks." messages; the form keeps what was typed)
- `wht-summary` ("UI design · weeks of 30 Nov to 14 Dec"), `wht-table`, week headers `wht-week-header-<week>`, `wht-empty`
  ("Nobody on the schedule has this skill.")
- rows `wht-row-<slug>` (attribute `data-person-id`) in result order; cells `wht-name-<slug>`, `wht-title-<slug>`, `wht-skills-<slug>`,
  `wht-capacity-<slug>` ("72 h"), `wht-confirmed-<slug>`, `wht-tentative-<slug>`, `wht-free-<slug>` ("24 h free" / "Over by 12 h"),
  per-week cells `wht-week-<slug>-<week>` ("-4"; attribute `data-negative="true"` and red when negative)
- `wht-book-<slug>` (planners and admins): opens the booking form with that person and the searched weeks

Admin → Outbox (`/admin/outbox`)
- `outbox-summary` ("3 notifications, newest first · 0 failed (…)"), `outbox-retryable-count` (failed with fewer than 5 attempts)
- `outbox-retry-failed` (button "Retry failed"; reloads the page), `outbox-retry-result` ("Retried 2 notifications." /
  "Retried 1 notification." / "No failed notifications to retry."), `outbox-page-error`
- `outbox-table`; every row is `outbox-row` (newest first; attributes `data-notification-id`, `data-status`, `data-kind`),
  with cells `outbox-time` ("Wed 18 Nov 09:00"), `outbox-recipient` ("Sam Okafor"; email in `title`), `outbox-kind`
  (`over_capacity`, `booking_added`, …), `outbox-subject`, `outbox-status` (`queued`/`sent`/`logged`/`failed`), `outbox-attempts`
  ("1"), `outbox-error` (empty unless failed); `outbox-empty` ("No notifications yet.")
- clicking a row (or Enter on it) opens the row `outbox-body-row` right under it, with `outbox-body-to` ("To Sam Okafor
  <sam@larkspur.example>"), `outbox-body-subject`, `outbox-body` (the plain-text body, line breaks kept) and `outbox-body-close`;
  clicking the same row again closes it. Only one body is open at a time.

Export (`/export`)
- form `export-form`: `export-first-week`, `export-last-week` (date inputs, YYYY-MM-DD; changing either re-checks the range),
  `export-error` (R2 / "Pick up to 52 weeks." messages)
- `export-weekly-load` ("Weekly load CSV") and `export-bookings` ("Bookings CSV"): links whose `href` is the GET CSV endpoint for
  the range; clicking checks the range first (errors show in `export-error`), then downloads the attachment
- `export-weekly-load-filename` / `export-bookings-filename` ("weekly-load-2026-11-16-to-2026-11-23.csv"),
  `export-weekly-load-rows` / `export-bookings-rows` ("16 rows")
