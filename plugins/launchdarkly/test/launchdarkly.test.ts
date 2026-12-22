import { afterEach, describe, expect, it } from 'bun:test'
import { createApp, defineFlag, Flags, type FlagsProvider, flags, routes } from 'temenos'
import { memoryFlags, testApp } from 'temenos/testing'
import { flagsContract, startProvider } from 'temenos/testing/contracts'
import { type LaunchDarklyOptions, launchdarkly } from '../src'
import { contextOf } from '../src/context'
import { contractFlags, type FakeFlag, fakeLaunchDarkly } from './fake-launchdarkly'

/** `defineEnv` reads the environment when `launchdarkly()` is called. */
function withKey<T>(key: string | undefined, build: () => T): T {
  const before = process.env.LAUNCHDARKLY_SDK_KEY
  if (key === undefined) delete process.env.LAUNCHDARKLY_SDK_KEY
  else process.env.LAUNCHDARKLY_SDK_KEY = key
  try {
    return build()
  } finally {
    if (before === undefined) delete process.env.LAUNCHDARKLY_SDK_KEY
    else process.env.LAUNCHDARKLY_SDK_KEY = before
  }
}

const stops: (() => unknown)[] = []
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop()
})

async function start(
  rules: Record<string, FakeFlag>,
  options: LaunchDarklyOptions = {},
  prepare?: (server: ReturnType<typeof fakeLaunchDarkly>) => void,
) {
  const server = fakeLaunchDarkly(rules)
  prepare?.(server)
  stops.push(server.stop)
  const plugin = withKey('sdk-test', () => launchdarkly({ relayUrl: server.url, ...options }))
  const { provider, stop } = await startProvider(plugin, Flags)
  let stopped: Promise<void> | undefined
  const end = () => {
    stopped ??= stop()
    return stopped
  }
  stops.push(end)
  return { server, provider: provider as FlagsProvider, stop: end }
}

flagsContract('@temenosjs/launchdarkly', async () => {
  const server = fakeLaunchDarkly(contractFlags)
  const plugin = withKey('sdk-test', () => launchdarkly({ relayUrl: `${server.url}/` }))
  const { provider, stop } = await startProvider(plugin, Flags)
  return {
    provider,
    stop: async () => {
      await stop()
      server.stop()
    },
  }
})

describe('launchdarkly', () => {
  it('connects once with the SDK key and asks nothing per flag', async () => {
    const { server, provider } = await start(contractFlags, { sendEvents: false })
    for (const userId of ['ada', 'bob', 'cleo']) {
      await provider.evaluate('contract-on', { userId }, false)
    }
    expect(server.paths).toEqual(['/all'])
    expect(server.keys).toEqual(['sdk-test'])
  })

  it('sees a change as soon as it is streamed', async () => {
    const { server, provider } = await start(contractFlags)
    expect(await provider.evaluate('contract-on', {}, false)).toBe(true)
    server.change('contract-on', { value: false })
    await Bun.sleep(100)
    expect(await provider.evaluate('contract-on', {}, false)).toBe(false)
  })

  it('starts with the defaults when the flags do not arrive in time', async () => {
    const { provider } = await start(contractFlags, { startTimeoutSeconds: 0.2 }, (server) => {
      server.silent = true
    })
    expect(await provider.evaluate('contract-on', { userId: 'ada' }, false)).toBe(false)
    expect(await provider.evaluate('contract-limit', { userId: 'ada' }, 5)).toBe(5)
  })

  it('starts with the defaults when the key is refused', async () => {
    const { provider } = await start(contractFlags, { startTimeoutSeconds: 0.2 }, (server) => {
      server.status = 401
    })
    expect(await provider.evaluate('contract-on', { userId: 'ada' }, false)).toBe(false)
  })

  it('sends the waiting events and closes the stream when the app stops', async () => {
    const { server, provider, stop } = await start(contractFlags)
    await provider.evaluate('contract-on', { userId: 'ada', tenantId: 'north' }, false)
    expect(server.open()).toBe(1)
    await stop()
    const summary = server.events.find((e) => e.kind === 'summary')
    expect(Object.keys(summary?.features ?? {})).toEqual(['contract-on'])
    await Bun.sleep(50)
    expect(server.open()).toBe(0)
  })

  it('sends no events with sendEvents: false', async () => {
    const { server, provider, stop } = await start(contractFlags, { sendEvents: false })
    await provider.evaluate('contract-on', { userId: 'ada' }, false)
    await stop()
    expect(server.events).toEqual([])
  })

  it('refuses a tenant kind LaunchDarkly keeps for itself', () => {
    for (const tenantKind of ['user', 'kind', 'multi', 'a b']) {
      expect(() => withKey('sdk-test', () => launchdarkly({ tenantKind }))).toThrow('tenantKind')
    }
  })
})

