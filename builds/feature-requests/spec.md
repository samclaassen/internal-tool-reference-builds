# Feature Requests

Blueprint BP-030 · Department: Support · Replaces: Canny, the feature request spreadsheet, "+1" emails
For teams of 2 to 50 people building a product for customers.

> How to use this file: paste this whole document into your AI builder (Claude, ChatGPT, Cursor, Lovable, Replit, Type) as context. Then send the build prompts in section 15 one at a time. Do not move to the next phase until the acceptance checks for the current phase pass.

---

## 1. The problem

"Feature requests arrive in emails, calls and chats, and we can't say what customers want most."

A small software company hears requests everywhere: support tickets, sales calls, a channel full of "+1"s. Someone keeps a spreadsheet for a while. Duplicates pile up, nobody knows whether the loud request comes from one big customer or twenty small ones, and customers never hear back when the thing they asked for ships.

This blueprint is a public feature request board: customers post ideas and vote, the team merges duplicates, sets statuses, sees the revenue behind each request, and every voter is told when their idea is planned, shipped or declined. A changelog and a roadmap close the loop.

## 2. What the real product does

Research basis: Canny's pricing page (canny.io/pricing), October 2026.

What we verified:

1. **Plans.** Free: $0, with 25 tracked users and 5 managers, unlimited feedback and boards, and automatic feedback capture. Pro: from $79 a month billed yearly, with 100 or more tracked users, 10 managers, project management integrations and advanced privacy; the price rises with the number of tracked users. Business: custom pricing, with 5,000 or more tracked users, SSO and CRM integrations. Paying yearly saves up to 20%.
2. **Tracked users.** A tracked user is anyone who has given feedback: created a post, voted or commented, themselves or through an admin or Canny's AI. Going over the limit upgrades the account automatically unless a spend limit is set.
3. **Features listed** include AI capture of feedback from support and sales conversations (Autopilot), deduplication, a feedback portal with boards, status updates, vote-on-behalf, a changelog, private boards, custom domains and statuses, and integrations with Intercom, Zendesk, Slack, Jira, Linear, HubSpot and Salesforce.

### What this blueprint keeps

A public board where customers post ideas, vote and comment; sign-in by email link; similar-post suggestions before posting; merging duplicates without double-counting votes; statuses with an email to every voter; votes added on a customer's behalf; the revenue behind each request from your own account list; internal notes; a public roadmap and changelog; and exports.

### What this blueprint deliberately leaves out

AI capture from support and sales conversations, AI deduplication and summaries, integrations with project management tools and CRMs, private boards, custom domains per board, translations, SSO, and a widget inside your product.

## 3. Scope of v1

- One company, one public board at /ideas, plus the admin area.
- Customers sign in with a one-time email link; no passwords. The team signs in with your company accounts.
- Revenue comes from an account list you import (company, email domain, monthly revenue in integer cents).
- Email through an outbox. If no email provider is configured, emails are logged, not sent.

## 4. Roles

| Role | Who | Can do |
|---|---|---|
| Admin | Product lead | Everything: settings, statuses, merging, accounts import, team, hiding posts, the changelog. |
| Team member | Product, support, sales | Change statuses, merge, add votes on a customer's behalf, write internal notes, draft changelog entries, see revenue. |
| Customer | Anyone who signs in by email | Post ideas, vote, comment, follow posts, see the roadmap and changelog. |
| Visitor | Not signed in | Read the board, roadmap and changelog. |

Customers never see revenue, internal notes or who voted (only vote counts). The server enforces this.

Within the team, only admins hide and unhide items (R8), import accounts and change an account's MRR, publish changelog entries and open the Outbox. Members can see accounts and revenue, draft changelog entries and export. Team members don't vote as themselves: they add votes on a customer's behalf (R7), and an idea a team member posts starts with no votes.

## 5. Data model

All IDs are strings. Timestamps in UTC.

**Settings** (one row): company_name, board_title, from_email, company_domain (team emails), posts_per_day_limit (5).

**TeamMember**: id, name, email, role: admin | member, active.

**Customer**: id, email (unique, lowercase), name, account_id (matched by email domain), created_at, unsubscribed_at.

**Account**: id, company, domain (unique), mrr_cents.

