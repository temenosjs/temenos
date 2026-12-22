import { gunzipSync } from 'node:zlib'

type Value = boolean | string | number | Record<string, unknown>

export interface FakeFlag {
  /** What a match gets. Default `true`. */
  value?: Value
  /** What everyone else gets. Default `false`. */
  otherwise?: Value
  /** Default: everyone. */
  when?: { kind: string; attribute: string; is: string }
}

const encode = (event: string, data: unknown) =>
  new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

function flagOf(key: string, flag: FakeFlag, version = 1) {
  return {
    key,
    version,
    on: true,
    salt: 'salt',
    sel: '',
    targets: [],
    contextTargets: [],
    prerequisites: [],
    variations: [flag.value ?? true, flag.otherwise ?? false],
    offVariation: 1,
    fallthrough: { variation: flag.when ? 1 : 0 },
    rules: flag.when
      ? [
          {
            id: 'rule',
            variation: 0,
            clauses: [
              {
                contextKind: flag.when.kind,
                attribute: flag.when.attribute,
                op: 'in',
                values: [flag.when.is],
                negate: false,
              },
            ],
          },
        ]
      : [],
    trackEvents: false,
  }
}

interface Event {
  kind: string
  contextKeys?: Record<string, string>
  features?: Record<string, unknown>
}

/** A LaunchDarkly of our own (as a Relay Proxy is): the flag stream and the event endpoint. */
export function fakeLaunchDarkly(flags: Record<string, FakeFlag>) {
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const state = {
    status: 200,
    /** Accepts the connection and never sends the flags. */
    silent: false,
    keys: [] as (string | null)[],
    paths: [] as string[],
    events: [] as Event[],
  }
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      state.paths.push(pathname)
      state.keys.push(request.headers.get('authorization'))
      if (state.status !== 200) return new Response('no', { status: state.status })
      if (pathname === '/all') {
        let mine: ReadableStreamDefaultController<Uint8Array>
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              mine = controller
              streams.add(controller)
              const data = {
                flags: Object.fromEntries(Object.entries(flags).map(([k, f]) => [k, flagOf(k, f)])),
                segments: {},
              }
              controller.enqueue(
                state.silent
                  ? new TextEncoder().encode(':\n\n')
                  : encode('put', { path: '/', data }),
              )
            },
            cancel() {
              streams.delete(mine)
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        )
      }
      if (pathname === '/bulk') {
        const bytes = new Uint8Array(await request.arrayBuffer())
        const text =
          request.headers.get('content-encoding') === 'gzip'
            ? gunzipSync(bytes).toString()
            : new TextDecoder().decode(bytes)
        state.events.push(...(JSON.parse(text) as Event[]))
      }
      return new Response(null, { status: 202 })
    },
  })
  return Object.assign(state, {
    url: `http://localhost:${server.port}`,
    open: () => streams.size,
    /** Changes a flag, as saving it in the dashboard does. */
    change(key: string, flag: FakeFlag) {
      for (const stream of streams) {
        stream.enqueue(encode('patch', { path: `/flags/${key}`, data: flagOf(key, flag, 2) }))
      }
    },
    stop: () => server.stop(true),
  })
}

/** The flags `flagsContract` asks for. */
export const contractFlags: Record<string, FakeFlag> = {
  'contract-on': {},
  'contract-off': { value: false },
  'contract-limit': { value: 9 },
  'contract.theme': { value: 'dark' },
  'contract-member': { when: { kind: 'user', attribute: 'key', is: 'ada' } },
  'contract-tenant': { when: { kind: 'tenant', attribute: 'key', is: 'north' } },
  'contract-plan': { when: { kind: 'user', attribute: 'plan', is: 'pro' } },
}
