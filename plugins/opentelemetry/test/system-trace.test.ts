// MICROSERVICES §9, M5 exit: one trace covers caller → loans → broker → notifications.
import { expect, it } from 'bun:test'
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace'
import { Broker, createApp, emit, event, on, routes, t } from 'temenos'
import { memoryBroker, testApp } from 'temenos/testing'
import { opentelemetry } from '../src'

const LoanOpened = event('loans.loan-opened', t.Object({ loanId: t.String() }), { version: 1 })
const traceparent = `00-${'d'.repeat(32)}-${'e'.repeat(16)}-01`

it('a message continues the trace of the request that emitted it, in another service', async () => {
  const broker = memoryBroker()
  const loansSpans = new InMemorySpanExporter()
  const notificationSpans = new InMemorySpanExporter()
  const handled: string[] = []
  const loans = testApp(
    createApp({ service: { name: 'loans' }, logger: { level: 'silent' } })
      .use(opentelemetry({ exporter: loansSpans, serviceName: 'loans', trustIncomingTrace: true }))
      .use(
        routes('/loans', { public: true }).post('/', () => {
          emit(LoanOpened, { loanId: 'l-1' })
          return 'ok'
        }),
      ),
    { overrides: [[Broker, broker]] },
  )
  const notifications = testApp(
    createApp({ service: { name: 'notifications' }, logger: { level: 'silent' } })
      .use(opentelemetry({ exporter: notificationSpans, serviceName: 'notifications' }))
      .use(
        on(LoanOpened, async function sendLoanNotice({ loanId }) {
          handled.push(loanId)
        }),
      ),
    { overrides: [[Broker, broker]] },
  )
  try {
    await notifications.ready()
    await loans.request('/loans', { method: 'POST', headers: { traceparent } })
    for (let i = 0; i < 3; i++) {
      await loans.events.flush()
      await broker.settle()
      await notifications.events.flush()
    }
    expect(handled).toEqual(['l-1'])
    const request = loansSpans.getFinishedSpans().find((s) => s.name.startsWith('POST /loans'))
    const consumer = notificationSpans
      .getFinishedSpans()
      .find((s) => s.name === 'consume loans.loan-opened.v1')
    expect(request?.spanContext().traceId).toBe('d'.repeat(32))
    expect(consumer?.spanContext().traceId).toBe('d'.repeat(32))
    // the consumer hangs under the request that emitted the event
    expect(consumer?.parentSpanContext?.spanId).toBe(request?.spanContext().spanId)
    expect(consumer?.attributes).toMatchObject({
      'messaging.destination': 'loans.loan-opened.v1',
      'messaging.consumer': 'sendLoanNotice',
    })
  } finally {
    await loans.stop()
    await notifications.stop()
  }
})
