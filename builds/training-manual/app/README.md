# Training Manual: Phases 1 to 4

Phases 1 to 4 of the Training Manual blueprint (BP-027).

- **Phase 1:** people and roles, settings, the subject editor, assignments by role, person and "everyone" (R1), My training, and the subject reader. Visibility (R7) is enforced on the server.
- **Phase 2:** quizzes with a pass mark (R3) and the progress rules of section 6 (R2); policies with versions, change notes, "requires re-signing" and typed-name signatures (section 7, R4); a personal training history; the assignment and re-signing emails (section 10) written to an outbox, and the Outbox screen.
- **Phase 3:** the daily job (section 10) with due-soon, overdue and verification emails and the Monday digest (R6, R8), behind a `CRON_SECRET`-protected endpoint and a development "Run daily job now" button; "Needs review" for admins on subjects due for verification (R6); and **Team progress** (screen 5) for managers and admins: a people-by-subjects grid, filters for Overdue and Needs signature, and each person's progress and history.
- **Phase 4:** **Search** (screen 3) across the published subjects the person can see, and **Reports** (screen 6, admins): completion by subject and role, the overdue list, the verification due list, and the **CSV export** of training records with filters for subject, role and date range (section 12).

There are no dependencies: it uses Node 22, `node:http`, `node:sqlite` and `node:test`.

## Run

```sh
node server.js                 # http://localhost:3000, database ./data.db
PORT=4000 DB_PATH=/tmp/tm.db node server.js
npm test                       # or: node --test tests/*.test.js
```

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `./data.db` | SQLite file. An empty database is seeded automatically. |
| `UPLOAD_DIR` | `./uploads` | Where uploaded step images are stored |
| `COMPANY_EMAIL_DOMAIN` | `harborcoffee.example` | Only emails at this domain can sign in or be added |
| `APP_URL` | `http://localhost:$PORT` | Base URL used for links inside emails |
| `CRON_SECRET` | (unset) | Secret the daily job endpoint requires. Unset: the endpoint refuses every call (503). |
| `NODE_ENV` | (unset) | `production` hides every development control and the dev sign-in |

## Signing in (development)

Open `/signin`. You can:

- type an email such as `eli@harborcoffee.example`. It must be at the company domain and match an **active** person. Anyone else gets "Ask an admin to add you.", or
- click a person's name ("Sign in as").

Every page also shows a yellow **development bar** with a "Sign in as" dropdown. Seeded people: Ana Ruiz (admin), Ben Ortiz, Cara Lin, Dev Shah, Eli Moss and Fay Kim. Their emails are `firstname@harborcoffee.example`.

## Screens (URLs)

| Screen | URL | Who |
|---|---|---|
| Sign-in | `/signin` | everyone |
| My training (home, screen 1) | `/` | any signed-in person |
| Subject reader (screen 2) | `/subjects/:id`, `?step=N` for step N, `?done=1` for the end page (quiz link; for policies the full text and the signature box) | people allowed by R7 |
| Mark a step read | `POST /subjects/:id/steps/:stepId/read` | people allowed by R7 |
| Quiz | `/subjects/:id/quiz`; submit with `POST /subjects/:id/quiz` (`q_<questionId>=<option index, 0-based>` for every question) | people allowed by R7, published subjects |
| Quiz result | `/subjects/:id/quiz/attempts/:attemptId` | the person who took it; admins and the subject's owner |
| Sign a policy | `POST /subjects/:id/sign` with `typed_name` | people allowed by R7, after reading every step |
| Policy version text | `/subjects/:id/versions/:version` | people allowed by R7, or anyone who has signed the policy (so archived policies stay readable to signers) |
| Signature (with the exact text of the version signed) | `/signatures/:id` | the signer, admins, the policy's owner |
| My history | `/history` (`?type=read`, `quiz` or `signature` to filter) | any signed-in person |
| A person's history | `/history/:personId` (linked from the person's page and from Team progress) | admins, the person's manager, the person themself (others get 404) |
| Subject list (screen 4) | `/editor` | admins (all subjects), subject owners (their own) |
| Subject editor (screen 4) | `/editor/:id` | admins, the subject's owner |
| People & roles (screen 7) | `/admin/people`; one person at `/admin/people/:id` | admins |
| Settings (screen 7) | `/admin/settings` | admins |
| Outbox (screen 7) | `/admin/outbox` (`?to=`, `?kind=assigned|resign|due_soon|overdue|verification|digest`, `?status=queued|sent|failed|logged`) | admins |
| Team progress (screen 5) | `/team`; filters `?status=overdue` and `?status=needs-signature` | admins (every active person), managers (their active direct reports); anyone else 403 |
| A person's progress and history | `/team/:personId` | admins, the person's manager, the person themself; anyone else 403 |
| Search (screen 3) | `/search?q=grinder` (also a search box on My training) | any signed-in person; results only from published subjects they can read (R7) |
| Reports (screen 6) | `/reports` | admins; anyone else 403 |
| CSV export (section 12) | `/reports/export.csv`, filters `?subject=<subject id>`, `?role=<role id>`, `?from=YYYY-MM-DD`, `?to=YYYY-MM-DD`, `?date_field=assigned|due|completed` (default `assigned`), `?include_inactive=1` | admins; anyone else 403 |
| Daily job (section 10) | `POST` or `GET /jobs/daily` with header `X-Cron-Secret: <CRON_SECRET>` (or `Authorization: Bearer <CRON_SECRET>`); returns JSON | the scheduler; no sign-in |
| Development controls | `/dev` (the controls are in the yellow bar on every page) | development only |

