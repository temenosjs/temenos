import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'

/** A table a module declares that `src/database/schema.ts` does not export. */
export interface MissingTable {
  /** The module's schema file, absolute. */
  readonly file: string
  readonly table: string
  /** The line that fixes it, for `src/database/schema.ts`. */
  readonly fix: string
}

const TABLE = /export\s+const\s+(\w+)\s*=\s*(?:pg|mysql|sqlite)Table\s*\(/g
const EXPORT_ALL = /export\s*\*\s*from\s*['"]([^'"]+)['"]/g
const EXPORT_NAMED = /export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g

async function schemaFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return []
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await schemaFiles(path)))
    else if (entry.name.endsWith('.schema.ts')) found.push(path)
  }
  return found
}

/** `../modules/loans/loans.schema` as a file path, whatever extension the import spells. */
const target = (index: string, specifier: string) =>
  resolve(dirname(index), specifier).replace(/\.(ts|js)$/, '')

/**
 * Tables declared in `<srcDir>/modules/**\/*.schema.ts` that `<srcDir>/database/schema.ts` does not
 * export. drizzle-kit reads only that file, so such a table would be left out of the migration.
 */
export async function missingTableExports(srcDir: string): Promise<MissingTable[]> {
  const index = join(srcDir, 'database', 'schema.ts')
  if (!existsSync(index)) return []
  const text = await readFile(index, 'utf8')
  const all = new Set([...text.matchAll(EXPORT_ALL)].map((m) => target(index, m[1] as string)))
  const named = new Map<string, Set<string>>()
  for (const m of text.matchAll(EXPORT_NAMED)) {
    const names = (m[1] as string)
      .split(',')
      .map(
        (part) =>
          part
            .trim()
            .split(/\s+as\s+/)[0]
            ?.trim() ?? '',
      )
      .filter(Boolean)
    const file = target(index, m[2] as string)
    named.set(file, new Set([...(named.get(file) ?? []), ...names]))
  }
  const missing: MissingTable[] = []
  for (const file of await schemaFiles(join(srcDir, 'modules'))) {
    const base = file.replace(/\.ts$/, '')
    if (all.has(base)) continue
    for (const m of (await readFile(file, 'utf8')).matchAll(TABLE)) {
      const table = m[1] as string
      if (named.get(base)?.has(table)) continue
      let specifier = relative(dirname(index), base).replaceAll('\\', '/')
      if (!specifier.startsWith('.')) specifier = `./${specifier}`
      missing.push({ file, table, fix: `export { ${table} } from '${specifier}'` })
    }
  }
  return missing
}