describe('contextOf', () => {
  it('is the user, and the tenant beside it', () => {
    expect(contextOf({ userId: 'ada' }, 'tenant')).toEqual({ kind: 'user', key: 'ada' })
    expect(
      contextOf({ userId: 'ada', tenantId: 'north', attributes: { plan: 'pro' } }, 'company'),
    ).toEqual({
      kind: 'multi',
      user: { key: 'ada', plan: 'pro' },
      company: { key: 'north', plan: 'pro' },
    })
  })
  it('is one anonymous user when nobody is logged in', () => {
    expect(contextOf({}, 'tenant')).toEqual({ kind: 'user', key: 'anonymous', anonymous: true })
    expect(contextOf({ tenantId: 'north' }, 'tenant')).toEqual({
      kind: 'multi',
      user: { key: 'tenant:north', anonymous: true },
      tenant: { key: 'north' },
    })
  })
  it('does not let attributes change who is asked about', () => {
    const attributes = { key: 'eve', kind: 'org', anonymous: true, plan: 'pro' }
    expect(contextOf({ userId: 'ada', attributes }, 'tenant')).toEqual({
      kind: 'user',
      key: 'ada',
      plan: 'pro',
    })
    expect(contextOf({ userId: 'ada', tenantId: 'north', attributes }, 'tenant')).toEqual({
      kind: 'multi',
      user: { key: 'ada', plan: 'pro' },
      tenant: { key: 'north', plan: 'pro' },
    })
  })
})

describe('in an app', () => {
  const rules = defineFlag('contract-member', { default: false })
  const appWith = (plugin: ReturnType<typeof launchdarkly>) =>
    createApp({ logger: { level: 'silent' } })
      .use(plugin)
      .use(routes('/fines').get('/', async () => ({ on: await flags.enabled(rules) })))

  it('asks about the logged-in user', async () => {
    const server = fakeLaunchDarkly(contractFlags)
    stops.push(server.stop)
    const t = await testApp(
      appWith(withKey('sdk-test', () => launchdarkly({ relayUrl: server.url }))),
    )
    stops.push(() => t.stop())
    expect((await t.as('ada').fines.get()).data).toEqual({ on: true })
    expect((await t.as('bob').fines.get()).data).toEqual({ on: false })
  })

  it('with no SDK key reads FLAG_ variables; memoryFlags keeps LaunchDarkly out of tests', async () => {
    process.env.FLAG_CONTRACT_MEMBER = 'true'
    try {
      const t = await testApp(appWith(withKey(undefined, () => launchdarkly())))
      expect((await t.as('bob').fines.get()).data).toEqual({ on: true })
      await t.stop()
    } finally {
      delete process.env.FLAG_CONTRACT_MEMBER
    }
    const server = fakeLaunchDarkly(contractFlags)
    stops.push(server.stop)
    const replaced = await testApp(
      appWith(withKey('sdk-test', () => launchdarkly({ relayUrl: server.url }))),
      { overrides: [[Flags, memoryFlags({ 'contract-member': true })]] },
    )
    stops.push(() => replaced.stop())
    expect((await replaced.as('bob').fines.get()).data).toEqual({ on: true })
    expect(server.paths).toEqual([])
  })
})
