import { describe, expect, it } from 'bun:test'
import { builtOn, groupOf, isOpenEnded, list, published, type Result, report } from './upstream'

describe('ranges of the packages we build on (ADR-190)', () => {
  it('knows an open-ended range', () => {
    for (const range of ['>=6', '*', '>=0.28', '^7 || >=8']) expect(isOpenEnded(range)).toBe(true)
    for (const range of ['^7', '>=6 <9', '>=0.28 <0.30', '^1.4', '7.1.0'])
      expect(isOpenEnded(range)).toBe(false)
  })

  it('every one stops at a major version we tested', () => {
    const open = published().flatMap(({ manifest }) =>
      builtOn(manifest)
        .filter(([, range]) => isOpenEnded(range))
        .map(([name, range]) => `${manifest.name}: ${name}@${range}`),
    )
    // Give it an upper limit, such as "^9" or ">=0.3.20 <0.4", after the tests pass on that major:
    // `bun scripts/upstream.ts check <package> <version>`
    expect(open).toEqual([])
  })
})

describe('scripts/upstream.ts', () => {
  it('finds the packages in the package.json files, those released together once', () => {
    const names = list()
    expect(names).toContain('mongodb')
    expect(names).toContain('@prisma/client')
    expect(names).toContain('prisma')
    expect(names).not.toContain('@prisma/orm-postgres')
    expect(names).not.toContain('elysia')
    expect(names.some((n) => n.startsWith('@types/') || n.startsWith('@temenosjs/'))).toBe(false)
  })

  it('tries types with their package', () => {
    expect(groupOf('@types/nodemailer')).toBe('nodemailer')
    expect(groupOf('@types/scope__books')).toBe('@scope/books')
    expect(groupOf('ioredis')).toBe('bullmq')
  })

  const passed = (name: string, outside: Result['outside'] = []): Result => ({
    package: name,
    version: '9.0.0',
    passed: true,
    outside,
  })

  it('reports nothing when every newest version passes and is allowed', () => {
    expect(report(['kysely', 'mongodb'], [passed('kysely'), passed('mongodb')])).toBe('')
  })

  it('tells a break apps can reach from one the range keeps out, and from a range to widen', () => {
    const text = report(
      ['kysely', 'mongodb', 'nodemailer', 'jose'],
      [
        { ...passed('kysely'), passed: false },
        {
          ...passed('mongodb', [
            { plugin: '@temenosjs/mongodb', package: 'mongodb', version: '9.0.0' },
          ]),
          passed: false,
        },
        passed('nodemailer', [
          { plugin: '@temenosjs/smtp', package: 'nodemailer', version: '9.0.0' },
        ]),
      ],
    )
    expect(text).toContain('`kysely` 9.0.0 (**apps can install it now**)')
    expect(text).toContain('`mongodb` 9.0.0 (not allowed yet by `@temenosjs/mongodb`')
    expect(text).toContain('`nodemailer` 9.0.0: allow it in `@temenosjs/smtp` (`nodemailer` 9.0.0)')
    expect(text).toContain('`jose`: the check did not finish')
  })

  it('takes no text of its own from a result', () => {
    const text = report(
      ['kysely', 'mongodb'],
      [
        { ...passed('kysely'), version: '1.0.0 @everyone' },
        passed('mongodb', [
          { plugin: '[click](https://example.com)', package: 'mongodb', version: '9.0.0' },
        ]),
        { ...passed('unknown'), passed: false },
      ],
    )
    expect(text).toContain('`kysely`: the check did not finish')
    expect(text).not.toMatch(/everyone|example\.com|unknown/)
  })
})
