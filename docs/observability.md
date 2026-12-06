# Worker observability

Dataflare can show the health of the service behind each site next to its analytics: requests,
failures by outcome, median and p99 latency, and recent traces with every span.

- API: `GET /api/observability?project=<id>&from=-24h` and
  `GET /api/observability/traces/<trace id>?project=<id>`
- MCP: `worker_health` and `get_trace`
- iPhone app: the **Worker** tab of a site

Dataflare reads Cloudflare first and falls back to OTLP spans.

## Cloudflare Workers (primary)

Dataflare finds the Worker serving a site from the site's domains: the hosts its pageviews come
from, or its allowed origins before it has any. It matches them against Workers custom domains and
`<script>.<subdomain>.workers.dev`. Pass `service=<script>` to name a Worker yourself.

1. Turn on traces in the site Worker's wrangler config:

   ```jsonc
   "observability": { "enabled": true, "traces": { "enabled": true } }
   ```

2. Create an account API token with **Workers Observability: Edit** (Cloudflare's telemetry query
   is a POST) and **Workers Scripts: Read**, for every account whose Workers serve your sites.
3. Set it on the Dataflare Worker, with those accounts:

   ```sh
   wrangler secret put CF_OBSERVABILITY_TOKEN
   # vars: CF_OBSERVABILITY_ACCOUNTS = "<account id>,<account id>"
   ```

   Without these, Dataflare tries `CF_API_TOKEN` and `CF_ACCOUNT_ID`.

Workers Observability keeps events for 7 days, so longer ranges are cut to the last week.

## OTLP (fallback)

For services that don't run on Workers, or Workers without traces, send OTLP/HTTP traces with
JSON encoding to the Dataflare Worker using the server key (`dataflare key --server`):

```sh
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=https://<dataflare>/otlp/v1/traces
OTEL_EXPORTER_OTLP_PROTOCOL=http/json
OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <server key>,X-Dataflare-Project=<project>"
```

The project comes from `X-Dataflare-Project`, then the `dataflare.project` resource attribute, then
a `service.name` that is a project id. A root span (no parent) counts as one request; a span with
status ERROR counts as a failure. Requests carry at most 2,000 spans. Spans are kept for 14 days
(`GLASS_SPAN_RETENTION_DAYS`). Protobuf isn't supported: the endpoint answers 415.