Seeded role ids: `r_barista`, `r_shift_lead`, `r_roaster`. Seeded subject ids: `s_espresso` (Espresso basics), `s_opening` (Opening checklist), `s_food` (Food safety policy), `s_cash` (Cash handling policy), `s_roast` (Roasting safety). Seeded person ids: `p_ana`, `p_ben`, `p_cara`, `p_dev`, `p_eli`, `p_fay`.

Editor routes (owner or admin only, refused with 403 otherwise): `POST /editor/:id/versions` publishes the next policy version (`change_note`, `requires_resign=1`); `POST /editor/:id/quiz` sets the pass mark (`pass_mark`, blank for none); `POST /editor/:id/questions` adds a question and `POST /editor/:id/questions/:qid` edits one (`text`, `option_1`…`option_5`, `correct` = 1 to 5); `POST /editor/:id/questions/:qid/delete` deletes one. A draft policy is published as version 1 with `POST /editor/:id/status` `action=publish`.

To give someone a role (for example, Dev becomes a Roaster): go to People & roles, click **Dev Shah**, tick **Roaster** and click **Save**.

## Quizzes (R3)

- The subject editor has a **Quiz** section: add, edit and delete questions (2 to 5 options, one marked correct) and set the pass mark.
- The reader's end page links to the quiz. Score = correct ÷ questions, rounded down; passing means score ≥ pass mark. A quiz with no pass mark is passed by any finished attempt. Every question must be answered.
- Retakes are unlimited; the best score counts and an earlier pass always stands, even after the quiz is edited (each attempt stores its own copy of the questions and answers).
- The quiz form never contains the correct answers. A result page shows the score only, until the person has passed; from then on results show the correct answer to every question.

## Policies, versions and signatures (section 7, R4)

- New subjects can be a **process** or a **policy**. A draft policy is published as **version 1**, which must be signed.
- A policy's steps in the editor are a **working copy**. Learners read (and sign) the text of the current version; the editor shows "changes not published yet" until the owner publishes the next version with a change note and, optionally, **Requires re-signing**.
- **With re-signing:** everyone assigned is emailed "Please read and sign: <policy>, version N". People whose signature counted until then must sign again within `due_days` of publishing (their due date moves to publish date + due_days if that is later) and show **Needs signature** if they had read everything. People who never signed keep their existing due date.
- **Without it (typo fix):** the version number goes up, existing signatures still count, nobody is emailed.
- **Signing:** type your full name; it must match your name in the app, ignoring case and extra spaces. Otherwise: "Type your full name as it appears in the app: Ben Ortiz." You can sign once you have read every step of the current version (and passed its quiz, if it has one). A signature records the version; signatures are append-only.
- The exact text of every published version is stored in the append-only event log (`policy.version_published` events), so a signature always shows the text of the version signed, even after later versions or archiving.
- **Archive:** the policy leaves My training and is no longer assigned; signatures stay in everyone's history and remain viewable.

## Emails and the outbox (section 10)

