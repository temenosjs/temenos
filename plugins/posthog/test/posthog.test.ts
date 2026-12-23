import { afterEach, describe, expect, it } from 'bun:test'
import { createApp, defineFlag, Flags, type FlagsProvider, flags, routes } from 'temenos'
import { memoryFlags, testApp } from 'temenos/testing'
import { flagsContract, startProvider } from 'temenos/testing/contracts'
import { type PostHogOptions, posthog } from '../src'
import { keyOf } from '../src/provider'
import { contractFlags, type FakeFlag, fakePosthog } from './fake-posthog'

const TOKEN = 'phc_test'
const ENV = ['POSTHOG_PROJECT_TOKEN', 'POSTHOG_SECRET_KEY', 'POSTHOG_HOST'] as const

/** `defineEnv` reads the environment when `posthog()` is called. */
function withEnv<T>(values: Partial<Record<(typeof ENV)[number], string>>, build: () => T): T {
  const before = ENV.map((name) => [name, process.env[name]] as const)
  for (const name of ENV) delete process.env[name]
  Object.assign(process.env, values)
  try {
    return build()
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

const stops: (() => unknown)[] = []
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop()
})

async function start(
  rules: FakeFlag[],
  {
    secret = false,
    down = false,
    ...options
  }: PostHogOptions & { secret?: boolean; down?: boolean } = {},
) {
  const server = fakePosthog(rules)
  server.down = down
  stops.push(server.stop)
  const plugin = withEnv(
    {
      POSTHOG_PROJECT_TOKEN: TOKEN,
      POSTHOG_HOST: server.url,
      ...(secret && { POSTHOG_SECRET_KEY: 'phs_test' }),
    },
    () => posthog(options),
  )
  const { provider, stop } = await startProvider(plugin, Flags)
  let stopped: Promise<void> | undefined
  const end = () => {
    stopped ??= stop()
    return stopped
  }
  stops.push(end)
  return { server, provider: provider as FlagsProvider, stop: end }
}

for (const [mode, secret] of [
  ['one request per person', undefined],
  ['definitions in the process', 'phs_test'],
] as const) {
  flagsContract(`@temenosjs/posthog, ${mode}`, async () => {
    const server = fakePosthog(contractFlags)
    const plugin = withEnv(
      {
        POSTHOG_PROJECT_TOKEN: TOKEN,
        POSTHOG_HOST: server.url,
        ...(secret && { POSTHOG_SECRET_KEY: secret }),
      },
      () => posthog(),
    )
    const { provider, stop } = await startProvider(plugin, Flags)
    return {
      provider,
      stop: async () => {
        await stop()
        server.stop()
      },
    }
  })
}

describe('posthog without a secret key', () => {
  it('asks once per person for every flag, and again after refreshSeconds', async () => {
    const { server, provider } = await start(contractFlags, { refreshSeconds: 1 })
    await Promise.all([
      provider.evaluate('contract-on', { userId: 'ada' }, false),
      provider.evaluate('contract-limit', { userId: 'ada' }, 5),
    ])
    await provider.evaluate('contract-missing', { userId: 'ada' }, false)
    expect(server.requests).toHaveLength(1)
    await provider.evaluate('contract-on', { userId: 'bob' }, false)
    expect(server.requests).toHaveLength(2)
    server.flags = [{ key: 'contract-on', conditions: [{ rollout: 0 }] }]
    await Bun.sleep(1100)
    expect(await provider.evaluate('contract-on', { userId: 'ada' }, false)).toBe(false)
    expect(server.requests).toHaveLength(3)
  })

  it('sends the user, the tenant as a group and the attributes as properties of both', async () => {
    const { server, provider } = await start(contractFlags, { tenantGroup: 'company' })
    await provider.evaluate(
      'contract-on',
      { userId: 'ada', tenantId: 'north', attributes: { plan: 'pro' } },
      false,
    )
    expect(server.requests[0]).toMatchObject({
      distinct_id: 'ada',
      groups: { company: 'north' },
      person_properties: { plan: 'pro' },
      group_properties: { company: { plan: 'pro' } },
    })
  })

  it('uses the last known answer during an outage, and stops asking for a while', async () => {
    const { server, provider } = await start(contractFlags, { refreshSeconds: 1 })
    expect(await provider.evaluate('contract-on', { userId: 'ada' }, false)).toBe(true)
    server.down = true
    await Bun.sleep(1100)
    expect(await provider.evaluate('contract-on', { userId: 'ada' }, false)).toBe(true)
    // nothing is known about bob: Temenos turns the error into the default
    await expect(
      (async () => provider.evaluate('contract-on', { userId: 'bob' }, false))(),
    ).rejects.toThrow('PostHog did not answer')
    server.down = false
    await expect(
      (async () => provider.evaluate('contract-on', { userId: 'bob' }, false))(),
    ).rejects.toThrow('PostHog did not answer')
    expect(server.requests).toHaveLength(1)
  })
})

