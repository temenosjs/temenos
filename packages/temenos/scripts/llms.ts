/**
 * Generates `llms.txt` (an index) and `llms-full.txt` (every guide, code included) from `docs/guides`,
 * for AI agents. Run by the package build, so the files in `node_modules/temenos` describe the
 * installed version. A guide includes a tested snippet with a fenced block marked
 * `include=snippets/<topic>/<file>.ts#<region>`; here it is replaced by the snippet's code.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'

/** Pages that come first, in this order; the rest follow alphabetically. */
const FIRST = ['create-app']

const SUMMARY =
  'Temenos JS is an opinionated backend framework for Bun and Elysia: a fixed module structure ' +
  '(routes, service, schema, test), typed errors, validation, a database layer, background jobs, ' +
  'auth and an AI kit, with less code. Each page below is a section of llms-full.txt, which holds ' +
  'the guides with their tested code examples.'

const INCLUDE = /^( *)```(\w*) include=(\S+?)(?:#(\S+))?\n\1```$/gm

/** The text of one region of a snippet file (or the whole file), without region markers, dedented. */
export function region(file: string, source: string, name: string | undefined): string {
  let lines = source.replace(/\s+$/, '').split('\n')
  if (name) {
    const start = lines.findIndex((l) => l.trim() === `// #region ${name}`)
    const end = lines.findIndex((l) => l.trim() === `// #endregion ${name}`)
    if (start < 0 || end < start) throw new Error(`${file}: region '${name}' not found`)
    lines = lines.slice(start + 1, end)
  }
  lines = lines.filter((l) => !/^\s*\/\/ #(end)?region\b/.test(l))
  const indents = lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length)
  const cut = indents.length ? Math.min(...indents) : 0
  return lines.map((l) => l.slice(cut)).join('\n')
}

/** Replaces every `include=` block of a page with the code it points at. Throws when one cannot be resolved. */
export async function inlineIncludes(page: string, docsDir: string): Promise<string> {
  const root = resolve(docsDir)
  const found = [...page.matchAll(INCLUDE)]
  let out = page
  for (const m of found) {
    const [block, indent, lang, path, name] = m as unknown as [
      string,
      string,
      string,
      string,
      string | undefined,
    ]
    const file = resolve(root, path)
    if (relative(root, file).split(sep)[0] === '..')
      throw new Error(`${path}: include points outside the docs folder`)
    let source: string
    try {
      source = await readFile(file, 'utf8')
    } catch {
      throw new Error(`${path}: include file not found`)
    }
    // a block inside a list item keeps the item's indentation
    const code = `\`\`\`${lang}\n${region(path, source, name)}\n\`\`\``.replace(/^(?=.)/gm, indent)
    // a function, so `$&` or `$1` in the code is not read as a replacement pattern
    out = out.replace(block, () => code)
  }
  return out
}

const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

/** The first paragraph after the title, on one line. */
function describe(file: string, text: string): string {
  const after = text.slice(text.indexOf('\n') + 1).trimStart()
  const paragraph = after.split(/\n\s*\n/)[0] ?? ''
  if (!paragraph || /^(#|```|\||-|\d+\.)/.test(paragraph))
    throw new Error(`${file}: the page needs a description, a paragraph straight after the title`)
  const line = paragraph.replace(/\s+/g, ' ').trim()
  if (line.length <= 220) return line
  const sentence = /^(.{60,220}?[.!?])(\s|$)/.exec(line)
  return sentence ? (sentence[1] as string) : `${line.slice(0, 217)}...`
}

export interface Llms {
  index: string
  full: string
}

export async function buildLlms(docsDir: string, version: string): Promise<Llms> {
  const names = (await readdir(join(docsDir, 'guides'))).filter((f) => f.endsWith('.md')).sort()
  const rank = (n: string) => {
    const i = FIRST.indexOf(n.replace(/\.md$/, ''))
    return i < 0 ? FIRST.length : i
  }
  names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))

  const pages: { title: string; slug: string; description: string; body: string }[] = []
  for (const name of names) {
    const text = (await readFile(join(docsDir, 'guides', name), 'utf8'))
      .replace(/\r\n/g, '\n')
      .trim()
    const title = /^# (.+)\n/.exec(`${text}\n`)?.[1]?.trim()
    if (!title) throw new Error(`${name}: the page needs a title, a first line starting with '# '`)
    const description = describe(name, text)
    const slug = slugOf(title)
    if (pages.some((p) => p.slug === slug))
      throw new Error(`${name}: two pages have the same title ('${title}')`)
    pages.push({ title, slug, description, body: await inlineIncludes(text, docsDir) })
  }

  const index = [
    '# Temenos JS',
    '',
    `> ${SUMMARY}`,
    '',
    `This is Temenos JS ${version}. Trust the installed types in node_modules/temenos/dist and the output of`,
    '`tmn <command> --json` over memory; use `tmn routes --json` and `tmn doctor --json` to see the app.',
    'Inside an app, run it as `bunx temenos <command>` when `tmn` is not installed on the computer.',
    '',
    '## Guides',
    '',
    ...pages.map((p) => `- [${p.title}](llms-full.txt#${p.slug}): ${p.description}`),
    '',
  ].join('\n')

  const full = [
    `# Temenos JS ${version}: full documentation`,
    '',
    `> ${SUMMARY}`,
    '',
    pages.map((p) => `<a id="${p.slug}"></a>\n\n${p.body}`).join('\n\n---\n\n'),
    '',
  ].join('\n')

  return { index, full }
}

export async function writeLlms(docsDir: string, outDir: string, version: string) {
  const { index, full } = await buildLlms(docsDir, version)
  await mkdir(outDir, { recursive: true })
  await writeFile(join(outDir, 'llms.txt'), index)
  await writeFile(join(outDir, 'llms-full.txt'), full)
}

if (import.meta.main) {
  const root = join(import.meta.dir, '..')
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { version: string }
  await writeLlms(join(root, '../../docs'), root, pkg.version)
  console.log('llms.txt and llms-full.txt written')
}
