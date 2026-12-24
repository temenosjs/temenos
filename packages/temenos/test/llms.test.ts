import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildLlms, inlineIncludes, writeLlms } from '../scripts/llms'
import { GENERATED, tempDir } from './helpers/scaffold'

const DOCS = join(import.meta.dir, '../../../docs')
const pkg = JSON.parse(await readFile(join(import.meta.dir, '../package.json'), 'utf8'))
const guides = readdirSync(join(DOCS, 'guides')).filter((f) => f.endsWith('.md'))

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

/** A docs folder with one snippet and the pages the test gives. */
async function docs(pages: Record<string, string>, snippet = '') {
  const dir = await tempDir('llms')
  await mkdir(join(dir, 'guides'), { recursive: true })
  await mkdir(join(dir, 'snippets/a'), { recursive: true })
  await writeFile(join(dir, 'snippets/a/x.ts'), snippet)
  for (const [name, text] of Object.entries(pages)) await writeFile(join(dir, 'guides', name), text)
  return dir
}

const SNIPPET = `import { a } from 'temenos'

// #region one
export const one = 1
if (one) {
  // #region inner
  console.log(one)
  // #endregion inner
}
// #endregion one

// #region two
export const two = 2
// #endregion two
`

describe('inlineIncludes', () => {
  it('replaces an include with the region, markers removed, indentation kept relative', async () => {
    const dir = await docs({}, SNIPPET)
    const out = await inlineIncludes(
      'Before\n\n```ts include=snippets/a/x.ts#one\n```\n\nAfter',
      dir,
    )
    expect(out).toBe(
      'Before\n\n```ts\nexport const one = 1\nif (one) {\n  console.log(one)\n}\n```\n\nAfter',
    )
  })

  it('an include inside a list item keeps the indentation of the item', async () => {
    const dir = await docs({}, SNIPPET)
    const plain = await inlineIncludes('```ts include=snippets/a/x.ts#one\n```', dir)
    expect(
      await inlineIncludes('1. Add it:\n\n   ```ts include=snippets/a/x.ts#one\n   ```\n', dir),
    ).toBe(`1. Add it:\n\n${plain.replace(/^(?=.)/gm, '   ')}\n`)
  })

  it('a whole-file include, and a region among several, work', async () => {
    const dir = await docs({}, SNIPPET)
    expect(await inlineIncludes('```ts include=snippets/a/x.ts#two\n```', dir)).toBe(
      '```ts\nexport const two = 2\n```',
    )
    const all = await inlineIncludes('```ts include=snippets/a/x.ts\n```', dir)
    expect(all).toContain("import { a } from 'temenos'")
    expect(all).not.toContain('#region')
  })

  it('keeps code that looks like a replacement pattern ($&, $1, $$) as it is', async () => {
    const code = "const quoted = text.replace(/^[=+]/, \"'$&\").replace(/(a)/, '$1$$')"
    const dir = await docs({}, code)
    expect(await inlineIncludes('```ts include=snippets/a/x.ts\n```', dir)).toBe(
      `\`\`\`ts\n${code}\n\`\`\``,
    )
  })

  it('fails loudly on a missing file, a missing region, or an include that escapes the docs', async () => {
    const dir = await docs({}, SNIPPET)
    await expect(inlineIncludes('```ts include=snippets/a/nope.ts#one\n```', dir)).rejects.toThrow(
      /nope\.ts/,
    )
    await expect(inlineIncludes('```ts include=snippets/a/x.ts#absent\n```', dir)).rejects.toThrow(
      /region 'absent'/,
    )
    await expect(inlineIncludes('```ts include=../secret.ts\n```', dir)).rejects.toThrow(/outside/)
  })
})