Phase 2 writes two kinds of email: **assigned** ("New training: Espresso basics (due Oct 26)") when a person is assigned a published subject (by role, by "everyone", directly, as a new person or on gaining a role; people assigned to a draft are emailed when it is first published), and **resign** ("Please read and sign: Cash handling policy, version 3") when a policy version requiring re-signing is published. Inactive people get no email.

Phase 3 adds four kinds, written by the daily job: **due_soon**, **overdue**, **verification** and **digest** (see below).

Every email is written to the `notification` table with status `queued` first (and a `notification.queued` event), then sent. No email provider is configured, so sending sets the status to **logged** (`server.js` also prints one line per logged email). For tests, `createServer({ emailTransport })` accepts an async function `({to, subject, body, kind})`; success sets **sent**, a thrown error sets **failed** with the error. Admins see everything in **Outbox**, newest first. Sending is serialized, so two overlapping flushes never send an email twice.

## The daily job (section 10, R6, R8)

Schedule a call to the endpoint at **08:00 company time** every day, for example with cron on the server:

```sh
0 8 * * *  curl -fsS -X POST -H "X-Cron-Secret: $CRON_SECRET" https://training.example.com/jobs/daily
```

(Set the cron daemon's time zone to the company's, America/New_York in the seed.) In development, the yellow bar's **Run daily job now** button runs the same job without the secret and shows a summary ("Daily job ran for 2026-10-24: 6 emails (2 due soon, 3 overdue, 1 verification).").

Each run uses the app's today (the development clock included) and writes, then sends:

| Email | To | When | Sent once per |
|---|---|---|---|
| "Due in 2 days: Espresso basics" ("Due tomorrow: …", "Due today: …" if the job runs later in the window) | the learner | not completed, and today is on or after `due_on − due_soon_days` and not past `due_on` | person + subject + due date |
| "Overdue: Food safety policy" | the learner | not completed, and today is after `due_on` | person + subject + due date |
| "Time to review: Opening checklist (last verified Apr 10)" | the subject's owner | published, and today is on or after `verified_at + verify_every_days` | the first run on or after the review date, then the first run 7 or more days after the previous one, until verified |
| "Team training: 2 overdue, 1 needs signature" (the digest) | each manager whose direct reports have at least one Overdue item | runs on a Monday; lists the team's Overdue and Needs signature items | manager + Monday |

Only active people on published subjects count; completed training gets no reminders; a deactivated owner gets no verification email. A due date that moves (a policy published with re-signing) can be reminded again. Running the job again the same day adds nothing: each email's key is stored with its `notification.queued` event in the append-only event log, and every run writes a `job.daily_run` event with its counts. The endpoint returns `{"ok":true,"date":"2026-10-15","emails":3,"counts":{"due_soon":0,"overdue":2,"verification":1,"digest":0},"notification_ids":[…]}`; a missing or wrong secret gets 401.

Subjects due for verification show **Needs review** to admins in the subject list and the subject editor until the owner clicks **Mark as verified today**.

## Team progress (screen 5)

`/team` (nav: **Team progress**, shown to admins and to anyone who manages at least one active person). Rows are people (admins: every active person; managers: their active direct reports, not people further down), columns are the published subjects assigned to any of them, and each cell shows the status (section 6), percent read and due date; "—" means not assigned. The filters **Overdue** and **Needs signature** narrow the grid to the people and subjects with a matching cell (other cells in those rows are dimmed) and list the matching items below. Each name opens `/team/:personId`: their current training (status, read, best quiz, signed version, due) and their full history. Direct requests for anyone else's progress are refused on the server.

## Search (screen 3)

`/search?q=…` (nav: **Search**, and a search box at the top of My training). It searches the published subjects the signed-in person can read under R7: admins every published subject; everyone else the subjects assigned to them, those open to everyone, and those they own. Drafts and archived subjects never appear.

- It matches subject titles and each step's title and text, case-insensitively, with the Markdown stripped (so `**18 g**` is found as "18 g"). For a policy, the text searched is the **current published version**, the same text the reader shows; unpublished working-copy edits are not searchable.
- Several words: every word must appear. A step matches when each word is in the step (title or text) or in its subject's title, and at least one is in the step itself, so "espresso tamp" finds step 3 of Espresso basics.
- Results are grouped by subject (subjects whose title matches first, then by the number of matching steps). Each matching step links to `/subjects/:id?step=N` with a short snippet; matches are highlighted.

