import { describe, expect, it } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context } from '@opentelemetry/api'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { tracingProvider } from '../src/provider'

// ADR-101: a consumer handles each message in span(name, { kind: 'consumer', headers }, fn)
function setup() {
  const exporter = new InMemorySpanExporter()
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
  const storage = new AsyncLocalStorage<Context>()
  return { exporter, tracing: tracingProvider(provider.getTracer('test'), storage) }
}
const tp = (trace: string, span: string) => new Headers({ traceparent: `00-${trace}-${span}-01` })

describe('span() with a message', () => {
  it("continues the trace in the message's headers, not the current one", async () => {
    const { exporter, tracing } = setup()
    await tracing.span('outer', {}, async () => {
      await tracing.span(
        'process loans.loan-created',
        { kind: 'consumer', headers: tp('a'.repeat(32), '1'.repeat(16)) },
        async () => {
          expect(tracing.active()?.traceId).toBe('a'.repeat(32))
        },
      )
    })
    const span = exporter.getFinishedSpans().find((s) => s.name === 'process loans.loan-created')
    expect(span?.spanContext().traceId).toBe('a'.repeat(32))
    expect(span?.parentSpanContext?.spanId).toBe('1'.repeat(16))
    expect(span?.kind).toBe(4) // CONSUMER
  })

  it('nothing leaks from one message to the next, or after the loop', async () => {
    const { tracing } = setup()
    const seen: (string | undefined)[] = []
    for (const trace of ['a', 'b', 'c']) {
      seen.push(tracing.active()?.traceId)
      await tracing.span(
        'msg',
        { kind: 'consumer', headers: tp(trace.repeat(32), '2'.repeat(16)) },
        async () => {
          await Bun.sleep(1)
        },
      )
    }
    expect(seen).toEqual([undefined, undefined, undefined])
    expect(tracing.active()).toBeUndefined()
  })

  it('headers without a traceparent start a new trace', async () => {
    const { exporter, tracing } = setup()
    await tracing.span('outer', {}, () =>
      tracing.span('msg', { kind: 'consumer', headers: new Headers() }, () => undefined),
    )
    const [msg, outer] = exporter.getFinishedSpans()
    expect(msg?.parentSpanContext).toBeUndefined()
    expect(msg?.spanContext().traceId).not.toBe(outer?.spanContext().traceId)
  })
})
