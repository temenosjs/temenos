// ADR-129: the Grafana dashboard and Prometheus alert rules that ship in the package stay in step
// with the metrics GET /metrics serves.
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DASHBOARD_PATH, dashboardJson } from '../scripts/build-dashboard'

const root = join(import.meta.dir, '..')
const alerts = readFileSync(join(root, 'ops/prometheus/temenos-alerts.yml'), 'utf8')
const dashboard = readFileSync(DASHBOARD_PATH, 'utf8')

/** Every source file of the package, as one text: where each metric's name is written. */
function sources(dir = join(root, 'src')): string {
  let text = ''
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) text += sources(path)
    else if (name.endsWith('.ts')) text += readFileSync(path, 'utf8')
  }
  return text
}

const metricNames = (text: string) =>
  new Set(
    [...text.matchAll(/\b((?:http|process|temenos)_[a-z_]+)/g)]
      .map((m) => (m[1] as string).replace(/_(bucket|count|sum)$/, ''))
      // a Grafana panel id or uid is not a metric
      .filter((name) => name !== 'temenos_service'),
  )

describe('ops files (ADR-129)', () => {
  it('the dashboard is the one scripts/build-dashboard.ts writes', () => {
    expect(JSON.parse(dashboard)).toEqual(JSON.parse(dashboardJson))
  })

  it('every metric the dashboard and the alerts read is served', () => {
    const code = sources()
    const missing = [...metricNames(dashboard), ...metricNames(alerts)].filter(
      (name) => !code.includes(name),
    )
    expect(missing).toEqual([])
  })

  it('the package ships them', () => {
    const files = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).files as string[]
    expect(files).toContain('ops')
  })
})
