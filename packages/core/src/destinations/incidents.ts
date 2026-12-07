/**
 * Incident tools: Prometheus Alertmanager and PagerDuty. They receive alerts, not events: a
 * notice with `alert` set becomes an Alertmanager alert (re-posted while it fires, so it never
 * times out) or a PagerDuty trigger/resolve under one dedup key per alert.
 */

import type { NoticeAlert } from './notices.ts';
import {
  type DeliveryRequest,
  type DestinationTemplate,
  JSON_HEADERS,
  json,
  str,
} from './types.ts';

const PAGERDUTY_EVENTS = 'https://events.pagerduty.com/v2/enqueue';
const SEVERITIES = new Set(['critical', 'error', 'warning', 'info']);

/** "team=web, env=prod" → { team: "web", env: "prod" }. Keys must be Prometheus label names. */
export function parseLabels(text: unknown): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const part of str(text).split(',')) {
    const [key, ...rest] = part.split('=');
    const k = key?.trim() ?? '';
    if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k) && rest.length) labels[k] = rest.join('=').trim();
  }
  return labels;
}

function authHeaders(config: Record<string, unknown>): Record<string, string> {
  const token = str(config.token);
  if (token) return { ...JSON_HEADERS, Authorization: `Bearer ${token}` };
  const user = str(config.username);
  if (user)
    return { ...JSON_HEADERS, Authorization: `Basic ${btoa(`${user}:${str(config.password)}`)}` };
  return JSON_HEADERS;
}

/** The Alertmanager v2 alert for a notice's alert. */
export function alertmanagerRequest(
  alert: NoticeAlert,
  config: Record<string, unknown>,
  now: number = Date.now(),
): DeliveryRequest {
  const base = str(config.url)
    .replace(/\/+$/, '')
    .replace(/\/api\/v2\/alerts$/, '');
  return {
    url: `${base}/api/v2/alerts`,
    method: 'POST',
    headers: authHeaders(config),
    body: json([
      {
        labels: {
          ...parseLabels(config.labels),
          ...alert.labels,
          alertname: alert.name,
          severity: alert.severity,
          project: alert.project,
          dataflare_alert: alert.key,
        },
        annotations: {
          summary: alert.summary,
          ...(alert.description && { description: alert.description }),
          ...(alert.link && { dashboard: alert.link }),
        },
        startsAt: alert.startsAt,
        // Firing: valid until a little after the next check re-posts it. Resolved: ends now.
        endsAt: alert.status === 'resolved' ? new Date(now).toISOString() : alert.endsAt,
        ...(alert.link && { generatorURL: alert.link }),
      },
    ]),
  };
}

/** The PagerDuty Events API v2 event for a notice's alert. */
export function pagerdutyRequest(
  alert: NoticeAlert,
  config: Record<string, unknown>,
): DeliveryRequest {
  const severity = SEVERITIES.has(str(config.severity)) ? str(config.severity) : alert.severity;
  const event =
    alert.status === 'resolved'
      ? { event_action: 'resolve' }
      : {
          event_action: 'trigger',
          payload: {
            summary: alert.summary.slice(0, 1024),
            source: str(config.source) || alert.project,
            severity,
            group: alert.project,
            class: alert.labels.metric ?? 'alert',
            custom_details: {
              ...alert.labels,
              ...(alert.description && { details: alert.description }),
            },
          },
          ...(alert.link && { links: [{ href: alert.link, text: 'Open in Dataflare' }] }),
        };
  return {
    url: PAGERDUTY_EVENTS,
    method: 'POST',
    headers: JSON_HEADERS,
    body: json({ routing_key: str(config.routing_key), dedup_key: alert.key, ...event }),
  };
}

export const ALERTMANAGER: DestinationTemplate = {
  id: 'alertmanager',
  name: 'Alertmanager',
  description:
    'Send alerts to Prometheus Alertmanager (API v2), re-posted while they fire, so its routes, silences and inhibitions apply. Alerts only; events are not forwarded.',
  category: 'notifications',
  defaultEvents: [],
  inputs: [
    {
      key: 'url',
      label: 'Alertmanager URL',
      type: 'string',
      required: true,
      description: 'Base URL, e.g. https://alertmanager.example.com.',
    },
    {
      key: 'token',
      label: 'Bearer token',
      type: 'secret',
      description: 'When Alertmanager sits behind a proxy that wants one.',
    },
    { key: 'username', label: 'Basic auth user', type: 'string' },
    { key: 'password', label: 'Basic auth password', type: 'secret' },
    {
      key: 'labels',
      label: 'Extra labels',
      type: 'string',
      description: 'Added to every alert, e.g. "team=web, env=prod".',
    },
  ],
  async render() {
    return null;
  },
};

export const PAGERDUTY: DestinationTemplate = {
  id: 'pagerduty',
  name: 'PagerDuty',
  description:
    'Open a PagerDuty incident when an alert fires and resolve it when it recovers (Events API v2, one dedup key per alert). Alerts only; events are not forwarded.',
  category: 'notifications',
  defaultEvents: [],
  inputs: [
    {
      key: 'routing_key',
      label: 'Integration (routing) key',
      type: 'secret',
      required: true,
      description: 'From an Events API v2 integration on a PagerDuty service.',
    },
    {
      key: 'severity',
      label: 'Severity',
      type: 'select',
      options: ['critical', 'error', 'warning', 'info'],
      description: "Overrides the alert's own severity.",
    },
    { key: 'source', label: 'Source', type: 'string', description: 'Default: the project id.' },
  ],
  async render() {
    return null;
  },
};
