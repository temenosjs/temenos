import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Dialect } from '../dialect'

export interface MigrationWarning {
  file: string
  line: number
  problem: string
}

interface Rule {
  test: RegExp
  problem: string
}

const COMMON: Rule[] = [
  {
    test: /\bDROP\s+TABLE\b/i,
    problem: 'drops a table: its data is gone, and code that still reads it breaks',
  },
  {
    test: /\bDROP\s+COLUMN\b/i,
    problem: 'drops a column: its data is gone, and a running old version of the app breaks',
  },
  {
    test: /\bADD\s+COLUMN\b(?=[^;]*\bNOT\s+NULL\b)(?![^;]*\bDEFAULT\b)/i,
    problem: 'adds a NOT NULL column with no default: fails when the table has rows',
  },
  { test: /\bRENAME\b/i, problem: 'renames something: a running old version of the app breaks' },
]

const RULES: Record<Dialect, Rule[]> = {
  postgres: [
    ...COMMON,
    {
      test: /\bALTER\s+COLUMN\b[^;]*\bTYPE\b/i,
      problem: 'changes a column type: rewrites the whole table under a lock',
    },
    {
      test: /\bSET\s+NOT\s+NULL\b/i,
      problem: 'adds NOT NULL: fails on existing NULLs and scans the table under a lock',
    },
    {
      test: /\bCREATE\s+(UNIQUE\s+)?INDEX\b(?!\s+CONCURRENTLY)/i,
      problem:
        'creates an index without CONCURRENTLY: blocks writes while it builds on a big table',
    },
  ],
  mysql: [
    ...COMMON,
    {
      test: /\b(MODIFY|CHANGE)\s+COLUMN\b/i,
      problem: 'changes a column: can rebuild the whole table, and a type change can cut data',
    },
  ],
  sqlite: [
    ...COMMON,
    {
      test: /\bCREATE\s+TABLE\s+[`"]?__new_/i,
      problem: 'rebuilds the table: SQLite cannot alter it in place, so every row is copied',
    },
  ],
}

/** Statements of the SQL files in a drizzle-kit migrations folder that are risky on a live database. */
export async function scanMigrations(
  folder: string,
  dialect: Dialect = 'postgres',
): Promise<MigrationWarning[]> {
  if (!existsSync(folder)) return []
  const out: MigrationWarning[] = []
  for (const file of (await readdir(folder)).filter((f) => f.endsWith('.sql')).sort()) {
    const text = await readFile(join(folder, file), 'utf8')
    // SQLite rebuilds a table as create `__new_x`, copy, drop `x`, rename: that drop is not a data loss
    const rebuilt = new Set(
      dialect === 'sqlite'
        ? [...text.matchAll(/CREATE\s+TABLE\s+[`"]?__new_(\w+)/gi)].map((m) => m[1])
        : [],
    )
    // an index on a table the same migration creates builds on an empty table: nothing to block
    const created = new Set(
      [...text.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?\w+"?\.)?"?(\w+)"?/gi)].map(
        (m) => m[1],
      ),
    )
    text.split('\n').forEach((line, i) => {
      if (line.trimStart().startsWith('--')) return
      const indexed = /\bINDEX\b[^;]*?\bON\s+(?:"?\w+"?\.)?"?(\w+)"?/i.exec(line)?.[1]
      const dropped = /\bDROP\s+TABLE\s+[`"]?(\w+)/i.exec(line)?.[1]
      const renamedNew = /\bRENAME\s+TO\b/i.test(line) && /__new_/.test(line)
      for (const rule of RULES[dialect]) {
        if (!rule.test.test(line)) continue
        if (dropped && rebuilt.has(dropped) && rule.problem.startsWith('drops a table')) continue
        if (renamedNew && rule.problem.startsWith('renames')) continue
        if (indexed && created.has(indexed) && rule.problem.startsWith('creates an index')) continue
        out.push({ file, line: i + 1, problem: rule.problem })
      }
    })
  }
  return out
}

/** The `.sql` migration files of a folder, sorted. */
export async function migrationFiles(folder: string): Promise<string[]> {
  if (!existsSync(folder)) return []
  return (await readdir(folder)).filter((f) => f.endsWith('.sql')).sort()
}
