# Security

These builds have development sign-in only: anyone who can reach a running app can pick any person from the "sign in as" switcher, including an admin, and the development tools can reset the data and move the clock. No security review has been done. Do not deploy any of them as is, and do not put real data in them on a machine other people can reach.

Before you use one with real people, add these first: real sign-in (for example your company's Google or Microsoft accounts) with the development switcher and tools turned off, HTTPS behind a proper host, secrets such as the cron secret and any Slack or email keys set from the environment rather than defaults, backups of the database file, and a review of every route that changes data.
