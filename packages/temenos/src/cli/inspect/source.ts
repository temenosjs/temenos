import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { parseSync } from 'oxc-parser'

/** The kinds of file a module has: `<name>.<kind>.ts`. */
export const MODULE_KINDS = ['schema', 'service', 'routes', 'test'] as const

export interface ImportRef {
  /** The text after `from`. */
  specifier: string
  /** The file it resolves to, for a relative import of a `.ts` file in the project. */
  target: string | undefined
  /** `import type`: erased at build time, so it cannot cause a cycle at runtime. */
  typeOnly: boolean
}

export interface SourceFile {
  /** Absolute path. */
  file: string
  /** Path from the source folder, with `/`. */
  rel: string
  /** The module it belongs to (`src/modules/<name>/`), if any. */
  module: string | undefined
  /** `schema`, `service`, `routes`, `test` or `other`. */
  kind: string
  imports: ImportRef[]
}

async function walk(dir: string, out: string[]): Promise<void> {
  let entries: import('node:fs').Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await walk(path, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(path)
  }
}

function resolveRelative(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined
  const base = resolve(dirname(from), specifier)
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    base.replace(/\.js$/, '.ts'),
  ]) {
    if (/\.tsx?$/.test(candidate) && existsSync(candidate)) return candidate
  }
  return undefined
}

function importsOf(file: string, source: string): ImportRef[] {
  const result = parseSync(file, source, { lang: 'ts' })
  const refs: ImportRef[] = []
  for (const node of (result.program as unknown as { body: Record<string, unknown>[] }).body) {
    const from = node.source as { value?: unknown } | null | undefined
    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportAllDeclaration' ||
        node.type === 'ExportNamedDeclaration') &&
      typeof from?.value === 'string'
    ) {
      refs.push({
        specifier: from.value,
        target: resolveRelative(file, from.value),
        typeOnly: node.importKind === 'type' || node.exportKind === 'type',
      })
    }
  }
  return refs
}

/** Reads every `.ts` file under `srcDir` and what each one imports. A file that does not parse has no imports. */
export async function readSources(srcDir: string): Promise<SourceFile[]> {
  const files: string[] = []
  await walk(srcDir, files)
  const modulesDir = join(srcDir, 'modules')
  const out: SourceFile[] = []
  for (const file of files.sort()) {
    const rel = relative(srcDir, file).split(sep).join('/')
    const inModule = file.startsWith(modulesDir + sep)
    const moduleName = inModule ? relative(modulesDir, file).split(sep)[0] : undefined
    const kind = /\.(schema|service|routes|test)\.tsx?$/.exec(file)?.[1] ?? 'other'
    let imports: ImportRef[] = []
    try {
      imports = importsOf(file, await readFile(file, 'utf8'))
    } catch {
      // unreadable or unparsable: the other checks go on without it
    }
    out.push({ file, rel, module: moduleName, kind, imports })
  }
  return out
}

/** The module folders: `src/modules/<name>/`, with the names of the files inside each. */
export async function readModules(srcDir: string): Promise<{ name: string; files: string[] }[]> {
  const root = join(srcDir, 'modules')
  let entries: import('node:fs').Dirent[]
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const modules: { name: string; files: string[] }[] = []
  for (const entry of entries
    .filter((e) => e.isDirectory())
    .sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const files = (await readdir(join(root, entry.name))).sort()
    modules.push({ name: entry.name, files })
  }
  return modules
}

/** Groups of files that import each other in a loop (strongly connected parts of size > 1, or a self-import). */
export function findCycles(sources: readonly SourceFile[]): string[][] {
  const edges = new Map<string, string[]>()
  for (const source of sources) {
    edges.set(
      source.file,
      source.imports.filter((i) => i.target && !i.typeOnly).map((i) => i.target as string),
    )
  }
  let counter = 0
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const cycles: string[][] = []
  const visit = (node: string): void => {
    index.set(node, counter)
    low.set(node, counter)
    counter++
    stack.push(node)
    onStack.add(node)
    for (const next of edges.get(node) ?? []) {
      if (!edges.has(next)) continue
      if (!index.has(next)) {
        visit(next)
        low.set(node, Math.min(low.get(node) as number, low.get(next) as number))
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) as number, index.get(next) as number))
      }
    }
    if (low.get(node) === index.get(node)) {
      const group: string[] = []
      for (;;) {
        const top = stack.pop() as string
        onStack.delete(top)
        group.push(top)
        if (top === node) break
      }
      if (group.length > 1 || (edges.get(node) ?? []).includes(node)) cycles.push(group.sort())
    }
  }
  for (const node of edges.keys()) if (!index.has(node)) visit(node)
  return cycles.sort((a, b) => (a[0] as string).localeCompare(b[0] as string))
}
