-- Spans sent over OTLP/HTTP (POST /otlp/v1/traces): the fallback trace source for services
-- that don't run on Cloudflare Workers or don't have Workers traces turned on.
CREATE TABLE IF NOT EXISTS spans (
  project TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  span_id TEXT NOT NULL,
  parent_id TEXT NOT NULL DEFAULT '',
  service TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  duration_ms REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'unset',
  attributes TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (project, trace_id, span_id)
);

CREATE INDEX IF NOT EXISTS spans_project_start ON spans (project, start_ms);
