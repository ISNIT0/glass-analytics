# Alerts

An alert watches a saved analysis and tells your channels when a number crosses a line, and again when it comes back.

## What an alert watches

- **Trends:** one series (A, B…). With a breakdown, every value is checked and any of them can fire ("Chrome is above 1,000").
- **Funnels:** conversion from the first step to a step (default: the last).

Paths and retention can't be alerted on.

## Conditions

- **is above / is below** a value: `{ "type": "value", "above": 1000 }`. For funnels the value is a rate: `{ "type": "value", "below": 0.05 }` is 5%.
- **rises by / falls by** an amount, or a percentage, compared with the bucket before: `{ "type": "decrease", "by": 20, "unit": "percent" }`.

By default the last complete bucket (yesterday, last hour) is checked. **Check the period still filling up** (`ongoing`) checks today, or this hour, as it stands.

## When it checks

Hourly (at a minute), daily, weekly or monthly, like [reports](dashboards.md#scheduled-reports). **Quiet hours** (up to five windows, which may cross midnight) and **skip weekends** skip the check, in the project's time zone.

## What it sends

A message when it **starts firing** (with the values that crossed the line) and when it **resolves**. Checks in between send nothing. Alerts go to up to five channels: Slack, Discord, Teams, webhooks, email, Alertmanager and PagerDuty.

Every check is kept for 90 days (`get_alert` / `GET /api/alerts/:id`), and the dialog draws them. An alert whose analysis is deleted, or turned into a kind that can't be alerted on, turns itself off and shows why.

## For agents

`save_alert`, `list_alerts`, `get_alert`, `check_alert`, `delete_alert`. For example: _"Alert #growth in Slack when daily signups fall by 30% or more"_:

```json
{
  "name": "Signups dropped",
  "insightKey": "signups-per-day",
  "condition": { "type": "decrease", "by": 30, "unit": "percent" },
  "schedule": { "frequency": "daily", "time": "08:00" },
  "channels": { "destinations": ["<id from list_destinations>"] }
}
```

## Worker alerts

A Worker alert watches the service behind a site, the same numbers as the iPhone app's Worker tab and `worker_health`:

- **metric:** `error_rate` (failed / all requests, as a fraction: `0.02` is 2%), `p99_ms`, `median_ms`, `requests` or `errors`;
- **op** `above` or `below` a **threshold**, over the last **windowMinutes** (5 to 1,440, default 15);
- **source:** `auto` (the Cloudflare Worker serving the site's domains, else its OTLP service), `cloudflare` or `otlp`; or one OTLP **endpoint** (a root span name from `worker_health`'s `app.endpoints`, e.g. `OrdersApi.get`);
- **minRequests** (default 20): rates and latencies don't fire on less traffic than this; counts always count;
- **severity:** `critical`, `error` (default), `warning` or `info`.

Worker alerts are checked every five minutes. Like other alerts they tell their channels when they start firing and when they resolve. A check that fails (for example, Cloudflare refusing the token) marks the alert `errored` and notifies no one. Every check is kept for a week.

`save_worker_alert`, `list_worker_alerts`, `check_worker_alert`, `delete_worker_alert`, or `/api/worker-alerts`. For example, _"Page me when shop's checkout fails more than 5% of the time"_:

```json
{
  "name": "Checkout failing",
  "metric": "error_rate",
  "threshold": 0.05,
  "endpoint": "CheckoutApi.pay",
  "severity": "critical",
  "channels": { "destinations": ["<pagerduty destination id>"] }
}
```

## Alertmanager and PagerDuty

Both are destinations that take alerts, not events. Both work with Worker alerts and with alerts on analyses.

- **Alertmanager** (`alertmanager`): the base URL, optional bearer token or basic auth, and extra labels (`team=web, env=prod`). Each alert is posted to `/api/v2/alerts` with labels `alertname`, `severity`, `project`, `dataflare_alert` (the alert's key) plus `metric`, `service` and `endpoint` where they apply, and a `summary` annotation. While it fires, every check posts it again with `endsAt` a little past the next check, so Alertmanager never times it out. When it resolves, `endsAt` is now. Routes, grouping, silences and inhibitions then work as for any Prometheus alert. The Worker must be able to reach Alertmanager over HTTPS.
- **PagerDuty** (`pagerduty`): an Events API v2 integration (routing) key, and optionally a severity and source to override. Firing sends `trigger`, resolving sends `resolve`, both with the alert's key as `dedup_key`, so one alert is one incident.

"Send a test" on either sends a test alert that fires and resolves right away.
