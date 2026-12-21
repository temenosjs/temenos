import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unifiedDiff } from '../src/cli/diff'
import { PACKAGE_RANGE } from '../src/cli/range'
import { GENERATED, read, scaffold, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let counter = 0
const stamp = Date.now().toString(36)
// the codemods the package ships: `tmn new` records them all as done
const SHIPPED = readdirSync(join(import.meta.dir, '../codemods'))
  .filter((f) => f.endsWith('.ts') && !f.startsWith('_'))
  .map((f) => f.slice(0, -3))
  .sort()

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

const run = async (dir: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json
const write = (dir: string, path: string, text: string) => writeFile(join(dir, path), text)

const bare = () =>
  scaffold(`upgrade-${stamp}-${++counter}`, [
    '--database',
    'none',
    '--auth',
    'none',
    '--queue',
    'none',
  ])

/** A folder of codemods, as a release would ship them. */
async function codemods(files: Record<string, string>) {
  const dir = join(GENERATED, `codemods-${stamp}-${++counter}`)
  await mkdir(dir, { recursive: true })
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, `${name}.ts`), text)
  return dir
}

const RENAME = `export default {
  id: 'rename-borrow',
  since: '0.2.0',
  summary: 'borrow() is now lend()',
  transform: (file, source) => (file.endsWith('.ts') ? source.replaceAll('borrow(', 'lend(') : undefined),
}
`
// runs after RENAME because of \`since\`, and sees its output
const FINE = `export default {
  id: 'add-fine-note',
  since: '0.3.0',
  summary: 'a note above every lend()',
  transform: (_file, source) =>
    source.includes('lend(') && !source.includes('// fines apply') ? \`// fines apply\\n\${source}\` : undefined,
}
`

describe('unifiedDiff()', () => {
  it('shows changed lines with context and line numbers', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].join('\n')
    const after = before.replace('d', 'D').replace('i', 'I')
    expect(unifiedDiff('x.ts', before, after, 1)).toBe(
      [
        '--- a/x.ts',
        '+++ b/x.ts',
        '@@ -3,3 +3,3 @@',
        ' c',
        '-d',
        '+D',
        ' e',
        '@@ -8,3 +8,3 @@',
        ' h',
        '-i',
        '+I',
        ' j',
        '',
      ].join('\n'),
    )
  })

  it('is empty for no change, and handles added and removed lines', () => {
    expect(unifiedDiff('x.ts', 'a\n', 'a\n')).toBe('')
    expect(unifiedDiff('x.ts', 'a\nb\n', 'a\nb\nc\n')).toContain('+c')
    expect(unifiedDiff('x.ts', 'a\nb\nc\n', 'a\nc\n')).toContain('-b')
  })
})

describe('tmn new', () => {
  it('writes the lock file: a new app has nothing left to upgrade', async () => {
    const dir = await bare()
    expect(JSON.parse(await read(dir, 'temenos.lock.json'))).toEqual({ codemods: SHIPPED })
  })
})

