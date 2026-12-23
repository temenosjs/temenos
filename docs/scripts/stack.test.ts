import { describe, expect, test } from 'bun:test'
import { PLUGINS } from '../../packages/temenos/src/cli/plugins'
import { CONTRACTS } from '../.vitepress/theme/contracts'
import { commands, toggle } from '../.vitepress/theme/stack'

const pick = (...names: string[]) =>
  names.reduce<string[]>((chosen, name) => toggle(PLUGINS, chosen, name), [])

describe('the plugin catalog', () => {
  test('knows every contract an official plugin provides', () => {
    for (const p of PLUGINS) expect(CONTRACTS.map((c) => c.id)).toContain(p.provides)
  })

  test('brings in what a plugin needs, first', () => {
    expect(pick('pg-boss')).toEqual(['drizzle', 'pg-boss'])
  })

  test('keeps one provider of each contract', () => {
    expect(pick('resend', 'smtp')).toEqual(['smtp'])
  })

  test('drops what can no longer work when its need is replaced or removed', () => {
    expect(pick('pg-boss', 'prisma')).toEqual(['prisma'])
    expect(pick('better-auth', 'drizzle')).toEqual([])
  })

  test('keeps a plugin that works on the other database too', () => {
    expect(pick('better-auth', 'prisma')).toEqual(['better-auth', 'prisma'])
    expect(pick('mongodb', 'better-auth')).toEqual(['mongodb', 'better-auth'])
    expect(commands(pick('better-auth', 'prisma'))).toEqual([
      'bun run tmn add prisma',
      'bun run tmn add better-auth',
    ])
    expect(pick('better-auth', 'kysely')).toEqual(['kysely'])
  })

  test('lists the commands in an order tmn accepts', () => {
    expect(commands(pick('s3', 'better-auth'))).toEqual([
      'bun run tmn add drizzle',
      'bun run tmn add s3',
      'bun run tmn add better-auth',
    ])
  })
})
