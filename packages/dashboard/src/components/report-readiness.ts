import type { ReportReadiness } from '@dataflare/core/insights/report-readiness';
import { api } from '../api.ts';
import { h } from '../dom.ts';
import { duration } from '../format.ts';
import { config, href } from '../state.ts';
import { empty, later, panel } from './ui.ts';

const ACTIONS = {
  pageviews_in_range: 'Clear report filters',
  pageviews_outside_range: 'Open dates with pageviews',
  events_without_pageviews: 'View received events',
  no_events: 'Show the install snippet',
};

function observedAt(label: string, value: string | null) {
  const time = value
    ? h('time', { datetime: value, title: value }, new Date(value).toLocaleString())
    : 'None in the dates checked';
  return [h('dt', {}, label), h('dd', {}, time)];
}

/** Fetch evidence only after the report has returned zero pageviews. */
export function reportReadinessPanel(
  project: string,
  range: ReportReadiness['range'],
  filtered = false,
) {
  if (config.demo) return empty('There are no recorded pageviews in this demo period.');
  return later(async () => {
    const r = await api.get<ReportReadiness & { freshnessSeconds: number; dashboard: string }>(
      '/api/report-readiness',
      { project, ...range },
    );
    const inRange = r.status === 'pageviews_in_range';
    const target = inRange ? href('reports', { project }) : new URL(r.dashboard).hash;
    const action =
      inRange && !filtered
        ? h(
            'button',
            { type: 'button', class: 'primary small', onclick: () => location.reload() },
            'Refresh report',
          )
        : h('a', { class: 'button primary small', href: target }, ACTIONS[r.status]);
    const guidance =
      inRange && filtered
        ? 'Pageviews exist for these dates. Clear the report filters to include them.'
        : r.summary;
    const evidence = h(
      'dl',
      { class: 'props' },
      observedAt('Last event', r.lastEventAt),
      observedAt('Last pageview', r.lastPageviewAt),
    );
    const delay = duration(r.freshnessSeconds);
    const freshness = r.freshnessSeconds
      ? h('p', { class: 'muted small' }, `New events usually appear within about ${delay}.`)
      : null;
    return panel('Why this report is empty', [h('p', {}, guidance), evidence, freshness], {
      actions: action,
      sql: r.sql,
    });
  }, 'Checking recorded events');
}
