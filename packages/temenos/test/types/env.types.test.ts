import { expect, it } from 'bun:test'
import { defineEnv, t } from '../../src/index'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

it('infers the env type from the schema, with no any', () => {
  const env = defineEnv(
    {
      DATABASE_URL: t.String(),
      PORT: t.Numeric({ default: 3000 }),
      CORS_ORIGINS: t.CommaList(t.String()),
      NODE_ENV: t.UnionEnum(['development', 'production', 'test']),
      SENTRY_DSN: t.Optional(t.String()),
    },
    { source: { DATABASE_URL: 'x', CORS_ORIGINS: 'a', NODE_ENV: 'test' } },
  )
  ok<Eq<IsAny<typeof env>, false>>()
  ok<Eq<typeof env.DATABASE_URL, string>>()
  ok<Eq<typeof env.PORT, number>>()
  ok<Eq<typeof env.CORS_ORIGINS, string[]>>()
  ok<Eq<typeof env.NODE_ENV, 'development' | 'production' | 'test'>>()
  ok<Eq<typeof env.SENTRY_DSN, string | undefined>>()
  // @ts-expect-error not declared in the schema
  env.NOT_DECLARED
  expect(env.PORT).toBe(3000)
})
