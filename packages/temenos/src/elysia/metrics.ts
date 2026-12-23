/**
 * Request metrics in Prometheus text format (version 0.0.4), kept in this process's memory.
 * Labels are the route pattern (never the raw path), so the number of series stays bounded.
 */

/** Seconds. Prometheus computes p95/p99 from these with `histogram_quantile`. */
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
/** Series kept per metric; a new label set past this is counted under `route="other"`. */
const MAX_SERIES = 1000

interface Histogram {
  counts: number[]
  sum: number
  count: number
}

const escapeLabel = (value: string) =>
  value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')
const labels = (pairs: [string, string][]) =>
  pairs.length ? `{${pairs.map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(',')}}` : ''

export interface Metrics {
  started(): void
  /** A request that is not recorded (the operations routes themselves). */
  ignored(): void
  finished(method: string, route: string, status: number, seconds: number): void
  render(): string
}

export function createMetrics(): Metrics {
  const requests = new Map<string, number>()
  const errors = new Map<string, number>()
  const durations = new Map<string, Histogram>()
  let inFlight = 0

  const key = (...parts: string[]) => parts.join('\u0000')
  /** The keys of a route's answers, so they are not put together again for every request. */
  const known = new Map<string, Map<string, { byStatus: string; byRoute: string }>>()
  const keysOf = (method: string, route: string, status: number) => {
    const answer = `${method} ${status}`
    const found = known.get(route)?.get(answer)
    if (found) return found
    let r = route
    if (!series(requests, key(method, r, String(status))) || !series(durations, key(method, r))) {
      r = 'other'
    }
    const keys = { byStatus: key(method, r, String(status)), byRoute: key(method, r) }
    // one counted under `other` is not kept: there is no end to those
    if (r === route) {
      const answers = known.get(route) ?? new Map()
      known.set(route, answers.set(answer, keys))
    }
    return keys
  }
  const series = <T>(map: Map<string, T>, k: string) => map.has(k) || map.size < MAX_SERIES

  return {
    started() {
      inFlight++
    },
    ignored() {
      inFlight = Math.max(0, inFlight - 1)
    },
    finished(method, route, status, seconds) {
      inFlight = Math.max(0, inFlight - 1)
      const { byStatus, byRoute } = keysOf(method, route, status)
      requests.set(byStatus, (requests.get(byStatus) ?? 0) + 1)
      if (status >= 500) errors.set(byRoute, (errors.get(byRoute) ?? 0) + 1)
      let h = durations.get(byRoute)
      if (!h) {
        h = { counts: BUCKETS.map(() => 0), sum: 0, count: 0 }
        durations.set(byRoute, h)
      }
      for (let i = BUCKETS.length - 1; i >= 0 && seconds <= (BUCKETS[i] as number); i--)
        h.counts[i] = (h.counts[i] as number) + 1
      h.sum += seconds
      h.count++
    },
    render() {
      const out: string[] = []
      const split = (k: string) => k.split('\u0000')

      out.push('# HELP http_requests_total Requests handled, by method, route and status.')
      out.push('# TYPE http_requests_total counter')
      for (const [k, n] of requests) {
        const [method = '', route = '', status = ''] = split(k)
        out.push(
          `http_requests_total${labels([
            ['method', method],
            ['route', route],
            ['status', status],
          ])} ${n}`,
        )
      }

      out.push(
        '# HELP http_request_errors_total Requests that ended in a server error (5xx), by method and route.',
      )
      out.push('# TYPE http_request_errors_total counter')
      for (const [k, n] of errors) {
        const [method = '', route = ''] = split(k)
        out.push(
          `http_request_errors_total${labels([
            ['method', method],
            ['route', route],
          ])} ${n}`,
        )
      }

      out.push(
        '# HELP http_request_duration_seconds Time to answer a request, by method and route.',
      )
      out.push('# TYPE http_request_duration_seconds histogram')
      for (const [k, h] of durations) {
        const [method = '', route = ''] = split(k)
        const base: [string, string][] = [
          ['method', method],
          ['route', route],
        ]
        BUCKETS.forEach((le, i) => {
          out.push(
            `http_request_duration_seconds_bucket${labels([...base, ['le', String(le)]])} ${h.counts[i]}`,
          )
        })
        out.push(
          `http_request_duration_seconds_bucket${labels([...base, ['le', '+Inf']])} ${h.count}`,
        )
        out.push(`http_request_duration_seconds_sum${labels(base)} ${h.sum}`)
        out.push(`http_request_duration_seconds_count${labels(base)} ${h.count}`)
      }

      out.push('# HELP http_requests_in_flight Requests being handled right now.')
      out.push('# TYPE http_requests_in_flight gauge')
      out.push(`http_requests_in_flight ${inFlight}`)

      const memory = process.memoryUsage()
      const cpu = process.cpuUsage()
      out.push('# HELP process_uptime_seconds Seconds since the process started.')
      out.push('# TYPE process_uptime_seconds gauge')
      out.push(`process_uptime_seconds ${process.uptime()}`)
      out.push('# HELP process_resident_memory_bytes Resident memory of the process.')
      out.push('# TYPE process_resident_memory_bytes gauge')
      out.push(`process_resident_memory_bytes ${memory.rss}`)
      out.push('# HELP process_heap_used_bytes JavaScript heap in use.')
      out.push('# TYPE process_heap_used_bytes gauge')
      out.push(`process_heap_used_bytes ${memory.heapUsed}`)
      out.push('# HELP process_cpu_seconds_total CPU time used, user and system.')
      out.push('# TYPE process_cpu_seconds_total counter')
      out.push(`process_cpu_seconds_total ${(cpu.user + cpu.system) / 1e6}`)
      return `${out.join('\n')}\n`
    },
  }
}
