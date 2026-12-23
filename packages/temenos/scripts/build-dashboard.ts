// Writes ops/grafana/temenos.json, the Grafana dashboard of a Temenos JS app or service (ADR-130).
// Run: bun scripts/build-dashboard.ts. A test checks the file is up to date and names only real metrics.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Target = { expr: string; legend: string }
type Panel = Record<string, unknown>

// a Grafana variable, not a template string
// biome-ignore lint/suspicious/noTemplateCurlyInString: Grafana reads ${datasource}
const ds = { type: 'prometheus', uid: '${datasource}' }
const sel = 'job=~"$job", instance=~"$instance"'
let id = 0
let y = 0

const target = ({ expr, legend }: Target, i: number) => ({
  datasource: ds,
  expr,
  legendFormat: legend,
  refId: String.fromCharCode(65 + i),
})

function row(title: string): Panel {
  const panel = {
    id: ++id,
    type: 'row',
    title,
    collapsed: false,
    gridPos: { h: 1, w: 24, x: 0, y },
    panels: [],
  }
  y += 1
  return panel
}

function graph(
  title: string,
  description: string,
  targets: Target[],
  unit: string,
  place: { w: number; x: number; h?: number },
  extra: { stack?: boolean; min?: number; colors?: Record<string, string> } = {},
): Panel {
  return {
    id: ++id,
    type: 'timeseries',
    title,
    description,
    datasource: ds,
    gridPos: { h: place.h ?? 8, w: place.w, x: place.x, y },
    fieldConfig: {
      defaults: {
        unit,
        min: extra.min ?? 0,
        custom: {
          drawStyle: 'line',
          lineWidth: 1,
          fillOpacity: extra.stack ? 30 : 10,
          showPoints: 'never',
          stacking: { mode: extra.stack ? 'normal' : 'none', group: 'A' },
        },
      },
      // a series keeps its meaning's colour: 5xx and dead letters red, retries orange
      overrides: Object.entries(extra.colors ?? {}).map(([name, color]) => ({
        matcher: { id: 'byName', options: name },
        properties: [{ id: 'color', value: { mode: 'fixed', fixedColor: color } }],
      })),
    },
    options: {
      legend: { displayMode: 'list', placement: 'bottom', showLegend: true },
      tooltip: { mode: 'multi', sort: 'desc' },
    },
    targets: targets.map(target),
  }
}

function stat(
  title: string,
  description: string,
  expr: string,
  unit: string,
  place: { w: number; x: number },
  thresholds: Array<{ color: string; value: number | null }>,
): Panel {
  return {
    id: ++id,
    type: 'stat',
    title,
    description,
    datasource: ds,
    gridPos: { h: 4, w: place.w, x: place.x, y },
    fieldConfig: {
      defaults: { unit, thresholds: { mode: 'absolute', steps: thresholds } },
      overrides: [],
    },
    options: {
      colorMode: 'background',
      graphMode: 'area',
      reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
      textMode: 'auto',
    },
    targets: [target({ expr, legend: '' }, 0)],
  }
}

function table(
  title: string,
  description: string,
  expr: string,
  unit: string,
  place: { w: number; x: number },
): Panel {
  return {
    id: ++id,
    type: 'table',
    title,
    description,
    datasource: ds,
    gridPos: { h: 8, w: place.w, x: place.x, y },
    fieldConfig: { defaults: { unit }, overrides: [] },
    options: { showHeader: true, sortBy: [{ desc: true, displayName: 'Value' }] },
    targets: [{ ...target({ expr, legend: '' }, 0), format: 'table', instant: true }],
    transformations: [{ id: 'organize', options: { excludeByName: { Time: true } } }],
  }
}

const green = { color: 'green', value: null }
const panels: Panel[] = []
const next = (h: number) => {
  y += h
}