describe('tmn upgrade', () => {
  it('reports the versions and says nothing is pending when the release ships no codemods', async () => {
    const dir = await bare()
    const r = await run(dir, 'upgrade')
    expect(r.ok).toBe(true)
    expect(r.data.pending).toEqual([])
    expect(r.data.packages[0]).toMatchObject({ name: 'temenos', range: PACKAGE_RANGE })
    expect(r.data.steps).toContain('tmn doctor')
    const human = await tmn(['upgrade'], { cwd: dir })
    expect(human.out).toContain('No codemods are pending.')
    expect(human.out).toMatch(/bun update temenos/)
  })

  it('lists pending codemods without changing a file', async () => {
    const dir = await bare()
    const from = await codemods({ 'rename-borrow': RENAME, 'add-fine-note': FINE })
    const before = await read(dir, 'src/app.ts')
    const r = await run(dir, 'upgrade', '--from', from)
    expect(r.data.pending.map((c: Json) => c.id)).toEqual(['rename-borrow', 'add-fine-note'])
    expect(r.data.steps).toContain('tmn upgrade --codemods')
    expect(await read(dir, 'src/app.ts')).toBe(before)
  })

  it('previews the diff, and applies it with --yes, in order, once', async () => {
    const dir = await bare()
    const from = await codemods({ 'add-fine-note': FINE, 'rename-borrow': RENAME })
    await write(dir, 'src/loans.ts', 'export const go = () => borrow(1)\n')
    await write(dir, 'src/other.ts', 'export const same = 1\n')

    const preview = await run(dir, 'upgrade', '--codemods', '--from', from)
    expect(preview.data.applied).toBe(false)
    expect(preview.data.changes).toHaveLength(1)
    expect(preview.data.changes[0]).toMatchObject({
      file: 'src/loans.ts',
      codemods: ['rename-borrow', 'add-fine-note'],
    })
    expect(preview.data.changes[0].diff).toContain('-export const go = () => borrow(1)')
    expect(await read(dir, 'src/loans.ts')).toContain('borrow(1)')
    expect(JSON.parse(await read(dir, 'temenos.lock.json')).codemods).toEqual(SHIPPED)

    const applied = await run(dir, 'upgrade', '--codemods', '--from', from, '--yes')
    expect(applied.data.applied).toBe(true)
    expect(await read(dir, 'src/loans.ts')).toBe(
      '// fines apply\nexport const go = () => lend(1)\n',
    )
    expect(await read(dir, 'src/other.ts')).toBe('export const same = 1\n')
    expect(JSON.parse(await read(dir, 'temenos.lock.json')).codemods).toEqual(
      [...SHIPPED, 'add-fine-note', 'rename-borrow'].sort(),
    )

    // done: nothing pending, and a second run changes nothing
    const again = await run(dir, 'upgrade', '--codemods', '--from', from, '--yes')
    expect(again.data).toEqual({ pending: [], changes: [], applied: false })
  })

  it('lists the places a hint codemod points out, changes no file, and records it once applied', async () => {
    const dir = await bare()
    const from = await codemods({
      'lend-hint': `export default {
  id: 'lend-hint',
  since: '0.4.0',
  summary: 'lend() replaces a hand-written loan',
  hints: (file, source) => [...source.matchAll(/loans\\.push\\(/g)].map((m) => ({ line: source.slice(0, m.index).split('\\n').length, message: 'use lend()' })),
}
`,
    })
    await write(dir, 'src/loans.ts', 'const loans = []\nexport const go = () => loans.push(1)\n')
    const report = await run(dir, 'upgrade', '--from', from)
    expect(report.data.hints).toEqual([
      {
        file: 'src/loans.ts',
        line: 2,
        codemod: 'lend-hint',
        since: '0.4.0',
        message: 'use lend()',
      },
    ])
    const human = await tmn(['upgrade', '--from', from], { cwd: dir })
    expect(human.out).toContain('Worth a look')
    expect(human.out).toContain('src/loans.ts:2 use lend()')
    const applied = await run(dir, 'upgrade', '--codemods', '--from', from, '--yes')
    expect(applied.data).toMatchObject({ changes: [], applied: true })
    expect(applied.data.hints).toHaveLength(1)
    expect(await read(dir, 'src/loans.ts')).toContain('loans.push(1)')
    expect(JSON.parse(await read(dir, 'temenos.lock.json')).codemods).toContain('lend-hint')
    expect((await run(dir, 'upgrade', '--from', from)).data.hints).toEqual([])
  })

  it('points an older project at the new APIs the shipped codemods know', async () => {
    const dir = await bare()
    await write(
      dir,
      'src/audit.ts',
      "export const ipOf = (request: Request) => request.headers.get('x-forwarded-for')\n",
    )
    await write(dir, 'temenos.lock.json', '{ "codemods": ["mongodb-database-rename"] }\n')
    const r = await run(dir, 'upgrade')
    expect(r.data.pending.map((c: Json) => c.id)).toContain('current-request')
    expect(r.data.hints).toContainEqual(
      expect.objectContaining({ file: 'src/audit.ts', line: 1, codemod: 'current-request' }),
    )
    // a new app has nothing to point at
    expect((await run(await bare(), 'upgrade')).data.hints).toEqual([])
  })

  it('changes nothing at all when one codemod fails', async () => {
    const dir = await bare()
    const from = await codemods({
      'rename-borrow': RENAME,
      'zz-broken': `export default { id: 'zz-broken', since: '0.9.0', summary: 'fails', transform: () => { throw new Error('cannot parse') } }\n`,
    })
    await write(dir, 'src/loans.ts', 'export const go = () => borrow(1)\n')
    const r = await run(dir, 'upgrade', '--codemods', '--from', from, '--yes')
    expect(r.error.code).toBe('CODEMOD_FAILED')
    expect(r.error.message).toContain("codemod 'zz-broken' failed on")
    expect(await read(dir, 'src/loans.ts')).toContain('borrow(1)')
    expect(JSON.parse(await read(dir, 'temenos.lock.json')).codemods).toEqual(SHIPPED)
  })

  it('refuses a codemod file of the wrong shape, and leaves node_modules alone', async () => {
    const dir = await bare()
    const bad = await codemods({ oops: "export default { id: 'other' }\n" })
    expect((await run(dir, 'upgrade', '--from', bad)).error.code).toBe('CODEMOD_INVALID')
    const from = await codemods({ 'rename-borrow': RENAME })
    await mkdir(join(dir, 'node_modules/dep'), { recursive: true })
    await write(dir, 'node_modules/dep/index.ts', 'borrow(1)\n')
    await run(dir, 'upgrade', '--codemods', '--from', from, '--yes')
    expect(await read(dir, 'node_modules/dep/index.ts')).toBe('borrow(1)\n')
  })

  it('treats a project with no lock file as having applied nothing', async () => {
    const dir = await bare()
    await rm(join(dir, 'temenos.lock.json'))
    const from = await codemods({ 'rename-borrow': RENAME })
    expect((await run(dir, 'upgrade', '--from', from)).data.pending).toHaveLength(1)
    await run(dir, 'upgrade', '--codemods', '--from', from, '--yes')
    expect(existsSync(join(dir, 'temenos.lock.json'))).toBe(true)
  })

  it('rejects a lock file that is not valid', async () => {
    const dir = await bare()
    await write(dir, 'temenos.lock.json', '{ "codemods": 3 }')
    expect((await run(dir, 'upgrade')).error.code).toBe('LOCK_INVALID')
  })
})
