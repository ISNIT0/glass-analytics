---
"@gmacko/dataflare-cli": minor
---

OTLP ingest takes collector batches. Each service maps to its project (or is dropped and counted), every request counts towards per-endpoint metrics (requests, failures, latency histogram), and whole traces are stored for failures, slow requests and a consistent sample (`GLASS_SPAN_SAMPLE_RATE`, `GLASS_SPAN_SLOW_MS`). Exception events and status messages are kept, which is where Effect records failures. `/api/observability` adds `app` with the OTLP endpoints and traces next to Cloudflare Worker numbers, and project settings gain `services` and `worker`.