// at a glance
panels.push(
  stat(
    'Requests / s',
    'Requests answered by the selected instances.',
    `sum(rate(http_requests_total{${sel}}[$__rate_interval]))`,
    'reqps',
    { w: 4, x: 0 },
    [green],
  ),
  stat(
    '5xx',
    'Share of requests that failed with a server error. The alert TemenosHighErrorRate fires over 5%.',
    `sum(rate(http_requests_total{${sel}, status=~"5.."}[$__rate_interval])) / clamp_min(sum(rate(http_requests_total{${sel}}[$__rate_interval])), 1e-9)`,
    'percentunit',
    { w: 4, x: 4 },
    [green, { color: 'orange', value: 0.01 }, { color: 'red', value: 0.05 }],
  ),
  stat(
    'p95 time',
    '95% of requests take up to this long. The alert TemenosSlowRequests fires over 1 s.',
    `histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{${sel}}[$__rate_interval])))`,
    's',
    { w: 4, x: 8 },
    [green, { color: 'orange', value: 0.5 }, { color: 'red', value: 1 }],
  ),
  stat(
    'In flight',
    'Requests being handled now, across instances.',
    `sum(http_requests_in_flight{${sel}})`,
    'short',
    { w: 4, x: 12 },
    [green, { color: 'orange', value: 100 }, { color: 'red', value: 200 }],
  ),
  stat(
    'Outbox lag',
    'Age of the oldest event not delivered yet. The alert TemenosOutboxBacklog fires over 5 minutes.',
    `max(temenos_outbox_lag_seconds{${sel}})`,
    's',
    { w: 4, x: 16 },
    [green, { color: 'orange', value: 60 }, { color: 'red', value: 300 }],
  ),
  stat(
    'Dead letters',
    'Messages of this service that failed every retry: `tmn dlq list`.',
    `max(temenos_dead_letters{${sel}})`,
    'short',
    { w: 4, x: 20 },
    [green, { color: 'red', value: 1 }],
  ),
)
next(4)

panels.push(row('Requests'))
panels.push(
  graph(
    'Requests by status',
    'Requests per second, by status class.',
    [
      {
        expr: `sum by (status_class) (label_replace(rate(http_requests_total{${sel}}[$__rate_interval]), "status_class", "\${1}xx", "status", "(.).."))`,
        legend: '{{status_class}}',
      },
    ],
    'reqps',
    { w: 12, x: 0 },
    { stack: true, colors: { '2xx': 'green', '3xx': 'blue', '4xx': 'orange', '5xx': 'red' } },
  ),
  graph(
    'Request time',
    'p50, p95 and p99 of the time to answer, across routes.',
    [
      {
        expr: `histogram_quantile(0.5, sum by (le) (rate(http_request_duration_seconds_bucket{${sel}}[$__rate_interval])))`,
        legend: 'p50',
      },
      {
        expr: `histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{${sel}}[$__rate_interval])))`,
        legend: 'p95',
      },
      {
        expr: `histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{${sel}}[$__rate_interval])))`,
        legend: 'p99',
      },
    ],
    's',
    { w: 12, x: 12 },
  ),
)
next(8)
panels.push(
  table(
    'Slowest routes (p95)',
    'Routes by their 95th percentile over the dashboard range.',
    `topk(10, histogram_quantile(0.95, sum by (method, route, le) (rate(http_request_duration_seconds_bucket{${sel}}[$__range]))))`,
    's',
    { w: 8, x: 0 },
  ),
  table(
    'Busiest routes',
    'Requests per second, by route, over the dashboard range.',
    `topk(10, sum by (method, route) (rate(http_requests_total{${sel}}[$__range])))`,
    'reqps',
    { w: 8, x: 8 },
  ),
  table(
    'Failing routes',
    'Server errors (5xx) per second, by route, over the dashboard range.',
    `topk(10, sum by (method, route) (rate(http_request_errors_total{${sel}}[$__range])) > 0)`,
    'reqps',
    { w: 8, x: 16 },
  ),
)
next(8)
panels.push(
  graph(
    'In flight, by instance',
    'Requests each instance is handling. One instance far above the others points at a stuck instance or an uneven load balancer.',
    [{ expr: `sum by (instance) (http_requests_in_flight{${sel}})`, legend: '{{instance}}' }],
    'short',
    { w: 12, x: 0 },
  ),
  graph(
    '4xx by status',
    'Client errors: 401 and 403 (login, roles), 404, 409 (conflicts), 422 (validation), 429 (rate limits).',
    [
      {
        expr: `sum by (status) (rate(http_requests_total{${sel}, status=~"4.."}[$__rate_interval]))`,
        legend: '{{status}}',
      },
    ],
    'reqps',
    { w: 12, x: 12 },
    { stack: true },
  ),
)
next(8)

