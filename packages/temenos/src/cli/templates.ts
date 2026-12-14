import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CliError } from './errors'

/** The answers a template can test with `@if key=value`, and the values `{{key}}` is replaced by. */
export type TemplateValues = Readonly<Record<string, string>>

const MARKER = /^\s*(?:\/\/|#|<!--)\s*@(if|else|end)\b(.*?)(?:-->)?\s*$/

function test(condition: string, values: TemplateValues, where: string): boolean {
  const match = /^\s*([A-Za-z]\w*)\s*(!?=)\s*([\w-]+)\s*$/.exec(condition)
  if (!match) throw new Error(`${where}: cannot read the condition '${condition.trim()}'`)
  const [, key, operator, value] = match as unknown as [string, string, string, string]
  if (!(key in values))
    throw new Error(`${where}: the condition names '${key}', which is not a known answer`)
  return operator === '=' ? values[key] === value : values[key] !== value
}

/**
 * Fills a template. Lines such as `// @if database=postgres`, `// @else` and `// @end` (or `# @if ...`
 * in files with `#` comments) keep or drop the lines between them and are never written; `{{name}}` is
 * replaced by the value of that name. A condition or a name that is not known is an error, so a typo in
 * a template cannot silently produce a wrong file.
 */
export function renderTemplate(source: string, values: TemplateValues, where = 'template'): string {
  const out: string[] = []
  // each open block: is its text kept now, and was the condition of the parent kept
  const stack: { keep: boolean; parent: boolean; seenElse: boolean }[] = []
  const keeping = () => stack.at(-1)?.keep ?? true
  for (const [index, line] of source.split('\n').entries()) {
    const at = `${where}:${index + 1}`
    const marker = MARKER.exec(line)
    if (marker) {
      const [, kind, rest = ''] = marker
      if (kind === 'if') {
        const parent = keeping()
        stack.push({ keep: parent && test(rest, values, at), parent, seenElse: false })
      } else if (kind === 'else') {
        const top = stack.at(-1)
        if (!top || top.seenElse) throw new Error(`${at}: @else without a matching @if`)
        top.keep = top.parent && !top.keep
        top.seenElse = true
      } else {
        if (!stack.pop()) throw new Error(`${at}: @end without a matching @if`)
      }
      continue
    }
    if (!keeping()) continue
    out.push(
      line.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => {
        const value = values[name]
        if (value === undefined) throw new Error(`${at}: {{${name}}} is not a known value`)
        return value
      }),
    )
  }
  if (stack.length > 0) throw new Error(`${where}: an @if is never closed with @end`)
  return out.join('\n')
}

/** The folder with the templates that ship in the package (`templates/`). */
export function templatesRoot(): string {
  let dir = import.meta.dir
  for (;;) {
    const candidate = join(dir, 'templates')
    if (existsSync(join(dir, 'package.json')) && existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir)
      throw new CliError('INTERNAL', 'the templates folder of temenos was not found')
    dir = parent
  }
}

/** A file of a template folder: where it goes in the new project and what it says. */
export interface TemplateFile {
  path: string
  content: string
}

// npm drops files called .gitignore from a package, so the templates spell the leading dot as an underscore
// (the other dot files too, so none of them can be lost or read as this repository's own)
const RENAMED: Readonly<Record<string, string>> = {
  _gitignore: '.gitignore',
  _dockerignore: '.dockerignore',
  '_env.example': '.env.example',
  // a template test is not called *.test.ts, or `bun test` in this repository would run it
  'app.test.template.ts': 'app.test.ts',
  'plugin.test.template.ts': 'plugin.test.ts',
  // a package.json inside the templates would make the folder look like a package
  '_package.json': 'package.json',
}

async function walk(dir: string, prefix = ''): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) found.push(...(await walk(join(dir, entry.name), relative)))
    else found.push(relative)
  }
  return found.sort()
}

/**
 * Reads one template folder and fills every file. With `variant` (a database dialect), a folder
 * next to it called `<folder>@<variant>` is read too, and its files replace the ones of the same path.
 */
export async function readTemplate(
  folder: string,
  values: TemplateValues,
  variant?: string,
): Promise<TemplateFile[]> {
  const overlay = variant ? `${folder}@${variant}` : undefined
  if (overlay && existsSync(overlay)) {
    const byPath = new Map<string, TemplateFile>()
    for (const file of await readTemplate(folder, values)) byPath.set(file.path, file)
    for (const file of await readTemplate(overlay, values)) byPath.set(file.path, file)
    return [...byPath.values()].sort((x, y) => x.path.localeCompare(y.path))
  }
  const files: TemplateFile[] = []
  for (const relative of await walk(folder)) {
    const name = relative.split('/').at(-1) as string
    const renamed = RENAMED[name]
    const path = renamed ? relative.slice(0, relative.length - name.length) + renamed : relative
    const content = renderTemplate(await readFile(join(folder, relative), 'utf8'), values, relative)
    files.push({ path, content })
  }
  return files
}
