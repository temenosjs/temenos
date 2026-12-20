import { describe, expect, it } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'check-skips-'))
const check = (cases: string) => {
  const file = join(dir, `${crypto.randomUUID()}.xml`)
  writeFileSync(
    file,
    `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test">\n<testsuite name="x">\n${cases}\n</testsuite>\n</testsuites>\n`,
  )
  const proc = Bun.spawnSync(['bun', join(import.meta.dir, 'check-skips.ts'), file], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return { code: proc.exitCode, out: proc.stdout.toString() + proc.stderr.toString() }
}

const pass = (name: string, file = 'plugins/x/test/x.test.ts') =>
  `<testcase name="${name}" classname="books" file="${file}" line="1" />`
const skip = (name: string, file: string, classname = 'books') =>
  `<testcase name="${name}" classname="${classname}" file="${file}" line="1">\n<skipped />\n</testcase>`

describe('scripts/check-skips.ts', () => {
  it('passes when nothing is skipped', () => {
    const r = check([pass('lists books'), pass('returns a book')].join('\n'))
    expect(r.code).toBe(0)
    expect(r.out).toContain('2 tests, 0 skipped')
  })

  it('fails on a skip that is not listed, and names it', () => {
    const r = check(
      [
        pass('lists books'),
        skip('returns &quot;late&quot; loans', 'plugins/x/test/loans.test.ts', 'loans'),
      ].join('\n'),
    )
    expect(r.code).toBe(1)
    expect(r.out).toContain('plugins/x/test/loans.test.ts: loans > returns "late" loans')
  })

  it('allows the skips listed in scripts/allowed-skips.json', () => {
    const r = check(
      [pass('lists books'), skip('not run', 'plugins/drizzle/test/hosted.test.ts', 'Neon')].join(
        '\n',
      ),
    )
    expect(r.code).toBe(0)
    expect(r.out).toContain('1 skipped, 1 of them allowed')
  })

  it('refuses a report with no test cases', () => {
    expect(check('').code).toBe(2)
  })
})
