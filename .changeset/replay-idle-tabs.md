---

"dataflare-cli": patch
"dataflare-web": patch
---

Session replays no longer fill up with blank recordings from tabs left open. A recording now pauses after 30 minutes with nothing from the visitor, and starts again as a new page with its own snapshot when they come back. Before, a cookieless tab left open for over a day was filed under a new session every 30 minutes, each with nothing to play. The Worker now drops those chunks from older recorders, and drops replays from bots, as it already did for events. The replay list and the usage page leave out replays with no snapshot, so "About N% of sessions are recorded" no longer goes over 100%.