## Reports (screen 6) and the CSV export (section 12)

`/reports` (nav: **Reports**, admins only; the server refuses everyone else with 403, the export too). All numbers use the section 6 progress engine (R2), the same as My training and Team progress. Current reports cover **active people** and **published subjects** (section 13: deactivated people drop out; archived subjects are no longer assigned).

- **Completion by subject and role:** for each published subject, a row **Everyone assigned** (for example Food safety policy, 3 of 6), then one row per role held by the people assigned (Espresso basics, Barista, 1 of 3), and **No role** for assignees without a role (Ana on the Food safety policy). A person with two roles counts under both. Each row shows completed of total, the percent, the number overdue and, for policies, the number who need to sign.
- **Overdue:** every Overdue person and subject, oldest due date first, with the person's manager, days overdue and percent read.
- **Verification due:** published subjects due for verification (R6, "Needs review"), with owner, last verified date, review due date and period.
- **Export:** a "Download all current records (CSV)" link and a form with the filters.

The CSV (`training-records-YYYY-MM-DD.csv`, UTF-8 with a byte-order mark, CRLF line ends) has **one row per person and assigned subject** and these columns:

| Column | Content |
|---|---|
| Person | Name (" (inactive)" added for deactivated people when included) |
| Role | The person's roles, separated by "; " (empty if none) |
| Subject, Kind | Title; `process` or `policy` |
| Assigned on, Due on | `YYYY-MM-DD` (assigned on is the company-time-zone date of the assignment) |
| Status | Section 6 status; archived subjects get " (archived)" and are never Overdue |
| Steps read | "2 of 6" |
| Best quiz score (%) | Whole number, empty if no attempt or no quiz |
| Signed version, Signed at (UTC) | The person's latest signature on a policy, whether or not it still counts (Ben: version 2, status Needs signature) |
| Completed at (UTC) | When the last requirement was met: the latest of the first read of each required step, the first quiz pass and the first signature that counts; empty if not completed |

Timestamps are ISO 8601 in UTC (`2026-10-09T12:30:00Z`). Filters: **subject**, **role** (people who hold the role), a **date range** (`from`/`to`, inclusive) on the assigned, due or completed date (`date_field`; with `completed`, rows not completed are left out), and **include inactive people and archived subjects** for audits (drafts are never exported). Bad filters get 400. Cells starting with `=`, `+`, `-` or `@` are prefixed with `'` so a spreadsheet won't run them as formulas. Every export writes a `report.exported` event with the filters and the row count.

## Development controls (hidden when `NODE_ENV=production`)

| Control | Where | Endpoint |
|---|---|---|
| Sign in as | dev bar dropdown, or the buttons on `/signin` | `POST /dev/sign-in-as` with `person_id=p_eli` (or `email=...`) |
| Move the clock forward | dev bar: enter a number of days and click "Move forward" | `POST /dev/clock` with `action=forward&days=N` |
| Jump to a date | dev bar: pick a date and click "Jump to date" | `POST /dev/clock` with `action=jump&date=YYYY-MM-DD` |
| Back to real time | dev bar: "Real time" | `POST /dev/clock` with `action=real` |
| Run the daily job now | dev bar: "Run daily job now" | `POST /dev/run-job` (optional `back=/path` to return to) |
| Reset to seed data | dev bar: "Reset to seed data" (asks to confirm) | `POST /dev/reset` |

The bar shows the app's current date (`data-testid="dev-clock-today"`, with a `data-date` attribute) and the offset in days. Reset reloads the seed relative to the real today and sets the clock back to real time.

## Seed dates

The spec's examples assume today is Thursday, Oct 15, 2026. The seed keeps the same distances from the real today:

