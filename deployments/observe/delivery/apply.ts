/**
 * Applies dashboards.json to observe (DATFLR-57): saves each analysis by its stable key, creates
 * each dashboard by name if it is missing, and replaces its tiles in order. Safe to run again.
 *
 *   OBSERVE_ADMIN_KEY="$(forge secret get OBSERVE_ADMIN_KEY --stage production)" \
 *     node deployments/observe/delivery/apply.ts [--check]
 *
 * --check runs every analysis against observe and saves nothing.
 */
import { readFileSync } from 'node:fs';

interface TileDef {
  key: string;
  name: string;
  description?: string;
  kind: 'trends' | 'funnel' | 'retention' | 'paths';
  width?: 3 | 4 | 6 | 12;
  height?: 1 | 2;
  spec: Record<string, unknown>;
}
interface DashboardDef {
  name: string;
  description: string;
  tiles: TileDef[];
}
interface Definitions {
  project: string;
  dashboards: DashboardDef[];
}

const host = (process.env.OBSERVE_URL ?? 'https://observe.gmac.io').replace(/\/+$/, '');
const key = process.env.OBSERVE_ADMIN_KEY?.trim();
if (!key) {
  console.error('Set OBSERVE_ADMIN_KEY (forge secret get OBSERVE_ADMIN_KEY --stage production).');
  process.exit(1);
}
const check = process.argv.includes('--check');
const defs: Definitions = JSON.parse(
  readFileSync(new URL('./dashboards.json', import.meta.url), 'utf8'),
);
const project = defs.project;
const KEY_PREFIX = 'delivery-';

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${host}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      // The ingest bot filter and Access both treat bare clients differently from browsers.
      'user-agent': 'Mozilla/5.0 (Macintosh) dataflare-delivery-dashboards',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

const q = (path: string) => `${path}${path.includes('?') ? '&' : '?'}project=${project}`;

for (const board of defs.dashboards) {
  for (const tile of board.tiles) {
    await api('POST', '/api/query', { ...tile.spec, kind: tile.kind, project });
    console.log(`ok   ${board.name} / ${tile.name}`);
  }
}
if (check) process.exit(0);

const { dashboards } = await api<{ dashboards: { id: string; name: string }[] }>(
  'GET',
  q('/api/dashboards'),
);
for (const board of defs.dashboards) {
  for (const tile of board.tiles) {
    await api('POST', '/api/insights', {
      project,
      key: KEY_PREFIX + tile.key,
      name: tile.name,
      description: tile.description,
      kind: tile.kind,
      spec: tile.spec,
    });
  }
  const existing = dashboards.find((d) => d.name === board.name);
  const saved = await api<{ id: string; dashboard: string }>(
    existing ? 'PUT' : 'POST',
    existing ? `/api/dashboards/${existing.id}` : '/api/dashboards',
    { project, name: board.name, description: board.description },
  );
  const current = await api<{ tiles: { id: string }[] }>('GET', q(`/api/dashboards/${saved.id}`));
  for (const t of current.tiles) {
    await api('DELETE', q(`/api/dashboards/${saved.id}/tiles/${t.id}`));
  }
  for (const tile of board.tiles) {
    await api('POST', `/api/dashboards/${saved.id}/tiles`, {
      project,
      insightKey: KEY_PREFIX + tile.key,
      width: tile.width ?? 6,
      height: tile.height ?? 1,
    });
  }
  console.log(`${existing ? 'updated' : 'created'} ${board.name}: ${saved.dashboard}`);
}
