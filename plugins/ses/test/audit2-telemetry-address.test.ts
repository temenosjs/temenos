import { describe, expect, it } from 'bun:test'
import { splitAddress } from '../src/address'

/** The expression this replaced: the reference for ordinary input. */
const BEFORE = /^\s*(?:"((?:[^"\\]|\\.)*)"|([^<]*?))\s*<([^<>]+)>\s*$/
const before = (value: string) => {
  const match = BEFORE.exec(value)
  if (!match) return undefined
  return { name: match[1]?.replace(/\\(.)/g, '$1') ?? match[2] ?? '', address: match[3] as string }
}

describe('splitting `Name <address>`', () => {
  it('gives the same answer as before on every ordinary shape', () => {
    const corpus = [
      'ann@example.com',
      '<ann@example.com>',
      'Ann <ann@example.com>',
      '  Ann Reader   <ann@example.com>  ',
      '"Reader, Ann" <ann@example.com>',
      '"Ann \\"the\\" Reader" <ann@example.com>',
      '"Ann \\\\ Reader" <ann@example.com>',
      '"Ann" Reader <ann@example.com>',
      '"Ann <ann@example.com>',
      '"An"n" <ann@example.com>',
      '"Ann\\" <ann@example.com>',
      '"" <ann@example.com>',
      '" <ann@example.com>',
      'Ann <ann@example.com> trailing',
      'Ann <<ann@example.com>',
      'Ann <ann@example.com>>',
      'Ann <>',
      'Ann < ann@example.com >',
      'Ann < >',
      'Åsa Läsare <asa@example.com>',
      '"Åsa, Läsare" <asa@example.com>',
      'Ann\tReader\t<ann@example.com>',
      'Ann\n<ann@example.com>',
      'a<b>c<d@example.com>',
      '',
      '   ',
      '<',
      '>',
      '<>',
    ]
    for (const value of corpus) expect([value, splitAddress(value)]).toEqual([value, before(value)])
  })

  it('takes time in proportion to the length, whatever the text', () => {
    const started = performance.now()
    for (const value of [
      ' '.repeat(200_000),
      '\t'.repeat(200_000),
      `${' '.repeat(200_000)}x`,
      `${'"'.repeat(200_000)} <ann@example.com>`,
      `"${'\\'.repeat(200_001)}" <ann@example.com>`,
      `${'<'.repeat(200_000)}>`,
      `${' <'.repeat(100_000)}>`,
    ]) {
      splitAddress(value)
    }
    // 4,000 spaces took almost 8 seconds before
    expect(performance.now() - started).toBeLessThan(500)
  })
})
