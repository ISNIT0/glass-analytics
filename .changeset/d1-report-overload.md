---

"dataflare-cli": patch
"dataflare-web": patch
---

Web reports no longer overload D1 on sites that have had a big day.

A site that got 280,000 events in one day found its dashboard failing with `D1 DB is overloaded` for every date range afterwards. That error also refused incoming events and replay chunks for a few seconds. The web report now reads only the rows in its date range:

- **Reads follow the date range.** SQLite was answering every `GROUP BY session_id` by reading the whole `events_by_session` index, so a one-day report cost as much as the whole table. Event reads are now pinned to the time indexes. On that site the old queries read all 337,000 of its events for every per-session table, whatever the range. A whole one-day report now reads about 9,000 rows, and a 30-day report that used to fail after 9 seconds takes 2.4 seconds of database time.
- **One pass for entry, exit and source tables.** Six self-joins became one `GROUP BY session_id`, with the same results, ties included.
- **Read replicas.** `dataflare init` and `dataflare upgrade` turn on D1 read replication, and reports read through a replica, so a heavy report can't use up the load budget that ingest writes to. If the token can't change it, the step is skipped with instructions.
- **Busy, not broken.** When D1 is overloaded, ingest retries for up to about 10 seconds, and other requests get `503` with `Retry-After: 10` instead of `Internal error`.
- **A 30-second cache** for web reports, so refreshing the dashboard doesn't rerun them.