panels.push(row('Events and messages'))
panels.push(
  graph(
    'Published',
    'Messages handed to the broker, by topic.',
    [
      {
        expr: `sum by (topic) (rate(temenos_messages_published_total{${sel}}[$__rate_interval]))`,
        legend: '{{topic}}',
      },
    ],
    'ops',
    { w: 8, x: 0 },
    { stack: true },
  ),
  graph(
    'Handled, by outcome',
    'Deliveries handled: ack (done), retry (will be tried again), dead (gave up: dead-letter queue).',
    [
      {
        expr: `sum by (outcome) (rate(temenos_messages_handled_total{${sel}}[$__rate_interval]))`,
        legend: '{{outcome}}',
      },
    ],
    'ops',
    { w: 8, x: 8 },
    { stack: true, colors: { ack: 'green', retry: 'orange', dead: 'red' } },
  ),
  graph(
    'Consumer lag',
    'Age of the oldest message waiting for this service, by topic.',
    [{ expr: `max by (topic) (temenos_consumer_lag_seconds{${sel}})`, legend: '{{topic}}' }],
    's',
    { w: 8, x: 16 },
  ),
)
next(8)
panels.push(
  graph(
    'Outbox',
    'Events and messages stored and not delivered yet, and the age of the oldest.',
    [
      { expr: `max(temenos_outbox_pending{${sel}})`, legend: 'pending' },
      { expr: `max(temenos_outbox_lag_seconds{${sel}})`, legend: 'oldest (s)' },
    ],
    'short',
    { w: 8, x: 0 },
  ),
  graph(
    'Waiting on the broker',
    'Messages waiting for this service on the broker, by topic.',
    [{ expr: `max by (topic) (temenos_consumer_pending{${sel}})`, legend: '{{topic}}' }],
    'short',
    { w: 8, x: 8 },
  ),
  graph(
    'In progress and paused',
    'Messages each instance handles now (at most service.concurrency), and 1 while it pauses because its database does not answer.',
    [
      {
        expr: `sum by (instance) (temenos_messages_in_progress{${sel}})`,
        legend: '{{instance}} in progress',
      },
      {
        expr: `max by (instance) (temenos_messaging_paused{${sel}})`,
        legend: '{{instance}} paused',
      },
    ],
    'short',
    { w: 8, x: 16 },
  ),
)
next(8)

