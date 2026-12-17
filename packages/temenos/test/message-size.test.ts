// ADR-129: a message larger than service.maxMessageSize is refused when it is emitted, not left in the
// outbox for a broker that refuses it on every try.
import { describe, expect, it } from 'bun:test'
import { Broker, createApp, emit, event, routes, t } from '../src'
import { getAppConfig } from '../src/app/config'
import { memoryBroker, testApp } from '../src/testing'

const FineNoted = event('size-test.fine-noted', t.Object({ note: t.String() }), { version: 1 })

function app(maxMessageSize?: number | `${number}kb`) {
  const broker = memoryBroker()
  const created = createApp({
    service: { name: 'fines', ...(maxMessageSize === undefined ? {} : { maxMessageSize }) },
    logger: { level: 'silent' },
  }).use(
    routes('/fines', { public: true }).post(
      '/',
      ({ body }) => {
        emit(FineNoted, { note: body.note })
        return 'ok'
      },
      { body: t.Object({ note: t.String() }) },
    ),
  )
  const server = testApp(created, { overrides: [[Broker, broker]] })
  const post = (note: string) =>
    created.handle(
      new Request('http://localhost/fines', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ note }),
      }),
    )
  return { server, broker, post }
}

describe('service.maxMessageSize (ADR-129)', () => {
  it('defaults to 1 MB and reads sizes', () => {
    expect(getAppConfig(createApp()).service.maxMessageSize).toBe(1024 ** 2)
    expect(
      getAppConfig(createApp({ service: { name: 'fines', maxMessageSize: '2kb' } })).service
        .maxMessageSize,
    ).toBe(2048)
    expect(() =>
      createApp({ service: { name: 'fines', maxMessageSize: 'lots' as never } }),
    ).toThrow('maxMessageSize')
  })

  it('publishes a message under the limit and refuses one over it, at emit', async () => {
    const { server, broker, post } = app('2kb')
    const ok = await post('x'.repeat(500))
    expect(ok.status).toBe(201)
    const big = await post('é'.repeat(1000))
    expect(big.status).toBe(500)
    await server.events.flush()
    expect(broker.published().map((m) => (m.payload as { note: string }).note.length)).toEqual([
      500,
    ])
    await server.stop()
  })
})