describe('buildLlms', () => {
  it('writes the index and the full text from the pages, in a stable order', async () => {
    const dir = await docs(
      {
        'create-app.md': '# Create an app\n\nStart here, with `createApp()`.\n\nMore text.\n',
        'b-loans.md':
          '# Loans\n\nA loan ties a member to a book. It is due in 14 days.\n\n```ts include=snippets/a/x.ts#two\n```\n',
        'a-fines.md': '# Fines\n\nLate returns create a fine.\n',
      },
      SNIPPET,
    )
    const { index, full } = await buildLlms(dir, '1.2.3')
    expect(index.startsWith('# Temenos JS\n')).toBe(true)
    expect(index).toContain('Temenos JS 1.2.3')
    const order = [...index.matchAll(/^- \[(.+?)\]/gm)].map((m) => m[1])
    expect(order).toEqual(['Create an app', 'Fines', 'Loans'])
    expect(index).toContain('Start here, with `createApp()`.')
    expect(index).toContain('A loan ties a member to a book. It is due in 14 days.')
    expect(full).toContain('export const two = 2')
    expect(full).not.toContain('include=')
    expect(full.indexOf('# Create an app')).toBeLessThan(full.indexOf('# Fines'))
    // every index link points at a heading that exists in the full text
    for (const m of index.matchAll(/\]\(llms-full\.txt#([a-z0-9-]+)\)/g))
      expect(full).toContain(`<a id="${m[1]}"></a>`)
  })

  it('refuses a page with no title or no description', async () => {
    await expect(buildLlms(await docs({ 'x.md': 'no heading\n' }), '1')).rejects.toThrow(
      /x\.md.*title/,
    )
    await expect(buildLlms(await docs({ 'x.md': '# Title\n\n## Next\n' }), '1')).rejects.toThrow(
      /x\.md.*description/,
    )
  })

  it('refuses two pages with the same title', async () => {
    const dir = await docs({ 'a.md': '# Same\n\nOne.\n', 'b.md': '# Same\n\nTwo.\n' })
    await expect(buildLlms(dir, '1')).rejects.toThrow(/same title/i)
  })
})

describe('the real docs', () => {
  it('every guide is in the index and the full text, with its code and no include left', async () => {
    const { index, full } = await buildLlms(DOCS, pkg.version)
    expect([...index.matchAll(/^- \[/gm)]).toHaveLength(guides.length)
    for (const g of guides) {
      const title = /^# (.+)$/m.exec(await readFile(join(DOCS, 'guides', g), 'utf8'))?.[1] as string
      expect(index, g).toContain(`[${title}]`)
      expect(full, g).toContain(`# ${title}`)
    }
    expect(full).not.toContain('include=')
    expect(full).not.toMatch(/#(end)?region/)
    expect(full).toContain('export const sendReminder = job(')
    expect(index.split('\n').length).toBeLessThan(120)
  })

  it('is the same every time, and says which version it describes', async () => {
    const a = await buildLlms(DOCS, pkg.version)
    const b = await buildLlms(DOCS, pkg.version)
    expect(a).toEqual(b)
    expect(a.index).toContain(`Temenos JS ${pkg.version}`)
    expect(a.full).toContain(`Temenos JS ${pkg.version}`)
  })

  it('keeps to the rules for examples: no forbidden domain, other frameworks only in the benchmarks', async () => {
    const { full } = await buildLlms(DOCS, pkg.version)
    expect(full).not.toMatch(
      /booking|driving school|\bstudents?\b|instructor|\blessons?\b|\bslots?\b/i,
    )
    // the one page that compares, by the owner's choice (ADR-202)
    const others = full.replace(/^# Benchmarks\n[\s\S]*?(?=^# )/m, '')
    expect(others).not.toBe(full)
    expect(others).not.toMatch(
      /nestjs|nest\.js|expressjs|express\.js|fastify|\bhono\b|laravel|ruby on rails|django|spring boot/i,
    )
  })

  it('writeLlms puts both files where the package build wants them', async () => {
    const out = await tempDir('llms-out')
    await writeLlms(DOCS, out, pkg.version)
    expect(existsSync(join(out, 'llms.txt'))).toBe(true)
    expect(existsSync(join(out, 'llms-full.txt'))).toBe(true)
    expect((await readFile(join(out, 'llms.txt'), 'utf8')).startsWith('# Temenos JS')).toBe(true)
  })
})

describe('packaging', () => {
  it('ships both files and generates them in the build', () => {
    expect(pkg.files).toContain('llms.txt')
    expect(pkg.files).toContain('llms-full.txt')
    expect(pkg.scripts.build).toContain('scripts/llms.ts')
  })
})