**Post**: id, number, title (8 to 120 characters), body, author_customer_id or author_team_id, status: under_review | planned | in_progress | shipped | declined, status_note, merged_into_id, hidden, created_at.

**Vote**: post_id, customer_id, created_at, added_by_team_id (when voted on a customer's behalf), note (where a vote on a customer's behalf came from), unique on post and customer.

**Follow**: post_id, customer_id, created_at, unique on post and customer.

**Comment**: id, post_id, author, body, internal (team only), hidden, created_at.

**StatusChange** (append-only): post_id, from, to, note, by, at.

**ChangelogEntry**: id, title, body, published_at (empty while the entry is a draft), post_ids (a list of post ids).

**Event** (append-only) and **Notification** (outbox): id, at, actor, type, data; and id, kind, to_email, subject, body, status: queued | sent | failed | logged, error, created_at. The outbox lists newest first.

**SignInLink**: id, email, token_hash (never the link itself), created_at, expires_at, used_at. **Session**: id, customer_id or team_member_id, created_at, expires_at.

Comment.author, StatusChange.by and Event.actor each name either a customer or a team member: store the kind and the id.

## 6. Votes, merging and revenue

- A customer votes at most once per post and can remove their vote. Shipped and declined posts take no new votes.
- Posting a new idea votes for it automatically.
- **Merging** a duplicate into a target moves its votes and comments to the target, counting each customer once, marks the duplicate merged (it redirects to the target), and emails the duplicate's voters that their vote moved.
- **Revenue behind a post** = the sum of mrr_cents over distinct accounts with at least one vote on it. Customers without an account add nothing. It is always worked out from current data and shown as "$3,600 a month", with cents only when they are not zero.
- Signed-out visitors who press Vote see "Sign in to vote." The closed-idea refusal comes before every other check. A voter can still remove their vote from a shipped or declined idea.
- Merging also moves the duplicate's followers to the target. Every voter of the duplicate gets the "Your vote moved" email, including one who had already voted for the target (their vote still counts once).
- Merging an idea into itself, merging an idea that is already merged, and merging into a hidden idea are refused. Merging into a shipped or declined idea is allowed, because it is a team action, not a new vote. If the target was itself merged, the votes go to its final target.

### Worked examples (seed data in section 14)

| Situation | Result |
|---|---|
| Merging "Dark theme please" (3 votes) into "Dark mode" (48 votes), with one customer who voted for both | "Dark mode" has 50 votes; the duplicate redirects to it |
| "Export to Word" has votes from people at Acme Books ($2,400 a month), Bluebird ($900) and Pine Labs ($300), two of them from Acme | Revenue behind it: $3,600 a month |
| Moving "Offline editing" from Planned to In progress with a note | Its 22 voters each get one email with the note |
| Voting on "Native Linux app" (declined) | Refused: "This idea is closed to new votes." |
| A customer types "export word" in the new idea title | "Export to Word" is suggested before they post |

## 7. Statuses

| Status | Meaning | Shown on the roadmap |
|---|---|---|
| Under review | New, not yet decided | No |
| Planned | We intend to build it | Planned column |
| In progress | Being built | In progress column |
| Shipped | Released; usually linked from a changelog entry | Shipped column (last 90 days) |
| Declined | Not planned; a public reason is required | No |

Any status can move to any other. Every change writes a StatusChange and emails every voter and follower once, with the note if there is one. Declining requires a note.

Choosing the status an idea already has is refused ("This idea is already Planned.") and sends nothing. The idea's status note always holds the latest change's note, so a change without a note clears it. A customer who both voted and follows gets one email; customers who unsubscribed get none.

The roadmap's Shipped column counts 90 days from the idea's latest change to Shipped. Planned and In progress are sorted by votes, Shipped by most recently shipped. Roadmap cards link to the idea, where people vote.

## 8. Business rules

