---
"@gmacko/dataflare-cli": minor
---

Add Worker alerts on error rate, latency or traffic of a site's Cloudflare Worker or OTLP (e.g. Effect) service, or one endpoint, checked every five minutes (`/api/worker-alerts`, `save_worker_alert`). Add Alertmanager and PagerDuty destinations for alerts: Alertmanager gets API v2 alerts re-posted while they fire, and PagerDuty gets trigger and resolve under one dedup key. Alerts on analyses can use both too.
