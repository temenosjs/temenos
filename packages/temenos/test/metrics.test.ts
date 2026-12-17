import { beforeEach, describe, expect, it } from 'bun:test'
import { createApp, metrics, routes } from '../src'
import { resetMetrics } from '../src/testing'

const app = () =>
  createApp({ logger: { level: 'silent' }, ops: { metrics: true }, security: { rateLimit: false } })
const scrape = async (a: { handle(request: Request): Response | Promise<Response> }) =>
  (await a.handle(new Request('http://localhost/metrics'))).text()

const loansOpened = metrics.counter('library_loans_opened_total', {
  help: 'Loans opened, by plan',
  labels: ['plan'],
})
const onLoan = metrics.gauge('library_books_on_loan', { help: 'Books out right now' })
const fineSeconds = metrics.histogram('library_fine_seconds', {
  help: 'Time to work out a fine',
  labels: ['kind'],
  buckets: [0.1, 1],
})

beforeEach(() => resetMetrics())

describe('metrics', () => {
  it('serves counters, gauges and histograms on /metrics in Prometheus format', async () => {
    const a = app().use(
      routes('/loans', { public: true }).post('/', async () => {
        loansOpened.inc({ plan: 'basic' })
        loansOpened.inc({ plan: 'gold' }, 2)
        onLoan.inc()
        onLoan.inc()
        onLoan.dec()
        fineSeconds.observe(0.05, { kind: 'late' })
        fineSeconds.observe(0.5, { kind: 'late' })
        return 'ok'
      }),
    )
    await a.handle(new Request('http://localhost/loans', { method: 'POST' }))
    const body = await scrape(a)
    expect(body).toContain('# HELP library_loans_opened_total Loans opened, by plan')
    expect(body).toContain('# TYPE library_loans_opened_total counter')
    expect(body).toContain('library_loans_opened_total{plan="basic"} 1')
    expect(body).toContain('library_loans_opened_total{plan="gold"} 2')
    expect(body).toContain('# TYPE library_books_on_loan gauge')
    expect(body).toContain('library_books_on_loan 1')
    expect(body).toContain('library_fine_seconds_bucket{kind="late",le="0.1"} 1')
    expect(body).toContain('library_fine_seconds_bucket{kind="late",le="1"} 2')
    expect(body).toContain('library_fine_seconds_bucket{kind="late",le="+Inf"} 2')
    expect(body).toContain('library_fine_seconds_sum{kind="late"} 0.55')
    expect(body).toContain('library_fine_seconds_count{kind="late"} 2')
    // the built-in figures are still there
    expect(body).toContain('http_requests_in_flight')
  })

  it('shows a metric without labels at 0 before it is used', async () => {
    const body = await scrape(app())
    expect(body).toContain('library_books_on_loan 0')
    expect(body).not.toContain('library_loans_opened_total{')
  })

  it('times a function, also when it throws', async () => {
    await fineSeconds.time({ kind: 'lost' }, async () => Bun.sleep(5))
    await expect(
      fineSeconds.time({ kind: 'lost' }, () => {
        throw new Error('no')
      }),
    ).rejects.toThrow('no')
    expect(await scrape(app())).toContain('library_fine_seconds_count{kind="lost"} 2')
  })

  it('escapes label values', async () => {
    loansOpened.inc({ plan: 'a "quoted"\nplan' })
    expect(await scrape(app())).toContain(
      'library_loans_opened_total{plan="a \\"quoted\\"\\nplan"} 1',
    )
  })

  it('returns the same metric when defined again the same way', () => {
    const again = metrics.counter('library_loans_opened_total', {
      help: 'Loans opened, by plan',
      labels: ['plan'],
    })
    again.inc({ plan: 'x' })
    expect(again.name).toBe(loansOpened.name)
  })

  it('refuses bad definitions and bad use with a clear message', () => {
    expect(() => metrics.counter('loans_opened', { help: 'x' })).toThrow('ends in _total')
    expect(() => metrics.gauge('http_custom', { help: 'x' })).toThrow("framework's own")
    expect(() => metrics.gauge('1bad', { help: 'x' })).toThrow('letters, digits')
    expect(() => metrics.gauge('library_x', { help: '' })).toThrow('help text')
    expect(() => metrics.gauge('library_y', { help: 'y', labels: ['le'] })).toThrow('label name')
    expect(() => metrics.gauge('library_loans_opened_total', { help: 'z' })).toThrow(
      'already defined',
    )
    expect(() => metrics.histogram('library_h', { help: 'h', buckets: [1, 0.5] })).toThrow(
      'ascending',
    )
    // biome-ignore lint/suspicious/noExplicitAny: wrong use on purpose
    expect(() => (loansOpened as any).inc({})).toThrow("label 'plan' needs a value")
    // biome-ignore lint/suspicious/noExplicitAny: wrong use on purpose
    expect(() => (loansOpened as any).inc({ plan: 'a', other: 'b' })).toThrow("no label 'other'")
    expect(() => loansOpened.inc({ plan: 'a' }, -1)).toThrow('only goes up')
  })

  it('keeps at most 1000 label sets per metric', async () => {
    const many = metrics.counter('library_many_total', { help: 'many', labels: ['id'] })
    for (let i = 0; i < 1005; i++) many.inc({ id: i })
    const lines = (await scrape(app()))
      .split('\n')
      .filter((l) => l.startsWith('library_many_total{'))
    expect(lines.length).toBe(1000)
  })
})
