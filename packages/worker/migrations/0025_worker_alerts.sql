-- Alerts on the health of a site's Worker or OTLP (e.g. Effect) service: error rate, latency or
-- traffic over a sliding window, checked every five minutes (worker-alerts.ts).
CREATE TABLE IF NOT EXISTS worker_alerts (
  project TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  -- JSON: { metric, op, threshold, windowMinutes, source, endpoint?, minRequests, severity }
  spec TEXT NOT NULL,
  -- JSON: { destinations?: string[], emails?: string[] }
  channels TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  -- ok | firing | errored
  state TEXT NOT NULL DEFAULT 'ok',
  last_value REAL,
  last_requests INTEGER,
  last_checked_at INTEGER,
  next_check_at INTEGER NOT NULL,
  -- When the current firing began.
  started_at INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project, id)
);

CREATE INDEX IF NOT EXISTS worker_alerts_due ON worker_alerts (enabled, next_check_at);

CREATE TABLE IF NOT EXISTS worker_alert_checks (
  project TEXT NOT NULL,
  alert TEXT NOT NULL,
  at INTEGER NOT NULL,
  value REAL,
  requests INTEGER,
  fired INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE INDEX IF NOT EXISTS worker_alert_checks_alert ON worker_alert_checks (project, alert, at);