- **R1. Sign-in.** Customers sign in with a one-time link valid for 15 minutes and used once. Team emails on company_domain sign in to the admin area, not the board account. Opening the link signs the person in at once, with no confirm step, and a session lasts 30 days. A used link shows "This sign-in link has already been used. Request a new one." and an expired one "This sign-in link has expired. Request a new one." A Customer record is created the first time a new email signs in, and its account is matched by email domain at every sign-in. If the build has no platform sign-in or Google sign-in, team members use the same one-time link (same subject), accepted only for active team members on company_domain, and land in the admin area.
- **R2. Votes and merging** follow section 6.
- **R3. Statuses** follow section 7.
- **R4. Revenue** follows section 6 and is visible only to the team.
- **R5. Posting.** Titles of 8 to 120 characters; at most posts_per_day_limit new posts per customer per day; similar posts are suggested by matching title words before posting. Suggestions ignore common words (a, the, to, add, please, support), match whole words and word starts ("expo" finds "Export"), and show up to 5 posts ranked by shared words, then votes, including shipped and declined posts with their status but never merged or hidden ones. The daily limit counts every idea the customer created in the last 24 hours on the app clock, including ones later merged or hidden; team members have no limit, and a limit of 0 turns customer posting off. The sixth idea is refused (HTTP 429) with "You've reached the daily limit of 5 new ideas." followed by when another is allowed ("You can post another in 19 hours.").
- **R6. Changelog.** Publishing an entry shows it on the changelog page and emails the voters of its linked posts once, even if they voted for several of them ("New in Quill: Mentions in comments"). This is separate from the status email each post sent when it was set to Shipped. Only shipped ideas that are not merged or hidden can be linked; an entry with no linked ideas is allowed and emails no one. Publishing is immediate, and a published entry can't be edited, deleted or published again. The changelog email goes to the voters of the linked ideas only, not followers; customers who unsubscribed are skipped, and a linked idea that was later merged passes its link to its final target.
- **R7. Votes on behalf.** A team member can add a vote for a customer (by email, creating the customer if needed) with a note about where the request came from; it counts like any vote and records who added it. The note is required. Team emails on company_domain are refused, and so are shipped and declined ideas, as for any new vote. The refusal names the customer by first name, or by email when no name is known ("Kim already voted for this idea.").
- **R8. Hiding.** Admins can hide spam or abusive posts and comments; hidden items disappear from the board and stay in the admin area. Every team member sees hidden items, marked Hidden. Merged ideas also leave the board, and their links redirect.
- **R9. Privacy.** The board shows vote counts but never voter names or emails; internal comments and revenue are team-only; every email has an unsubscribe link. Public comments show the commenter's first name (or "Customer"), never an email, and the board never says who posted or voted for an idea. Unsubscribing stops status, merge, changelog and comment emails; sign-in links are still sent because the person asked for one. Unsubscribe links are signed, so nobody can unsubscribe someone else. The development "sign in as" switcher is not part of the board: it lists customers by name only, and these privacy rules apply to the page without it.
- **R10. Events.** Every change writes an event; events and status changes are never edited or deleted. Exports are recorded too: each download writes an event with who exported what and how many rows.

## 9. Screens

1. **Board** (/ideas): posts sorted by votes (or newest), filter by status, search; each with title, status, vote count and a vote button.
2. **Post page**: description, status with its latest note, vote and follow buttons, public comments; for the team, internal comments, revenue, voters list and actions.
3. **New idea**: title with similar-post suggestions, description.
4. **Roadmap** (/roadmap): Planned, In progress and Shipped columns.
5. **Changelog** (/changelog): published entries, newest first, linking the shipped posts.
6. **Admin**: posts with votes and revenue, sortable; merge; status changes; votes on behalf; accounts import (CSV: company, domain, mrr); team; settings; changelog editor; hidden items; outbox.

The import's mrr column is dollars a month ("2400" or "2,400.00"), stored as cents. Importing updates accounts whose domain already exists, adds new ones and keeps accounts missing from the file. If any row is bad (no company, a bad domain or MRR, a domain twice, or the team's own domain), nothing is imported and the message lists the line numbers. Admins can also change one account's MRR on the Accounts screen. The Outbox is for admins: it shows sign-in links blanked out, so nobody on the team can sign in as a customer, and failed emails have Retry.

## 10. Notifications

| Trigger | Recipient | Subject |
|---|---|---|
| Sign-in requested | Customer | "Your sign-in link for Quill ideas" |
| Status changed | Voters and followers | "Planned: Dark mode" (with the note) |
| Merged | Voters of the duplicate | "Your vote moved to Dark mode" |
| Changelog published | Voters of linked posts, once each | "New in Quill: Mentions in comments" |
| New comment on a followed post | Followers, except the commenter | "New comment on Export to Word" |

