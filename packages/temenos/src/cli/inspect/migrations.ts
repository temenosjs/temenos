import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface MigrationWarning {
  file: string
  line: number
  problem: string
}

const RULES: { test: RegExp; problem: string }[] = [
  {
    test: /\bDROP\s+TABLE\b/i,
    problem: 'drops a table: its data is gone, and code that still reads it breaks',
  },
  {
    test: /\bDROP\s+COLUMN\b/i,
    problem: 'drops a column: its data is gone, and a running old version of the app breaks',
  },
  {
    test: /\bALTER\s+COLUMN\b[^;]*\bTYPE\b/i,
    problem: 'changes a column type: rewrites the whole table under a lock',
  },
  {
    test: /\bSET\s+NOT\s+NULL\b/i,
    problem: 'adds NOT NULL: fails on existing NULLs and scans the table under a lock',
  },
  {
    test: /\bADD\s+COLUMN\b(?=[^;]*\bNOT\s+NULL\b)(?![^;]*\bDEFAULT\b)/i,
    problem: 'adds a NOT NULL column with no default: fails when the table has rows',
  },
  {
    test: /\bCREATE\s+(UNIQUE\s+)?INDEX\b(?!\s+CONCURRENTLY)/i,
    problem: 'creates an index without CONCURRENTLY: blocks writes while it builds on a big table',
  },
  { test: /\bRENAME\b/i, problem: 'renames something: a running old version of the app breaks' },
]

/** Statements of the SQL files in a drizzle-kit migrations folder that are risky on a live database. */
export async function scanMigrations(folder: string): Promise<MigrationWarning[]> {
  if (!existsSync(folder)) return []
  const out: MigrationWarning[] = []
  for (const file of (await readdir(folder)).filter((f) => f.endsWith('.sql')).sort()) {
    const lines = (await readFile(join(folder, file), 'utf8')).split('\n')
    lines.forEach((text, i) => {
      if (text.trimStart().startsWith('--')) return
      for (const rule of RULES)
        if (rule.test.test(text)) out.push({ file, line: i + 1, problem: rule.problem })
    })
  }
  return out
}

/** The `.sql` migration files of a folder, sorted. */
export async function migrationFiles(folder: string): Promise<string[]> {
  if (!existsSync(folder)) return []
  return (await readdir(folder)).filter((f) => f.endsWith('.sql')).sort()
}
