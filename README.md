# Internal tool reference builds

This repository holds the code that AI builders produced from the build-tested blueprints on [Personal Software Factory](https://personalsoftwarefactory.com), one folder per blueprint, kept as it was when it passed the blueprint's browser acceptance checks. Each build was written by an AI builder following the blueprint's phase prompts, then checked against the blueprint's acceptance list in Chromium; nobody has reviewed it line by line, hardened it or run it in production. Treat each one as a working starting point that shows what the blueprint produces, not as software to deploy as is.

The specs themselves are in [samclaassen/internal-tool-blueprints](https://github.com/samclaassen/internal-tool-blueprints). How the build test works: https://personalsoftwarefactory.com/how-we-test

## The builds

"Build test" is the result recorded on the blueprint's page when the build was tested. The last two columns are checks run again from the cleaned copy in this repository, on Node.js 22.23.4: the build's own automated tests (on the date shown), and on 2026-12-05 the browser acceptance scripts in its `checks/` folder, in one run on a fresh database with headless Chromium 156, the same way the build test's final run worked. Each build's README has the exact commands.

| Build | Blueprint | Team | Stack | Build test | Own tests re-run | Acceptance re-run 2026-12-05 |
|---|---|---|---|---|---|---|
| [Approval Workflow](builds/approval-workflow) | [blueprint](https://personalsoftwarefactory.com/blueprints/approval-workflow) | Ops | Next.js, React, TypeScript, SQLite | 20/20 (tested 2026-10-12) | 38/38 passed (2026-12-04) | 34/34 scripted checks (see its README) |
| [Async Standups](builds/async-standups) | [blueprint](https://personalsoftwarefactory.com/blueprints/async-standups) | Ops | Node.js 22, SQLite, no dependencies | 32/32 (tested 2026-11-11) | 167/167 passed (2026-12-04) | 32/32 passed |
| [Capacity Planner](builds/capacity-planner) | [blueprint](https://personalsoftwarefactory.com/blueprints/capacity-planner) | Ops | Node.js 22, SQLite, no dependencies | 33/33 (tested 2026-11-12) | 222/222 passed (2026-12-04) | 33/33 passed |
| [Client Onboarding Tracker](builds/client-onboarding-tracker) | [blueprint](https://personalsoftwarefactory.com/blueprints/client-onboarding-tracker) | Ops | Node.js 22, SQLite, no dependencies | 28/28 (tested 2026-10-29) | 119/119 passed (2026-12-04) | 28/28 passed |
| [Contract Tracker](builds/contract-tracker) | [blueprint](https://personalsoftwarefactory.com/blueprints/contract-tracker) | Finance | Node.js 22, SQLite, no dependencies | 15/15 (tested 2026-12-04) | 94/94 passed (2026-12-05) | 15/15 passed |
| [Customer Feedback Inbox](builds/feedback-inbox) | [blueprint](https://personalsoftwarefactory.com/blueprints/feedback-inbox) | Support | Node.js 22, SQLite, no dependencies | 25/25 (tested 2026-10-28) | 157/157 passed (2026-12-04) | 25/25 passed |
| [Document Requests](builds/document-requests) | [blueprint](https://personalsoftwarefactory.com/blueprints/document-requests) | Finance | Node.js 22, SQLite, no dependencies | 14/14 (tested 2026-12-04) | 23/23 passed (2026-12-05) | 14/14 passed |
| [Employee Onboarding](builds/employee-onboarding) | [blueprint](https://personalsoftwarefactory.com/blueprints/employee-onboarding) | People | Node.js 22, SQLite, no dependencies | 20/20 (tested 2026-11-02) | 109/109 passed (2026-12-04) | 20/20 passed |
| [Equipment Tracker](builds/equipment-tracker) | [blueprint](https://personalsoftwarefactory.com/blueprints/equipment-tracker) | Ops | Node.js 22, SQLite, no dependencies | 21/21 (tested 2026-11-10) | 116/116 passed (2026-12-04) | 21/21 passed |
| [Feature Requests](builds/feature-requests) | [blueprint](https://personalsoftwarefactory.com/blueprints/feature-requests) | Support | Node.js 22, SQLite, no dependencies | 17/17 (tested 2026-12-02) | 129/129 passed (2026-12-04) | 17/17 passed |
| [Inspections](builds/inspections) | [blueprint](https://personalsoftwarefactory.com/blueprints/inspections) | Ops | Node.js 22, SQLite, no dependencies | 14/14 (tested 2026-12-03) | 101/101 passed (2026-12-04) | 14/14 passed |
| [Internal Knowledge Base](builds/knowledge-base) | [blueprint](https://personalsoftwarefactory.com/blueprints/knowledge-base) | Ops | Node.js 22, SQLite, no dependencies | 31/31 (tested 2026-11-01) | 155/155 passed (2026-12-04) | 31/31 passed |
| [Inventory Tracker](builds/inventory-tracker) | [blueprint](https://personalsoftwarefactory.com/blueprints/inventory-tracker) | Ops | Node.js 22, SQLite, no dependencies | 21/21 (tested 2026-11-05) | 137/137 passed (2026-12-04) | 21/21 passed |
| [Invoice Reminders](builds/invoice-reminders) | [blueprint](https://personalsoftwarefactory.com/blueprints/invoice-reminders) | Finance | Node.js 22, SQLite, no dependencies | 18/18 (tested 2026-11-06) | 113/113 passed (2026-12-04) | 18/18 passed |
| [Link Shortener](builds/link-shortener) | [blueprint](https://personalsoftwarefactory.com/blueprints/link-shortener) | Marketing | Node.js 22, SQLite, no dependencies | 19/19 (tested 2026-11-04) | 151/151 passed (2026-12-04) | 19/19 passed |
| [Maintenance Requests](builds/maintenance-requests) | [blueprint](https://personalsoftwarefactory.com/blueprints/maintenance-requests) | Ops | Node.js 22, SQLite, one dependency (qrcode) | 17/17 (tested 2026-12-04) | 16/16 passed (2026-12-05) | 17/17 passed |
| [NPS Surveys](builds/nps-surveys) | [blueprint](https://personalsoftwarefactory.com/blueprints/nps-surveys) | Support | Node.js 22, SQLite, no dependencies | 17/17 (tested 2026-12-04) | 91/91 passed (2026-12-05) | 17/17 passed |
| [OKR Tracker](builds/okr-tracker) | [blueprint](https://personalsoftwarefactory.com/blueprints/okr-tracker) | People | Node.js 22, SQLite, no dependencies | 19/19 (tested 2026-11-08) | 136/136 passed (2026-12-04) | 19/19 passed |
| [Performance Reviews](builds/performance-reviews) | [blueprint](https://personalsoftwarefactory.com/blueprints/performance-reviews) | People | Node.js 22, SQLite, no dependencies | 17/17 (tested 2026-11-09) | 122/122 passed (2026-12-04) | 17/17 passed |
| [Room Booking](builds/room-booking) | [blueprint](https://personalsoftwarefactory.com/blueprints/room-booking) | Ops | Node.js 22, SQLite, no dependencies | 17/17 (tested 2026-12-04) | 17/17 passed (2026-12-05) | 17/17 passed |
| [Shift Scheduling](builds/shift-scheduling) | [blueprint](https://personalsoftwarefactory.com/blueprints/shift-scheduling) | People | Node.js 22, SQLite, no dependencies | 20/20 (tested 2026-11-07) | 66/66 passed (2026-12-04) | 20/20 passed |
| [Status Page](builds/status-page) | [blueprint](https://personalsoftwarefactory.com/blueprints/status-page) | Support | Node.js 22, SQLite, no dependencies | 18/18 (tested 2026-11-03) | 114/114 passed (2026-12-04) | 18/18 passed |
| [Timesheets](builds/timesheets) | [blueprint](https://personalsoftwarefactory.com/blueprints/timesheets) | Finance | Node.js 22, SQLite, no dependencies | 21/21 (tested 2026-10-30) | 123/123 passed (2026-12-04) | 21/21 passed |
| [Training Manual](builds/training-manual) | [blueprint](https://personalsoftwarefactory.com/blueprints/training-manual) | Ops | Node.js 22, SQLite, no dependencies | 15/15 (tested 2026-12-04) | 75/75 passed (2026-12-04) | 15/15 passed |
| [Visitor Sign-In](builds/visitor-sign-in) | [blueprint](https://personalsoftwarefactory.com/blueprints/visitor-sign-in) | Ops | Node.js 22, SQLite, one dependency (qrcode) | 17/17 (tested 2026-12-04) | 16/16 passed (2026-12-05) | 17/17 passed |

Approval Workflow is the oldest build. Its script in `checks/` has 34 checks that cover 19 of the blueprint's 20 acceptance checks (12 fully, 7 in part) and none for the Slack message check; the 20/20 on its blueprint page comes from a separate re-check on 2026-10-15 whose script was not kept. Its README maps each acceptance check to the scripted checks.

## How to pick one

1. Start from the problem: open the blueprint page for the tool you want and read its spec, its build notes and what was not tested.
2. If the build fits, open its folder and follow its README: install, run the tests, start it and sign in as one of the seed people with the development switcher.
3. Change it from there, or give the blueprint to your own AI builder and use this build as a reference for what a passing build looks like. Every build except Approval Workflow is plain Node.js 22; Approval Workflow is a Next.js app, and Maintenance Requests and Visitor Sign-In use one npm package (qrcode) for their QR codes.

## What these are not

- **Not signed in for real.** Each app is used through a development "sign in as" switcher. Real sign-in for your company is not set up or tested.
- **Not sending email.** Where an app sends email, it writes the message to an outbox and logs it instead.
- **Not scheduled.** Timed work (reminders, digests, escalations) runs from a "run job now" control or a protected endpoint; no scheduler is set up.
- **Not hosted.** SQLite in one file on one machine. None of the builds has been deployed or tested on a public address.
- **Not reviewed for security.** See [SECURITY.md](SECURITY.md).
- **Not products.** They are starting points. Each build's README lists what it does not cover.

## License

MIT, the same license as the blueprints. See [LICENSE](LICENSE).