panels.push(row('Database'))
panels.push(
  graph(
    'Connection pool',
    "The pool's busy and idle connections, its max, and queries waiting for one (only drivers that count them: node-postgres, mysql2).",
    [
      {
        expr: `sum by (state) (temenos_db_pool_connections{${sel}})`,
        legend: '{{state}}',
      },
      { expr: `sum(temenos_db_pool_max{${sel}})`, legend: 'max' },
      { expr: `sum(temenos_db_pool_waiting{${sel}})`, legend: 'waiting' },
    ],
    'short',
    { w: 8, x: 0 },
    { colors: { waiting: 'red', max: 'blue' } },
  ),
  graph(
    'Waiting for a connection',
    'How long transactions waited for their connection and BEGIN (p50, p95). Grows when the pool is too small.',
    [0.5, 0.95].map((q) => ({
      expr: `histogram_quantile(${q}, sum by (le) (rate(temenos_db_transaction_wait_seconds_bucket{${sel}}[$__rate_interval])))`,
      legend: `p${q * 100}`,
    })),
    's',
    { w: 8, x: 8 },
  ),
  graph(
    'Open transactions and timeouts',
    'Transactions open now, and statements or connection waits that timed out (answered 503 DATABASE_TIMEOUT).',
    [
      { expr: `sum(temenos_db_transactions_open{${sel}})`, legend: 'open' },
      {
        expr: `sum by (kind) (rate(temenos_db_timeouts_total{${sel}}[$__rate_interval]))`,
        legend: '{{kind}} timeouts/s',
      },
    ],
    'short',
    { w: 8, x: 16 },
  ),
)
next(8)
panels.push(
  graph(
    'Query time',
    'p50, p95 and p99 of single queries, in and out of transactions.',
    [0.5, 0.95, 0.99].map((q) => ({
      expr: `histogram_quantile(${q}, sum by (le) (rate(temenos_db_query_duration_seconds_bucket{${sel}}[$__rate_interval])))`,
      legend: `p${q * 100}`,
    })),
    's',
    { w: 12, x: 0 },
  ),
  graph(
    'Slow and repeated queries',
    "Queries slower than logger.queries.slowMs, and requests that ran one query many times (N+1). The logs name them: 'slow query' and 'N+1'.",
    [
      {
        expr: `sum(rate(temenos_db_slow_queries_total{${sel}}[$__rate_interval]))`,
        legend: 'slow queries/s',
      },
      {
        expr: `sum(rate(temenos_db_repeated_queries_total{${sel}}[$__rate_interval]))`,
        legend: 'N+1 requests/s',
      },
    ],
    'short',
    { w: 12, x: 12 },
  ),
)
next(8)

panels.push(row('Jobs'))
panels.push(
  graph(
    'Waiting and delayed',
    'Jobs due and not taken yet, and jobs waiting for a later time, by queue. Read from the queue.',
    [
      { expr: `max by (queue) (temenos_jobs_waiting{${sel}})`, legend: '{{queue}} waiting' },
      { expr: `max by (queue) (temenos_jobs_delayed{${sel}})`, legend: '{{queue}} delayed' },
    ],
    'short',
    { w: 8, x: 0 },
  ),
  graph(
    'Runs, by outcome',
    'Job runs per second, by outcome (a failed run is retried until its attempts run out).',
    [
      {
        expr: `sum by (outcome) (rate(temenos_jobs_handled_total{${sel}}[$__rate_interval]))`,
        legend: '{{outcome}}',
      },
    ],
    'ops',
    { w: 8, x: 8 },
    { stack: true, colors: { ok: 'green', failed: 'red' } },
  ),
  graph(
    'Run time p95',
    'How long job runs take, by queue (p95).',
    [
      {
        expr: `histogram_quantile(0.95, sum by (queue, le) (rate(temenos_job_duration_seconds_bucket{${sel}}[$__rate_interval])))`,
        legend: '{{queue}}',
      },
    ],
    's',
    { w: 8, x: 16 },
  ),
)
next(8)

panels.push(row('Process'))
panels.push(
  graph(
    'Memory',
    'Resident memory and JavaScript heap, by instance.',
    [
      {
        expr: `max by (instance) (process_resident_memory_bytes{${sel}})`,
        legend: '{{instance}} resident',
      },
      { expr: `max by (instance) (process_heap_used_bytes{${sel}})`, legend: '{{instance}} heap' },
    ],
    'bytes',
    { w: 8, x: 0 },
  ),
  graph(
    'CPU',
    'CPU time used per second, by instance (1 = one core).',
    [
      {
        expr: `sum by (instance) (rate(process_cpu_seconds_total{${sel}}[$__rate_interval]))`,
        legend: '{{instance}}',
      },
    ],
    'short',
    { w: 8, x: 8 },
  ),
  graph(
    'Uptime',
    'Seconds since each instance started: a drop is a restart.',
    [{ expr: `max by (instance) (process_uptime_seconds{${sel}})`, legend: '{{instance}}' }],
    's',
    { w: 8, x: 16 },
  ),
)
next(8)
panels.push(
  graph(
    'Event loop delay (p99)',
    "How long nothing else could run, by instance. The log line 'the event loop was blocked' names the request or job.",
    [
      {
        expr: `histogram_quantile(0.99, sum by (instance, le) (rate(temenos_event_loop_delay_seconds_bucket{${sel}}[$__rate_interval])))`,
        legend: '{{instance}}',
      },
    ],
    's',
    { w: 12, x: 0 },
  ),
  graph(
    'Event loop blocked',
    'Times a minute the loop was blocked for logger.blockedMs or longer, by instance.',
    [
      {
        expr: `sum by (instance) (rate(temenos_event_loop_blocked_total{${sel}}[$__rate_interval])) * 60`,
        legend: '{{instance}}',
      },
    ],
    'short',
    { w: 12, x: 12 },
  ),
)
next(8)

