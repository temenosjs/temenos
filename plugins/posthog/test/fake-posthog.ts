import { gunzipSync } from 'node:zlib'

interface Condition {
  properties?: { key: string; value: string }[]
  /** The condition reads the tenant's group instead of the person. */
  group?: boolean
  rollout?: number
}

export interface FakeFlag {
  key: string
  active?: boolean
  conditions: Condition[]
  /** Everyone in the rollout gets this variant. */
  variant?: string
  /** The JSON payload, by variant or `'true'`. */
  payload?: string
  /** Needs PostHog's own data, so it cannot be worked out in the process. */
  remoteOnly?: boolean
}

interface FlagsRequest {
  distinct_id: string
  person_properties: Record<string, unknown>
  groups: Record<string, string>
  group_properties: Record<string, Record<string, unknown>>
}

/** A PostHog of our own: `/flags`, flag definitions and event capture, on a real port. */
export function fakePosthog(flags: FakeFlag[], { group = 'tenant' } = {}) {
  const state = {
    flags,
    down: false,
    requests: [] as FlagsRequest[],
    definitions: 0,
    events: [] as { event: string; distinct_id: string; properties: Record<string, unknown> }[],
    auth: [] as (string | null)[],
  }

  const matches = (condition: Condition, asked: FlagsRequest) => {
    if (condition.rollout === 0) return false
    const values: Record<string, unknown> | undefined = condition.group
      ? asked.groups[group] === undefined
        ? undefined
        : { $group_key: asked.groups[group], ...asked.group_properties[group] }
      : { distinct_id: asked.distinct_id, ...asked.person_properties }
    return (
      values !== undefined &&
      (condition.properties ?? []).every((property) => values[property.key] === property.value)
    )
  }

  const definition = (flag: FakeFlag, id: number) => ({
    id: id + 1,
    key: flag.key,
    name: flag.key,
    active: flag.active ?? true,
    ensure_experience_continuity: flag.remoteOnly ?? false,
    filters: {
      groups: flag.conditions.map((condition) => ({
        properties: (condition.properties ?? []).map((property) => ({
          key: property.key,
          value: [property.value],
          operator: 'exact',
          type: condition.group ? 'group' : 'person',
          ...(condition.group && { group_type_index: 0 }),
        })),
        rollout_percentage: condition.rollout ?? 100,
        aggregation_group_type_index: condition.group ? 0 : null,
      })),
      ...(flag.variant && {
        multivariate: { variants: [{ key: flag.variant, rollout_percentage: 100 }] },
      }),
      ...(flag.payload && { payloads: { [flag.variant ?? 'true']: flag.payload } }),
    },
  })

  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (state.down) return new Response('down', { status: 503 })
      if (pathname === '/flags/') {
        const asked = (await request.json()) as FlagsRequest
        state.requests.push(asked)
        const answers = state.flags
          .filter((flag) => flag.active !== false)
          .map((flag, id) => {
            const enabled = flag.conditions.some((condition) => matches(condition, asked))
            return [
              flag.key,
              {
                key: flag.key,
                enabled,
                ...(enabled && flag.variant && { variant: flag.variant }),
                reason: { code: 'condition_match', description: 'Matched', condition_index: 0 },
                metadata: {
                  id: id + 1,
                  version: 1,
                  ...(enabled && flag.payload && { payload: flag.payload }),
                },
              },
            ]
          })
        return Response.json({
          flags: Object.fromEntries(answers),
          errorsWhileComputingFlags: false,
          requestId: crypto.randomUUID(),
        })
      }
      if (pathname.startsWith('/flags/definitions')) {
        state.definitions++
        state.auth.push(request.headers.get('authorization'))
        return Response.json({
          flags: state.flags.map(definition),
          group_type_mapping: { '0': group },
          cohorts: {},
        })
      }
      const bytes = new Uint8Array(await request.arrayBuffer())
      const text =
        request.headers.get('content-encoding') === 'gzip'
          ? gunzipSync(bytes).toString()
          : new TextDecoder().decode(bytes)
      if (text) state.events.push(...((JSON.parse(text) as { batch?: never[] }).batch ?? []))
      return Response.json({ results: {} })
    },
  })
  return Object.assign(state, {
    url: `http://localhost:${server.port}`,
    stop: () => server.stop(true),
  })
}

/** The flags `flagsContract` asks for. */
export const contractFlags: FakeFlag[] = [
  { key: 'contract-on', conditions: [{}] },
  { key: 'contract-off', conditions: [{ rollout: 0 }] },
  { key: 'contract-limit', conditions: [{}], payload: '9' },
  { key: 'contract_theme', conditions: [{}], variant: 'dark' },
  { key: 'contract-member', conditions: [{ properties: [{ key: 'distinct_id', value: 'ada' }] }] },
  {
    key: 'contract-tenant',
    conditions: [{ group: true, properties: [{ key: '$group_key', value: 'north' }] }],
  },
  { key: 'contract-plan', conditions: [{ properties: [{ key: 'plan', value: 'pro' }] }] },
]
