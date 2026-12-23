import { AsyncLocalStorage } from 'node:async_hooks'
import { PostHog } from 'posthog-node'
import type { FlagContext, FlagsProvider, FlagValue } from 'temenos'

type Snapshot = Awaited<ReturnType<PostHog['evaluateFlags']>>

export interface PostHogFlagsSettings {
  projectToken: string
  host: string
  /** With it, definitions are loaded and flags are worked out in the process. */
  secretKey?: string
  tenantGroup: string
  refreshMs: number
  sendEvents: boolean
}

export interface PostHogFlags extends FlagsProvider {
  /** Connects. `false` when definitions were asked for and did not arrive in time. */
  start(timeoutMs: number): Promise<boolean>
  stop(): Promise<void>
}

/** People whose answers are remembered; the longest unrefreshed one leaves first. */
const MAX_PEOPLE = 5_000
/** After a failed request PostHog is left alone for this long, so an outage does not slow every request. */
const PAUSE_MS = 10_000

/** PostHog keys have no dots; Temenos JS names have no underscores, so no two names share a key. */
export const keyOf = (name: string): string => name.replaceAll('.', '_')

/** Who is asked about. Everyone without a login is one person, and no event is sent about them. */
function personOf(context: FlagContext, tenantGroup: string) {
  const { userId, tenantId, attributes } = context
  const id = userId ?? (tenantId === undefined ? 'anonymous' : `tenant:${tenantId}`)
  return {
    id,
    known: userId !== undefined,
    options: {
      ...(attributes && { personProperties: attributes }),
      ...(tenantId !== undefined && {
        groups: { [tenantGroup]: tenantId },
        ...(attributes && { groupProperties: { [tenantGroup]: attributes } }),
      }),
    },
    cacheKey: JSON.stringify([id, tenantId, attributes]),
  }
}

/** The value in the type of the flag. A wrong one is returned as it is: Temenos JS logs it and uses the default. */
function answerOf(
  snapshot: Snapshot,
  key: string,
  fallback: FlagValue,
  known: boolean,
): FlagValue | undefined {
  // asking for a flag that is not there would send an event about it
  if (!snapshot.keys.includes(key)) return undefined
  const value = snapshot.getFlag(key, known ? {} : { sendFeatureFlagEvents: false })
  if (value === undefined) return undefined
  if (typeof fallback === 'boolean') return value !== false
  // not in the rollout: the value is the declared default
  if (value === false) return undefined
  const payload = snapshot.getFlagPayload(key)
  if (typeof fallback === 'number') {
    for (const candidate of [payload, value]) {
      if (typeof candidate === 'number') return candidate
      if (typeof candidate === 'string' && candidate.trim() !== '') {
        const number = Number(candidate)
        if (Number.isFinite(number)) return number
      }
    }
    return value
  }
  return typeof value !== 'string' && typeof payload === 'string' ? payload : value
}

/** The provider behind `posthog()`. */
export function posthogFlags(settings: PostHogFlagsSettings): PostHogFlags {
  let client: PostHog | undefined
  const people = new Map<string, { at: number; snapshot: Snapshot }>()
  const asking = new Map<string, Promise<Snapshot>>()
  let pausedUntil = 0
  // The SDK answers a failed request with an empty snapshot; the transport knows the difference.
  const request = new AsyncLocalStorage<{ answered: boolean }>()

  const connect = () =>
    new PostHog(settings.projectToken, {
      host: settings.host,
      ...(settings.secretKey && { secretKey: settings.secretKey }),
      featureFlagsPollingInterval: settings.refreshMs,
      sendFeatureFlagEvent: settings.sendEvents,
      featureFlagsRequestMaxRetries: 0,
      fetch: async (url, options) => {
        const response = await fetch(url, options as RequestInit)
        const call = request.getStore()
        if (call && response.ok && new URL(url).pathname.endsWith('/flags/')) call.answered = true
        return response
      },
    })

  /** Every flag of one person, from PostHog: one request, remembered for `refreshMs`. */
  function ask(
    posthog: PostHog,
    person: ReturnType<typeof personOf>,
  ): Promise<Snapshot> | Snapshot {
    const { cacheKey } = person
    const last = people.get(cacheKey)
    if (last && Date.now() - last.at < settings.refreshMs) return last.snapshot
    const running = asking.get(cacheKey)
    if (running) return running

    const failed = (): Snapshot => {
      if (last) return last.snapshot
      throw new Error(`PostHog did not answer at ${settings.host}`)
    }
    if (Date.now() < pausedUntil) return failed()

    const call = { answered: false }
    const asked = request
      .run(call, () => posthog.evaluateFlags(person.id, person.options))
      .then((snapshot) => {
        if (!call.answered) {
          pausedUntil = Date.now() + PAUSE_MS
          return failed()
        }
        people.delete(cacheKey)
        people.set(cacheKey, { at: Date.now(), snapshot })
        if (people.size > MAX_PEOPLE) people.delete(people.keys().next().value as string)
        return snapshot
      })
      .finally(() => asking.delete(cacheKey))
    asking.set(cacheKey, asked)
    return asked
  }

  return {
    async evaluate(name, context, fallback) {
      if (!client) throw new Error('PostHog is not started')
      const key = keyOf(name)
      const person = personOf(context, settings.tenantGroup)
      if (settings.secretKey && client.isLocalEvaluationReady()) {
        const local = await client.evaluateFlags(person.id, {
          ...person.options,
          flagKeys: [key],
          onlyEvaluateLocally: true,
        })
        // a flag PostHog does not have costs nothing; one that needs PostHog's own data is asked for
        if (!(key in local.unresolvedFlags)) return answerOf(local, key, fallback, person.known)
      }
      return answerOf(await ask(client, person), key, fallback, person.known)
    },
    async start(timeoutMs) {
      client = connect()
      return settings.secretKey ? client.waitForLocalEvaluationReady(timeoutMs) : true
    },
    async stop() {
      const stopping = client
      client = undefined
      people.clear()
      await stopping?.shutdown(2_000)
    },
  }
}
