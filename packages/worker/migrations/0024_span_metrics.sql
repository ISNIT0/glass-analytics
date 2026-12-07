-- Request metrics from OTLP root spans (POST /otlp/v1/traces): every request counts here, even
-- when only a sample of traces is stored in `spans`. One row per project, service, endpoint
-- (root span name) and 5-minute bucket. h0..h12 count requests per latency bucket, with upper
-- bounds 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000 and 30000 ms (h12 is the rest).
CREATE TABLE IF NOT EXISTS span_metrics (
  project TEXT NOT NULL,
  service TEXT NOT NULL,
  name TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  sum_ms REAL NOT NULL DEFAULT 0,
  h0 INTEGER NOT NULL DEFAULT 0,
  h1 INTEGER NOT NULL DEFAULT 0,
  h2 INTEGER NOT NULL DEFAULT 0,
  h3 INTEGER NOT NULL DEFAULT 0,
  h4 INTEGER NOT NULL DEFAULT 0,
  h5 INTEGER NOT NULL DEFAULT 0,
  h6 INTEGER NOT NULL DEFAULT 0,
  h7 INTEGER NOT NULL DEFAULT 0,
  h8 INTEGER NOT NULL DEFAULT 0,
  h9 INTEGER NOT NULL DEFAULT 0,
  h10 INTEGER NOT NULL DEFAULT 0,
  h11 INTEGER NOT NULL DEFAULT 0,
  h12 INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project, service, name, bucket)
);

CREATE INDEX IF NOT EXISTS span_metrics_project_bucket ON span_metrics (project, bucket);
