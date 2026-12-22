import { describe, expect, it } from 'bun:test'
import { createApp, defineFlag, definePlugin, Flags, flags, routes } from '../src'
import { TemenosConfigError } from '../src/errors/config-error'
import { envFlags, flagEnvName, memoryFlags } from '../src/flags'

const quiet = { logger: { level: 'silent' as const } }
const fineRules = defineFlag('new-fine-rules', { default: false })
const maxLoans = defineFlag('max-loans', { default: 5 })
const theme = defineFlag('catalog.theme', { default: 'plain' })

describe('defineFlag', () => {
  it('names the flag and keeps its default', () => {
    expect(fineRules).toEqual({ name: 'new-fine-rules', default: false })
  })
  it('refuses a bad name or default', () => {
    expect(() => defineFlag('NewRules', { default: true })).toThrow(TemenosConfigError)
    expect(() => defineFlag('a b', { default: true })).toThrow(TemenosConfigError)
    expect(() => defineFlag('ok', { default: null as never })).toThrow(TemenosConfigError)
  })
  it('env names', () => {
    expect(flagEnvName('new-fine-rules')).toBe('FLAG_NEW_FINE_RULES')
    expect(flagEnvName('catalog.theme')).toBe('FLAG_CATALOG_THEME')
  })
})

describe('envFlags', () => {
  const ask = (raw: string | undefined, context = {}, name = 'new-fine-rules') =>
    envFlags({ [flagEnvName(name)]: raw }).evaluate(name, context, false)

  it('switches on and off for everyone', () => {
    for (const on of ['true', 'ON', '1']) expect(ask(on)).toBe(true)
    for (const off of ['false', 'off', '0']) expect(ask(off)).toBe(false)
  })
  it('unset or empty is unknown, so the default applies', () => {
    expect(ask(undefined)).toBeUndefined()
    expect(ask('')).toBeUndefined()
  })
  it('a percentage is stable per user and about the right share', () => {
    expect(ask('50%', { userId: 'u1' })).toBe(ask('50%', { userId: 'u1' }))
    expect(ask('100%', { userId: 'x' })).toBe(true)
    expect(ask('0%', { userId: 'x' })).toBe(false)
    let on = 0
    for (let i = 0; i < 2000; i++) if (ask('25%', { userId: `member-${i}` })) on++
    expect(on).toBeGreaterThan(400)
    expect(on).toBeLessThan(600)
  })
  it('a person in a smaller rollout stays in when it grows', () => {
    for (let i = 0; i < 300; i++) {
      const u = { userId: `m${i}` }
      if (ask('10%', u)) expect(ask('40%', u)).toBe(true)
    }
  })
  it('a percentage with nobody to bucket is off; over 100 is unknown', () => {
    expect(ask('50%')).toBe(false)
    expect(ask('150%', { userId: 'a' })).toBeUndefined()
  })
  it('anything else is a number or a string value', () => {
    expect(ask('8', {}, 'max-loans')).toBe(8)
    expect(ask('dark', {}, 'catalog.theme')).toBe('dark')
  })
})

const build = (provider?: ReturnType<typeof memoryFlags> | { evaluate: () => never }) => {
  const app = createApp(quiet)
  if (provider) {
    app.use(
      definePlugin({
        name: 'fake-flags',
        temenos: '^1',
        provides: Flags,
        setup: ({ provide }) => provide(Flags, provider),
      })(),
    )
  }
  return app.use(
    routes('/f').get(
      '/',
      async ({ query }) => ({
        rules: await flags.enabled(fineRules, query.u ? { userId: query.u } : undefined),
        limit: await flags.value(maxLoans),
        theme: await flags.value(theme),
      }),
      { public: true },
    ),
  )
}
const get = async (app: ReturnType<typeof build>, q = '') =>
  (await (await app.handle(new Request(`http://localhost/f/${q}`))).json()) as Record<
    string,
    unknown
  >

describe('flags', () => {
  it('with no plugin, reads the environment and falls back to the defaults', async () => {
    process.env.FLAG_MAX_LOANS = '9'
    try {
      expect(await get(build())).toEqual({ rules: false, limit: 9, theme: 'plain' })
      process.env.FLAG_NEW_FINE_RULES = 'true'
      expect((await get(build())).rules).toBe(true)
    } finally {
      delete process.env.FLAG_MAX_LOANS
      delete process.env.FLAG_NEW_FINE_RULES
    }
  })

  it('an installed provider wins over the environment, and gets who is asking', async () => {
    process.env.FLAG_NEW_FINE_RULES = 'false'
    const seen: unknown[] = []
    const provider = {
      evaluate(name: string, context: unknown, fallback: unknown) {
        seen.push([name, context, fallback])
        return name === 'new-fine-rules' ? true : undefined
      },
    }
    try {
      const body = await get(build(provider as never), '?u=ada')
      expect(body).toEqual({ rules: true, limit: 5, theme: 'plain' })
      expect(seen[0]).toEqual(['new-fine-rules', { userId: 'ada' }, false])
      expect(seen.map((s) => (s as unknown[])[2])).toEqual([false, 5, 'plain'])
    } finally {
      delete process.env.FLAG_NEW_FINE_RULES
    }
  })

  it('a wrong type from the provider uses the default', async () => {
    const body = await get(build(memoryFlags({ 'max-loans': 'many' as never })))
    expect(body.limit).toBe(5)
  })

  it('a provider that throws uses the defaults and the request still works', async () => {
    const down = {
      evaluate(): never {
        throw new Error('flag service down')
      },
    }
    expect(await get(build(down))).toEqual({ rules: false, limit: 5, theme: 'plain' })
  })

  it('memoryFlags: values, functions of the context, and set()', async () => {
    const memory = memoryFlags({ 'new-fine-rules': (c) => c.userId === 'ada' })
    const app = build(memory)
    expect((await get(app, '?u=ada')).rules).toBe(true)
    expect((await get(app, '?u=bob')).rules).toBe(false)
    memory.set('max-loans', 12)
    expect((await get(app)).limit).toBe(12)
    memory.set('max-loans', undefined)
    expect((await get(app)).limit).toBe(5)
  })

  it('works outside a request using the environment', async () => {
    process.env.FLAG_NEW_FINE_RULES = 'on'
    try {
      expect(await flags.enabled(fineRules)).toBe(true)
    } finally {
      delete process.env.FLAG_NEW_FINE_RULES
    }
  })
})
