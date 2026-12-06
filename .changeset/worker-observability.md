---
"@gmacko/dataflare-cli": minor
---

Show the health of the Worker behind each site: requests, failures by outcome, median and p99 latency and recent traces with their spans, from Cloudflare Workers Observability, or from OTLP/HTTP JSON traces sent to `/otlp/v1/traces` when a service doesn't run on Workers. Available at `/api/observability`, as the `worker_health` and `get_trace` MCP tools, and as the Worker tab in the iPhone app. Site domains no longer include app screen hosts.