| Spec date (today = Oct 15) | Seeded as |
|---|---|
| Eli started Monday Oct 12; assigned everything then | today − 3 |
| Eli: Espresso basics and Food safety due Oct 26 | today + 11 |
| Eli: Opening checklist due Oct 19 | today + 4 |
| Food safety assigned to Ana, Ben, Cara, Dev and Fay on Sep 1, due Sep 15 | today − 44, due today − 30 (Overdue for Dev and Ana) |
| Espresso basics assigned to Cara and Dev | today − 7, due today + 7 |
| Cash handling v3 published "yesterday" with requires re-signing; Ben due again within 7 days | today − 1; Ben due today + 6 |
| Opening checklist last verified 188 days ago | today − 188 |
| Roasting safety verified 20 days ago | today − 20 |
| Saturday Oct 24 (Phase 3: Eli's due-soon emails) | today + 9: click "Move forward" with 9 days |
| Monday Oct 19 (Phase 3: the digest) | the first **Monday** on or after today (the digest only goes out on Mondays; today + 4 is a Monday only when today is a Thursday). Any Monday from today to today + 6 gives the same result: Ben gets a digest with Dev's overdue Food safety policy, Ana gets none. |

Moving the clock backwards (Jump to date) works too: the acceptance checks of Phase 3 jump from Oct 24 back to Oct 19. Automated tests pin the real time to Thursday Oct 15, 2026 (`createServer({ baseNow })`), so there the spec's dates are exact.

## Test hooks

Rows and key elements carry `data-testid`, keyed by a slug of the subject title or person name:

- My training: `training-row-espresso-basics` (with `data-status`, `data-percent` and `data-due` as `YYYY-MM-DD`), `status-…`, `progress-…`, `due-…`, `open-row-…`.
- Reader: `reader-title`, `reader-status`, `reader-percent`, `step-counter`, `step-title`, `step-link-N`, `next-step`, `finish`, `prev-step`, `reader-done`, `reader-completed`.
- Reader end page, quiz: `quiz-block`, `quiz-best-score`, `take-quiz`.
- Reader end page, policies: `policy-version` (text "Version 3"), `policy-change-note`, `policy-text` (full text; each step `policy-text-step-N`), `signature-block`, `signature-box` (the form), `signature-input`, `signature-submit`, `signature-status` ("Signed version 3 …"), `view-signature`, `signature-needs-reading`, `signature-needs-quiz`.
- Quiz page: `quiz-title`, `quiz-summary`, `quiz-form`, `quiz-question-N`, `quiz-option-N-M` (radio inputs; N question, M option, both 1-based), `quiz-submit`.
- Quiz result: `quiz-attempt` (with `data-score`, `data-passed`), `quiz-score` ("80%"), `quiz-result` ("Passed" / "Not passed"), `quiz-correct-count` ("4 of 5 correct · pass mark 80%"), `quiz-answers-hidden` (before passing) or `quiz-review` with `quiz-review-N` and `quiz-correct-answer-N` (after passing), `retake-quiz`.
- Signature page: `signature-title`, `signature-person`, `signature-version` ("version 2"), `signature-signed-at`, `signature-typed-name`, `signature-current-version`, `signature-text` (the signed version's text; steps `signature-text-step-N`).
- Version page: `version-title`, `policy-version`, `policy-change-note`, `policy-text`.
- History: rows `history-row` with `data-type` (`read`, `quiz`, `signature`), `data-subject` (subject slug), `data-score` and `data-passed` (quiz rows), `data-version` (signature rows); cell `history-detail` (links to the attempt or signature); `history-filter-all|read|quiz|signature`, `history-empty`, `person-history-link` on an admin's person page.
- Outbox: rows `outbox-row` with `data-id`, `data-kind`, `data-status`; cells `outbox-to`, `outbox-subject`, `outbox-kind`, `outbox-body`, `outbox-status`, `outbox-error`; `outbox-provider`, `outbox-count`, `outbox-empty`, filters `outbox-filter-to|kind|status|submit`; nav link `nav-outbox`.
- Editor: `subject-row-…`, `field-…`, `step-row-N`, `role-checkbox-barista`, `assignee-row-dev-shah`, `publish`, `archive`, `new-subject-kind`.
- Editor, policy versions: `versions-section`, `policy-version`, `policy-unpublished-changes`, `publish-version-form`, `version-change-note`, `field-requires-resign`, `publish-version`, `version-row-N`, `version-link-N`.
- Editor, quiz: `quiz-section`, `field-pass-mark`, `save-pass-mark`, `question-row-N`, `question-text-N`, `question-option-N-M`, `question-correct-N-M`, `save-question-N`, `delete-question-N`, `add-question-form` (fields use `new` for N), `add-question`.
- People: `person-row-dev-shah`, `person-roles-dev-shah`, `person-role-roaster` (checkbox on the edit page), `save-person`, `role-row-barista`.
- Team progress: `team-grid`; rows `team-row-<person>` (`data-person` = id); cells `team-cell-<person>-<subject>` (for example `team-cell-dev-shah-food-safety-policy`) with `data-person`, `data-subject` (ids), `data-status` (`Completed`, `Overdue`, `Needs signature`, `In progress`, `Not started` or `Not assigned`), `data-percent`, `data-due`; column headers `team-col-<subject>`; name links `team-person-link-<person>`; filters `team-filter-all|overdue|needs-signature` (the active one has `class="on"`; labels carry counts, "Overdue (2)"); with a filter, the list `team-items` with rows `team-item` (`data-person`, `data-subject`, `data-status`); `team-empty`, `team-scope`; nav link `nav-team-progress`.
- A person's progress (`/team/:id`): `team-person-title`, rows `person-progress-row-<subject>` (`data-status`, `data-percent`, `data-due`), `person-progress-status-<subject>`, history rows `history-row` as on the history page, `person-full-history`, `back-to-team`.
- Verification (R6): on the subject list `needs-review-<subject>` badges and `data-needs-review="1|0"` on `subject-row-<subject>` (admins); `needs-review` in the editor (admins); `mark-verified`, `verification-info`.
- Search: `search-form`, `search-input`, `search-submit` (also on My training inside `home-search`), `search-hint`, `search-empty`, `search-count` (`data-subjects`, `data-steps`); one card per subject `search-result-<subject>` (`data-subject` = id, `data-title-match` 1/0, `data-steps`), with `search-subject-link-<subject>`; each matching step `search-result-<subject>-step-<N>` (`data-subject` = id, `data-subject-title`, `data-step` = N, `data-step-title`), its link `search-link-<subject>-step-<N>` and `search-snippet`; nav link `nav-search`.
- Reports: completion table `report-completion`; rows `report-row-<subject>-<role>` where role is a role slug (`barista`, `shift-lead`), `all` (everyone assigned) or `no-role`, with `data-subject` (id), `data-role` (role id, `all` or `no-role`), `data-completed` and `data-total`; cells `report-count-<subject>-<role>` ("1 of 3") and `report-overdue-<subject>-<role>`. Overdue list `report-overdue`, rows `overdue-row-<person>-<subject>` (`data-person`, `data-subject`, `data-due`), `report-overdue-count`, `report-overdue-empty`. Verification list `report-verification`, rows `verification-row-<subject>` (`data-subject`, `data-due` = review date), `report-verification-count`, `report-verification-empty`. Export: `csv-export` (the link, `href="/reports/export.csv"`), `csv-export-form`, `export-subject`, `export-role`, `export-from`, `export-to`, `export-date-field`, `export-include-inactive`, `csv-export-submit`; `report-scope`; nav link `nav-reports`.
- Dev bar: `dev-run-job`, `dev-run-job-form`.
- General: `flash`, `flash-error`, `ask-admin`, `error-403`, `error-404`, `dev-bar`, `dev-sign-in-as-select`, `dev-clock-forward`, `dev-reset`.

## Layout

`server.js` is the entry point. `src/db.js` holds the schema (section 5, with append-only triggers), `src/progress.js` the status engine and quiz scoring (section 6), `src/model.js` assignments, R7, policy version texts and data access, `src/quiz.js` quiz attempts (R3), `src/policy.js` versions and signatures (section 7), `src/emails.js` the email texts, `src/outbox.js` the outbox (section 10), `src/job.js` the daily job (R6, R8), `src/seed.js` the seed, and `src/pages/*` the screens. `src/pages/team.js` is Team progress, `src/search.js` and `src/pages/search.js` Search, `src/reports.js` (records, completion, overdue and verification lists, CSV) and `src/pages/reports.js` Reports and the export. Tests are in `tests/` (`npm test`; Phase 2 tests are in `tests/phase2.test.js`, Phase 3 in `tests/phase3.test.js`, Phase 4 in `tests/phase4.test.js`).

The seed also contains the text of earlier policy versions (Food safety v1; Cash handling v1 and v2), each seeded quiz attempt in the same stored form the app writes, and an empty outbox.