// collapsed: most services make no AI calls. Grafana keeps a collapsed row's panels inside it
const aiRow = row('AI')
aiRow.collapsed = true
panels.push(aiRow)
;(aiRow.panels as Panel[]).push(
  graph(
    'AI calls',
    'Calls to AI providers, by model and outcome (ai.generate, ai.stream).',
    [
      {
        expr: `sum by (model, outcome) (rate(temenos_ai_requests_total{${sel}}[$__rate_interval]))`,
        legend: '{{model}} {{outcome}}',
      },
    ],
    'ops',
    { w: 8, x: 0 },
    { stack: true },
  ),
  graph(
    'AI tokens',
    'Tokens used per second, by model and type.',
    [
      {
        expr: `sum by (model, type) (rate(temenos_ai_tokens_total{${sel}}[$__rate_interval]))`,
        legend: '{{model}} {{type}}',
      },
    ],
    'short',
    { w: 8, x: 8 },
    { stack: true },
  ),
  graph(
    'AI call time (p95)',
    '95th percentile of the time an AI call took, by model.',
    [
      {
        expr: `histogram_quantile(0.95, sum by (model, le) (rate(temenos_ai_request_duration_seconds_bucket{${sel}}[$__rate_interval])))`,
        legend: '{{model}}',
      },
    ],
    's',
    { w: 8, x: 16 },
  ),
)
next(8)

const variable = (name: string, label: string, query: string) => ({
  name,
  label,
  type: 'query',
  datasource: ds,
  definition: query,
  query: { query, refId: name },
  includeAll: true,
  multi: true,
  allValue: '.*',
  current: { selected: true, text: ['All'], value: ['$__all'] },
  refresh: 2,
  sort: 1,
})

const dashboard = {
  uid: 'temenos-service',
  title: 'Temenos JS service',
  description:
    'Requests, events and messages, process and AI metrics of a Temenos JS app or service (GET /metrics). Ships with temenos: node_modules/temenos/ops/grafana/temenos.json.',
  tags: ['temenos'],
  editable: true,
  graphTooltip: 1,
  schemaVersion: 39,
  version: 1,
  time: { from: 'now-6h', to: 'now' },
  refresh: '30s',
  templating: {
    list: [
      {
        name: 'datasource',
        label: 'Data source',
        type: 'datasource',
        query: 'prometheus',
        current: {},
        hide: 0,
      },
      variable('job', 'Service', 'label_values(http_requests_total, job)'),
      variable('instance', 'Instance', 'label_values(http_requests_total{job=~"$job"}, instance)'),
    ],
  },
  annotations: { list: [] },
  panels,
}

export const DASHBOARD_PATH = join(import.meta.dir, '..', 'ops', 'grafana', 'temenos.json')
export const dashboardJson = `${JSON.stringify(dashboard, null, 2)}\n`

if (import.meta.main) {
  writeFileSync(DASHBOARD_PATH, dashboardJson)
  // the repository's formatter keeps it as the lint gate wants it
  Bun.spawnSync(['bunx', 'biome', 'format', '--write', DASHBOARD_PATH], {
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  console.log(`wrote ${DASHBOARD_PATH} (${panels.length} panels)`)
}
