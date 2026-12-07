import { isErrorOutcome } from '@dataflare/core/observability';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  type AppTelemetry,
  type Connection,
  fetchTrace,
  fetchWorkerAlerts,
  type Observability,
  type Trace,
  type WorkerAlertItem,
} from './data.ts';
import { demoTrace, demoWorkerAlerts } from './demo.ts';
import { formatNumber, themedStyles, useTheme } from './styles.ts';
import { Loading, Notice } from './ui.tsx';

const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const clock = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

function ms(value: number | null): string {
  if (value === null) return '—';
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)} s`;
  return `${Math.round(value)} ms`;
}

const sourceLabel = { cloudflare: 'Cloudflare Workers', otlp: 'OTLP' };
const MAX_INDENT = 6;

function Header({ data }: { data: Observability }) {
  const { scheme, ui } = useTheme();
  const s = sheets[scheme];
  return (
    <View style={[ui.panel, s.header]}>
      <View style={ui.row}>
        <Text style={s.service} numberOfLines={1}>
          {data.service}
        </Text>
        {data.source ? <Text style={s.chip}>{sourceLabel[data.source]}</Text> : null}
      </View>
      {data.hosts.length ? (
        <Text style={ui.caption} numberOfLines={1} ellipsizeMode="middle">
          {data.hosts.join(' · ')}
        </Text>
      ) : null}
      <Text style={ui.muted}>{data.summary}</Text>
    </View>
  );
}

type Totals = Pick<AppTelemetry, 'requests' | 'errors' | 'errorRate' | 'latency'>;

function Metrics({ data }: { data: Totals }) {
  const { scheme, ui } = useTheme();
  const s = sheets[scheme];
  const metrics: [string, string, boolean?][] = [
    ['Requests', formatNumber.format(data.requests)],
    ['Failed', formatNumber.format(data.errors), data.errors > 0],
    ['Error rate', percentage.format(data.errorRate), data.errorRate >= 0.01],
    ['Median', ms(data.latency.median)],
    ['p99', ms(data.latency.p99)],
  ];
  return (
    <View style={s.metrics}>
      {metrics.map(([label, value, bad]) => (
        <View key={label} style={s.metric}>
          <Text style={ui.caption}>{label}</Text>
          <Text style={[s.metricNumber, ui.numeric, bad && s.bad]}>{value}</Text>
        </View>
      ))}
    </View>
  );
}

function Outcomes({ data }: { data: Observability }) {
  const { scheme, ui } = useTheme();
  const s = sheets[scheme];
  if (data.outcomes.length < 2) return null;
  return (
    <View style={ui.row} accessibilityLabel="Requests by outcome">
      {data.outcomes.map((o) => (
        <Text key={o.outcome} style={[s.chip, isErrorOutcome(o.outcome) && s.badChip]}>
          {o.outcome} {formatNumber.format(o.count)}
        </Text>
      ))}
    </View>
  );
}

function Waterfall({ trace }: { trace: Trace }) {
  const { scheme, ui } = useTheme();
  const s = sheets[scheme];
  const total = Math.max(1, trace.durationMs);
  return (
    <View style={s.waterfall}>
      {trace.spans.map((span) => {
        const left = Math.min(100, (100 * (span.start - trace.start)) / total);
        const width = Math.max(1, Math.min(100 - left, (100 * span.durationMs) / total));
        const attributes = Object.entries(span.attributes)
          .filter(([k]) => !HIDDEN_ATTRIBUTES.test(k))
          .slice(0, 4);
        return (
          <View
            key={span.spanId}
            style={[s.span, { paddingLeft: 10 * Math.min(span.depth, MAX_INDENT) }]}
            accessible
            accessibilityLabel={`${span.name}, ${ms(span.durationMs)}${span.status === 'error' ? ', failed' : ''}`}
          >
            <View style={s.spanLine}>
              <Text style={[s.spanName, span.status === 'error' && s.bad]} numberOfLines={1}>
                {span.name}
              </Text>
              <Text style={[ui.caption, ui.numeric]}>{ms(span.durationMs)}</Text>
            </View>
            <View style={s.track}>
              <View
                style={[
                  s.bar,
                  span.status === 'error' && s.errorBar,
                  { marginLeft: `${left}%`, width: `${width}%` },
                ]}
              />
            </View>
            <Failure attributes={span.attributes} />
            {attributes.length ? (
              <Text style={s.attributes} numberOfLines={2}>
                {attributes.map(([k, v]) => `${k}=${String(v)}`).join('  ')}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/** Shown in the failure block or not at all: not repeated in the attribute line. */
const HIDDEN_ATTRIBUTES = /^(exception\.|otel\.status_message$|span\.kind$)/;

/** Why a span failed: the exception (Effect records its Cause here) or the status message. */
function Failure({ attributes }: { attributes: Trace['spans'][number]['attributes'] }) {
  const { scheme } = useTheme();
  const s = sheets[scheme];
  const type = attributes['exception.type'];
  const message = attributes['exception.message'] ?? attributes['otel.status_message'];
  const stack = attributes['exception.stacktrace'];
  if (type === undefined && message === undefined) return null;
  return (
    <View
      style={s.failure}
      accessible
      accessibilityLabel={`Failed: ${type ?? ''} ${message ?? ''}`}
    >
      <Text style={s.failureTitle} numberOfLines={3}>
        {[type, message].filter((v) => v !== undefined).join(': ')}
      </Text>
      {stack !== undefined ? (
        <Text style={s.stack} numberOfLines={6}>
          {String(stack)}
        </Text>
      ) : null}
    </View>
  );
}

function TraceDetail({
  connection,
  project,
  traceId,
}: {
  connection: Connection | null;
  project: string;
  traceId: string;
}) {
  const trace = useQuery({
    queryKey: ['trace', project, traceId],
    queryFn: ({ signal }) =>
      connection ? fetchTrace(connection, project, traceId, signal) : demoTrace(traceId),
  });
  if (trace.isPending) return <Loading label="Loading spans…" />;
  if (trace.isError)
    return (
      <Notice title="Couldn’t load the trace" retry={() => void trace.refetch()}>
        {trace.error.message}
      </Notice>
    );
  return <Waterfall trace={trace.data} />;
}

function Traces({
  traces,
  project,
  title,
  connection,
}: {
  traces: Observability['traces'];
  project: string;
  title: string;
  connection: Connection | null;
}) {
  const { scheme, ui } = useTheme();
  const s = sheets[scheme];
  const [open, setOpen] = useState<string | null>(null);
  if (!traces.length)
    return (
      <Notice title={`No ${title.toLowerCase()} in this period`}>
        Requests show up here once traced.
      </Notice>
    );
  return (
    <View style={s.list}>
      <Text accessibilityRole="header" style={ui.heading}>
        {title}
      </Text>
      {traces.map((trace, index) => {
        const expanded = open === trace.traceId;
        return (
          <View key={trace.traceId} style={[s.item, index === 0 && s.first]}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => setOpen(expanded ? null : trace.traceId)}
              style={({ pressed }) => [s.traceRow, pressed && s.pressed]}
            >
              <View style={ui.fill}>
                <Text style={[s.traceName, trace.errors > 0 && s.bad]} numberOfLines={1}>
                  {trace.name}
                </Text>
                <Text style={[ui.caption, ui.numeric]}>
                  {clock.format(new Date(trace.start))} · {ms(trace.durationMs)} · {trace.spans}{' '}
                  spans{trace.errors ? ` · ${trace.errors} failed` : ''}
                </Text>
              </View>
              <Text accessible={false} style={s.arrow}>
                {expanded ? '⌄' : '›'}
              </Text>
            </Pressable>
            {expanded ? (
              <TraceDetail connection={connection} project={project} traceId={trace.traceId} />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/** The busiest endpoints of the OTLP service: requests, error rate and p99. */
function Endpoints({ endpoints }: { endpoints: AppTelemetry['endpoints'] }) {
  const { scheme, ui } = useTheme();
  const s = sheets[scheme];
  if (!endpoints.length) return null;
  return (
    <View style={s.list}>
      <Text accessibilityRole="header" style={ui.heading}>
        Endpoints
      </Text>
      {endpoints.slice(0, 12).map((e, index) => (
        <View
          key={`${e.service}:${e.name}`}
          style={[s.item, s.endpoint, index === 0 && s.first]}
          accessible
          accessibilityLabel={`${e.name}: ${e.requests} requests, ${percentage.format(e.errorRate)} failed, p99 ${ms(e.latency.p99)}`}
        >
          <View style={ui.fill}>
            <Text style={s.traceName} numberOfLines={1} ellipsizeMode="middle">
              {e.name}
            </Text>
            <Text style={[ui.caption, ui.numeric]}>
              {formatNumber.format(e.requests)} requests · median {ms(e.latency.median)}
            </Text>
          </View>
          <View style={s.endpointNumbers}>
            <Text style={[s.endpointRate, ui.numeric, e.errors > 0 && s.bad]}>
              {percentage.format(e.errorRate)}
            </Text>
            <Text style={[ui.caption, ui.numeric]}>p99 {ms(e.latency.p99)}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

/** The OTLP (e.g. Effect) side: its own totals, endpoints and stored traces. */
function AppSection({
  app,
  project,
  connection,
}: {
  app: AppTelemetry;
  project: string;
  connection: Connection | null;
}) {
  const { scheme, ui } = useTheme();
  const s = sheets[scheme];
  return (
    <>
      <View style={[ui.panel, s.header]}>
        <View style={ui.row}>
          <Text style={s.service} numberOfLines={1}>
            {app.services.join(', ') || 'OTLP'}
          </Text>
          <Text style={s.chip}>Effect / OTLP</Text>
        </View>
        <Text style={ui.muted}>
          Every request counts below; traces are kept for failures, slow requests and a sample.
        </Text>
      </View>
      <Metrics data={app} />
      <Endpoints endpoints={app.endpoints} />
      <Traces traces={app.traces} project={project} title="Effect traces" connection={connection} />
    </>
  );
}

const ALERT_STATES = { firing: 'Firing', ok: 'OK', errored: 'Check failed' };

/** The site's Worker alerts and their state (set them up through the API or MCP). */
function Alerts({ project, connection }: { project: string; connection: Connection | null }) {
  const { scheme, ui } = useTheme();
  const s = sheets[scheme];
  const alerts = useQuery({
    queryKey: ['worker-alerts', project],
    queryFn: ({ signal }) =>
      connection ? fetchWorkerAlerts(connection, project, signal) : demoWorkerAlerts(),
  });
  if (alerts.isPending) return <Loading label="Loading alerts…" />;
  if (alerts.isError)
    return (
      <Notice title="Couldn’t load alerts" retry={() => void alerts.refetch()}>
        {alerts.error.message}
      </Notice>
    );
  if (!alerts.data.length)
    return (
      <Notice title="No Worker alerts">
        Add one with save_worker_alert or POST /api/worker-alerts, then route it to Alertmanager,
        PagerDuty or a chat destination.
      </Notice>
    );
  return (
    <View style={s.list}>
      <Text accessibilityRole="header" style={ui.heading}>
        Alerts
      </Text>
      {alerts.data.map((a: WorkerAlertItem, index: number) => (
        <View key={a.id} style={[s.item, s.endpoint, index === 0 && s.first]}>
          <View style={ui.fill}>
            <Text style={s.traceName} numberOfLines={1}>
              {a.name}
            </Text>
            <Text style={ui.caption} numberOfLines={2}>
              {a.watches}
              {a.state === 'firing' && a.startedAt
                ? ` · since ${clock.format(new Date(a.startedAt))}`
                : ''}
              {a.state === 'errored' && a.error ? ` · ${a.error}` : ''}
            </Text>
          </View>
          <Text
            style={[
              s.chip,
              (a.state === 'firing' || a.state === 'errored') && s.badChip,
              !a.enabled && s.offChip,
            ]}
          >
            {a.enabled ? ALERT_STATES[a.state] : 'Off'}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function WorkerView({
  data,
  connection,
}: {
  data: Observability;
  connection: Connection | null;
}) {
  const { ui } = useTheme();
  if (!data.source)
    return (
      <>
        <Notice title="No Worker telemetry for this site">{data.setup}</Notice>
        {data.warning ? <Text style={ui.caption}>Cloudflare: {data.warning}</Text> : null}
        <Alerts project={data.project} connection={connection} />
      </>
    );
  // Without a Cloudflare Worker, the site's numbers are its OTLP numbers: show them once.
  if (data.source === 'otlp' && data.app)
    return (
      <>
        {data.warning ? (
          <Notice title="Showing OTLP spans">Cloudflare didn’t answer: {data.warning}</Notice>
        ) : null}
        <AppSection app={data.app} project={data.project} connection={connection} />
        <Alerts project={data.project} connection={connection} />
      </>
    );
  return (
    <>
      <Header data={data} />
      {data.warning ? (
        <Notice title="Showing OTLP spans">Cloudflare didn’t answer: {data.warning}</Notice>
      ) : null}
      <Metrics data={data} />
      <Outcomes data={data} />
      <Traces
        traces={data.traces}
        project={data.project}
        title={data.source === 'cloudflare' ? 'Worker traces' : 'Recent traces'}
        connection={connection}
      />
      {data.app ? (
        <AppSection app={data.app} project={data.project} connection={connection} />
      ) : null}
      <Alerts project={data.project} connection={connection} />
    </>
  );
}

const sheets = themedStyles((color) =>
  StyleSheet.create({
    header: { gap: 6 },
    service: { color: color.ink, fontSize: 20, fontWeight: '700', flexShrink: 1 },
    chip: {
      color: color.paneInk,
      backgroundColor: color.pane,
      fontSize: 12,
      fontWeight: '600',
      borderRadius: 8,
      overflow: 'hidden',
      paddingHorizontal: 7,
      paddingVertical: 2,
    },
    badChip: { color: color.bad, backgroundColor: color.surface2 },
    bad: { color: color.bad },
    metrics: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 1,
      borderWidth: 1,
      borderColor: color.hairline,
      backgroundColor: color.hairline,
      borderRadius: 10,
      overflow: 'hidden',
    },
    metric: { flexGrow: 1, flexBasis: 90, padding: 12, gap: 6, backgroundColor: color.surface },
    metricNumber: { fontSize: 23, color: color.ink, fontWeight: '700', letterSpacing: -0.5 },
    list: { gap: 0 },
    item: {
      backgroundColor: color.surface,
      borderColor: color.hairline,
      borderLeftWidth: 1,
      borderRightWidth: 1,
      borderBottomWidth: 1,
    },
    first: { borderTopWidth: 1, borderTopLeftRadius: 10, borderTopRightRadius: 10, marginTop: 10 },
    traceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 11,
    },
    pressed: { backgroundColor: color.surface2 },
    traceName: { color: color.ink, fontSize: 15, fontWeight: '600' },
    arrow: { fontSize: 20, color: color.muted },
    waterfall: {
      gap: 8,
      paddingHorizontal: 14,
      paddingBottom: 14,
      paddingTop: 4,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: color.hairline,
      backgroundColor: color.surface2,
    },
    span: { gap: 3, paddingTop: 6 },
    spanLine: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
    spanName: { color: color.ink, fontSize: 13, fontWeight: '600', flexShrink: 1 },
    track: { height: 6, borderRadius: 3, backgroundColor: color.hairline, overflow: 'hidden' },
    bar: { height: 6, borderRadius: 3, backgroundColor: color.accent },
    errorBar: { backgroundColor: color.bad },
    offChip: { color: color.muted, backgroundColor: color.surface2 },
    endpoint: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    endpointNumbers: { alignItems: 'flex-end', gap: 2 },
    endpointRate: { color: color.ink, fontSize: 15, fontWeight: '700' },
    failure: {
      gap: 3,
      padding: 8,
      borderRadius: 6,
      borderLeftWidth: 3,
      borderLeftColor: color.bad,
      backgroundColor: color.surface,
    },
    failureTitle: { color: color.bad, fontSize: 12, fontWeight: '600' },
    stack: { color: color.muted, fontSize: 10, fontFamily: 'Menlo' },
    attributes: { color: color.muted, fontSize: 11, fontFamily: 'Menlo' },
  }),
);