Write every email to the outbox first, then send it. A failed email never blocks the action that caused it. Only public comments send "New comment on ...", whether a customer or the team wrote them; internal comments never send email.

## 11. Time

All "now" reads go through one function that adds the development clock offset, so sign-in link expiry, the daily post limit and the roadmap's 90-day window can be tested.

## 12. Export

Team members can export posts as CSV (number, title, status, votes, revenue, created, last status change) and a post's voters as CSV (email, company, MRR, voted at, added by).

Team members means admins and members; anyone else gets "Only the team can export ideas." The posts export has the ideas in the Admin list, in its current sort: merged duplicates are left out and hidden ideas are in. Status is written as its label, revenue and MRR as plain dollar amounts (3600.00), dates as ISO 8601 UTC; last status change is blank if the status never changed, added by is the team member's name or blank, and company and MRR are the voter's current account or blank. Files have a header row, RFC 4180 quoting, CRLF line endings and no byte-order mark, and a text cell that starts with =, +, -, @ or a tab gets a leading apostrophe. The voter export of a merged idea gives its final target's voters.

## 13. Edge cases

- A customer changes their email domain: their votes stay; revenue follows their current account.
- An account's MRR changes: revenue behind every post updates; past status emails don't.
- A merged post is merged again: votes follow to the final target; links redirect to it.
- A team member votes on behalf of a customer who already voted: refused, "Ana already voted for this idea."
- Someone requests sign-in links repeatedly: at most 5 per email per hour, meaning a rolling 60 minutes, ignoring case and counting every link sent, used or not. The sixth is refused (HTTP 429) with "Too many sign-in links for kim@example.com: we send at most 5 an hour." and when to try again, and creates no link; links already sent keep working. The development switcher is not limited.
- An accounts import adds an account for customers who already exist: after every import each customer is matched again by email domain, so the new account picks up its voters at once.

## 14. Seed data

Company "Quill", a writing app for teams; board "Quill ideas"; team domain quill.example. Dates are relative to today; the examples assume today is Thursday, October 15, 2026.

Team (emails firstname@quill.example): Nina Shah (admin, product lead), Omar Ali (member, support).

Accounts: Acme Books (acmebooks.example, $2,400 a month), Bluebird (bluebird.example, $900), Pine Labs (pinelabs.example, $300), Harbor Studio (harborstudio.example, $1,500).

Posts:

| # | Title | Status | Votes | Notes |
|---|---|---|---|---|
| 1 | Dark mode | Planned | 48 | |
| 2 | Export to Word | Under review | 31 | 4 of the voters are at known accounts: 2 Acme Books, 1 Bluebird, 1 Pine Labs |
| 3 | Offline editing | Planned | 22 | |
| 4 | Comment mentions | Shipped (Oct 1) | 15 | Linked from the changelog entry "Mentions in comments" |
| 5 | Native Linux app | Declined | 6 | Note: "We're focusing on the web app for now." |
| 6 | Dark theme please | Under review | 3 | One of its voters also voted for Dark mode |

Customers used in the checks: ana@acmebooks.example (Ana Lopez, voted for Export to Word and Dark mode), ben@bluebird.example (voted for Export to Word), kim@example.com (no account, has voted for nothing). Apart from the four Export to Word voters and Ana's vote on Dark mode, no voter belongs to a known account, and Harbor Studio has no voters.

Ben's full name is Ben Ito and Kim's is Kim Park. The other two known-account voters on Export to Word are Raj Mehta (raj@acmebooks.example) and Lee Wong (lee@pinelabs.example); every other voter is a generated customer on a domain that matches no account. Each post's author is one of its voters, and posts were created in the months before today. Comment mentions was set to Shipped on Oct 1 (14 days before today), and the changelog entry "Mentions in comments" was published that day, linked to it. Export to Word has one public comment, from a customer who voted for nothing, and one internal comment from Omar Ali.

## 15. Build plan

Send these prompts one at a time after pasting this file. Each phase ends with checks you can run by clicking through the app. Start each phase's checks from a fresh load of the seed (the reset button); checks within a phase run in order on the same data. Reset to seed data also signs everyone out and sets the clock back to now; the development outbox at /dev/outbox shows every email in full, sign-in links included.