describe('posthog with a secret key', () => {
  it('works flags out in the process: no request per person, none for an unknown flag', async () => {
    const { server, provider } = await start(contractFlags, { secret: true })
    for (const userId of ['ada', 'bob', 'cleo']) {
      expect(await provider.evaluate('contract-on', { userId }, false)).toBe(true)
      expect(await provider.evaluate('contract-missing', { userId }, false)).toBeUndefined()
    }
    expect(server.requests).toHaveLength(0)
    expect(server.definitions).toBe(1)
    expect(server.auth).toEqual(['Bearer phs_test'])
  })

  it('sees a change after refreshSeconds', async () => {
    const { server, provider } = await start(contractFlags, { secret: true, refreshSeconds: 5 })
    expect(await provider.evaluate('contract-on', {}, false)).toBe(true)
    server.flags = [{ key: 'contract-on', active: false, conditions: [{}] }]
    await Bun.sleep(5700) // posthog-node polls at most every 5 seconds
    expect(await provider.evaluate('contract-on', {}, true)).toBe(false)
  }, 15_000)

  it('asks PostHog, once per person, for a flag that needs its data', async () => {
    const { server, provider } = await start(
      [...contractFlags, { key: 'sticky', conditions: [{}], remoteOnly: true }],
      { secret: true },
    )
    expect(await provider.evaluate('sticky', { userId: 'ada' }, false)).toBe(true)
    expect(await provider.evaluate('sticky', { userId: 'ada' }, false)).toBe(true)
    expect(server.requests).toHaveLength(1)
  })

  it('starts without the definitions when PostHog is down', async () => {
    const { provider } = await start(contractFlags, {
      secret: true,
      down: true,
      startTimeoutSeconds: 0.2,
    })
    await expect(
      (async () => provider.evaluate('contract-on', { userId: 'ada' }, false))(),
    ).rejects.toThrow('PostHog did not answer')
  })
})

describe('values', () => {
  const rules: FakeFlag[] = [
    { key: 'size', conditions: [{}], variant: '12' },
    { key: 'size-payload', conditions: [{}], variant: 'large', payload: '40' },
    { key: 'greeting', conditions: [{}], payload: '"Welcome back"' },
    { key: 'bare', conditions: [{}] },
    { key: 'nobody', conditions: [{ rollout: 0 }], variant: 'dark' },
  ]
  for (const secret of [false, true]) {
    it(`reads numbers and text from variants and payloads (${secret ? 'in the process' : 'asked'})`, async () => {
      const { provider } = await start(rules, { secret })
      const ask = async (name: string, fallback: boolean | number | string) =>
        provider.evaluate(name, { userId: 'ada' }, fallback)
      expect(await ask('size', 5)).toBe(12)
      expect(await ask('size-payload', 5)).toBe(40)
      expect(await ask('size-payload', 'small')).toBe('large')
      expect(await ask('size-payload', false)).toBe(true)
      expect(await ask('greeting', 'Hello')).toBe('Welcome back')
      // out of the rollout: the declared default
      expect(await ask('nobody', 'plain')).toBeUndefined()
      // on, with nothing to give: Temenos logs the wrong type and uses the default
      expect(await ask('bare', 5)).toBe(true)
    })
  }

  it('writes dots as underscores in PostHog keys', () => {
    expect(keyOf('catalog.new-theme')).toBe('catalog_new-theme')
  })
})

describe('events', () => {
  const called = (server: { events: { event: string; distinct_id: string }[] }) =>
    server.events.filter((e) => e.event === '$feature_flag_called').map((e) => e.distinct_id)

  it('reports each person and value once, and nobody who is not logged in', async () => {
    const { server, provider, stop } = await start(contractFlags, { secret: true })
    await provider.evaluate('contract-on', { userId: 'ada' }, false)
    await provider.evaluate('contract-on', { userId: 'ada' }, false)
    await provider.evaluate('contract-on', {}, false)
    await provider.evaluate('contract-on', { tenantId: 'north' }, false)
    await provider.evaluate('contract-missing', { userId: 'ada' }, false)
    await stop() // sends what is waiting
    expect(called(server)).toEqual(['ada'])
  })

  it('sends nothing with sendEvents: false', async () => {
    const { server, provider, stop } = await start(contractFlags, { sendEvents: false })
    await provider.evaluate('contract-on', { userId: 'ada' }, false)
    await stop()
    expect(server.events).toEqual([])
  })
})

describe('in an app', () => {
  const rules = defineFlag('contract-member', { default: false })
  const appWith = (plugin: ReturnType<typeof posthog>) =>
    createApp({ logger: { level: 'silent' } })
      .use(plugin)
      .use(routes('/fines').get('/', async () => ({ on: await flags.enabled(rules) })))

  it('asks about the logged-in user', async () => {
    const server = fakePosthog(contractFlags)
    stops.push(server.stop)
    const app = appWith(
      withEnv({ POSTHOG_PROJECT_TOKEN: TOKEN, POSTHOG_HOST: server.url }, () => posthog()),
    )
    const t = await testApp(app)
    stops.push(() => t.stop())
    expect((await t.as('ada').fines.get()).data).toEqual({ on: true })
    expect((await t.as('bob').fines.get()).data).toEqual({ on: false })
  })

  it('with no project token reads FLAG_ variables, and memoryFlags replaces it in tests', async () => {
    process.env.FLAG_CONTRACT_MEMBER = 'true'
    try {
      const app = appWith(withEnv({}, () => posthog()))
      const t = await testApp(app)
      expect((await t.as('bob').fines.get()).data).toEqual({ on: true })
      await t.stop()
      const replaced = await testApp(app, {
        overrides: [[Flags, memoryFlags({ 'contract-member': false })]],
      })
      stops.push(() => replaced.stop())
      expect((await replaced.as('bob').fines.get()).data).toEqual({
        on: false,
      })
    } finally {
      delete process.env.FLAG_CONTRACT_MEMBER
    }
  })
})
