import { isErrorOutcome } from '@dataflare/core/observability';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { type Connection, fetchTrace, type Observability, type Trace } from './data.ts';
import { demoTrace } from './demo.ts';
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

function Metrics({ data }: { data: Observability }) {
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
        const attributes = Object.entries(span.attributes).slice(0, 4);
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

function Traces({ data, connection }: { data: Observability; connection: Connection | null }) {
  const { scheme, ui } = useTheme();
  const s = sheets[scheme];
  const [open, setOpen] = useState<string | null>(null);
  if (!data.traces.length)
    return <Notice title="No traces in this period">Requests show up here once traced.</Notice>;
  return (
    <View style={s.list}>
      <Text accessibilityRole="header" style={ui.heading}>
        Recent traces
      </Text>
      {data.traces.map((trace, index) => {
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
              <TraceDetail connection={connection} project={data.project} traceId={trace.traceId} />
            ) : null}
          </View>
        );
      })}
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
      <Traces data={data} connection={connection} />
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
    attributes: { color: color.muted, fontSize: 11, fontFamily: 'Menlo' },
  }),
);