### Phase 1: Foundation, the board and voting

```
Using the Feature Requests blueprint above, build Phase 1 only.

1. Set up the data model from section 5 exactly, with a real database.
2. Add customer sign-in by one-time email link (R1) and team sign-in with the platform's built-in auth or Google sign-in limited to our company email domain.
3. Build the Board, Post page (with public comments and the Follow button), New idea with similar-post suggestions, and voting (section 9, screens 1 to 3) with R5's title and suggestion rules and R9. The daily posting limit comes in Phase 4.
4. Load the seed data from section 14, with dates relative to today.
5. Add a "sign in as" switcher, a "move the clock forward" control and a "reset to seed data" button, all visible only in development.

When you're done, list what you built and anything in the spec you had to interpret.
```

**Acceptance checks**
- [ ] The board lists Dark mode (48), Export to Word (31), Offline editing (22), Comment mentions (15), Native Linux app (6) and Dark theme please (3), sorted by votes.
- [ ] Kim requests a sign-in link, uses it, and votes for Export to Word, which goes to 32; using the same link again, or after 15 minutes, is refused.
- [ ] Voting on Native Linux app is refused with "This idea is closed to new votes.", both on screen and by a direct request.
- [ ] Typing "export word" as a new idea's title suggests Export to Word.
- [ ] Signed out, a post page shows the vote count but no voter names or emails, and no internal comments.

### Phase 2: Statuses, merging and notifications

```
Using the Feature Requests blueprint above, build Phase 2 only.

1. Build the team actions on the Post page and Admin (section 9, screens 2 and 6): status changes (section 7), merging (section 6), votes on behalf (R7), internal comments and hiding (R8).
2. Write the emails in section 10 to the outbox, except the changelog email (Phase 3), and build the Outbox screen.

When you're done, list what you built and anything in the spec you had to interpret.
```

**Acceptance checks**
- [ ] Merging Dark theme please into Dark mode leaves Dark mode with 50 votes, redirects the duplicate, and emails its 3 voters that their vote moved.
- [ ] Moving Offline editing to In progress with a note emails each of its 22 voters once, with the note.
- [ ] Declining a post without a note is refused.
- [ ] Omar adds a vote on behalf of kim@example.com to Dark mode, noting "Asked on a support call"; Kim appears as a voter with "added by Omar Ali", and adding it again is refused.
- [ ] Signed in as Kim, internal comments and the voters list are not visible, and a direct request for them is refused.

### Phase 3: Revenue, roadmap and changelog

```
Using the Feature Requests blueprint above, build Phase 3 only.

1. Build the accounts import and revenue behind each post (section 6, R4) in Admin, with sorting by revenue.
2. Build the Roadmap and Changelog (section 9, screens 4 and 5) with R6.

When you're done, list what you built and anything in the spec you had to interpret.
```

**Acceptance checks**
- [ ] Revenue behind Export to Word shows $3,600 a month, counting Acme Books once; changing Pine Labs to $500 a month makes it $3,800.
- [ ] Sorting the admin list by revenue puts Export to Word first.
- [ ] The roadmap shows Dark mode and Offline editing under Planned and Comment mentions under Shipped, and no declined or under-review posts.
- [ ] After Offline editing is set to Shipped, publishing a changelog entry that links it shows the entry on /changelog and sends each of its 22 voters one changelog email.

### Phase 4: Export and limits

```
Using the Feature Requests blueprint above, build Phase 4 only.

1. Build the CSV exports (section 12), the posting limit (R5) and the sign-in link limit (section 13).

When you're done, list what you built and anything in the spec you had to interpret.
```

**Acceptance checks**
- [ ] The posts export lists all six posts with votes, status and revenue, and Export to Word's voter export lists each voter with company and MRR.
- [ ] Kim's sixth new idea in one day is refused with a message about the daily limit.
- [ ] A sixth sign-in link request for the same email within an hour is refused.

## 16. Variations

- Private boards for beta customers, by email domain.
- A widget inside your product that opens the board with the customer already signed in.
- Send planned and in-progress posts to your issue tracker.
- Weight votes by plan or revenue in the default sort.
- AI suggestions for duplicates, reviewed by a person before merging.
