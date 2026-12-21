import { describe, expect, it } from 'bun:test'
import {
  catalogOf,
  type DbObject,
  judgeApplied,
  migrationSignatures,
} from '../src/cli/inspect/migration-objects'

// drizzle-kit's Postgres output, as it writes it
const M0 = `CREATE TABLE "books" (
\t"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "books_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
\t"title" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "members" (
\t"id" text PRIMARY KEY NOT NULL
);
`
const M1 = `ALTER TABLE "books" ADD COLUMN "subtitle" text;--> statement-breakpoint
ALTER TABLE "books" ADD CONSTRAINT "books_title_unique" UNIQUE("title");`
const M2 = `CREATE INDEX "books_title_idx" ON "books" USING btree ("title");`
const M3 = `ALTER TABLE "books" DROP COLUMN "subtitle";--> statement-breakpoint
ALTER TABLE "members" RENAME TO "patrons";`

const t = (table: string, column?: string): DbObject =>
  column === undefined ? { schema: 'public', table } : { schema: 'public', table, column }

describe('migrationSignatures', () => {
  it('names what each migration leaves behind and takes away', () => {
    const s = migrationSignatures([M0, M1, M2, M3])
    expect(s[0]).toEqual({ present: [t('books'), t('members')], absent: [] })
    // a constraint is not a column
    expect(s[1]).toEqual({ present: [t('books', 'subtitle')], absent: [] })
    expect(s[2]).toEqual({ present: [], absent: [] })
    expect(s[3]?.present).toEqual([t('patrons')])
    expect(s[3]?.absent).toEqual(expect.arrayContaining([t('books', 'subtitle'), t('members')]))
  })

  it('reads schemas, bare names, IF EXISTS, comments and column renames', () => {
    const s = migrationSignatures([
      `-- CREATE TABLE "ignored" ();\nCREATE TABLE IF NOT EXISTS "lib"."loans" ("id" text);\nCREATE TABLE Fines (id text);`,
      `ALTER TABLE "lib"."loans" RENAME COLUMN "id" TO "loan_id";\nDROP TABLE IF EXISTS "fines" CASCADE;`,
    ])
    expect(s[0]?.present).toEqual([{ schema: 'lib', table: 'loans' }, t('fines')])
    expect(s[1]?.present).toEqual([{ schema: 'lib', table: 'loans', column: 'loan_id' }])
    expect(s[1]?.absent).toEqual(
      expect.arrayContaining([{ schema: 'lib', table: 'loans', column: 'id' }, t('fines')]),
    )
  })

  it('leaves out what a later migration changed again', () => {
    const s = migrationSignatures([
      `CREATE TABLE "books" ("id" text);`,
      `ALTER TABLE "books" ADD COLUMN "isbn" text;`,
      `ALTER TABLE "books" DROP COLUMN "isbn";`,
    ])
    // the snapshot after the second migration still has isbn: the third has not run there
    expect(s[1]?.present).toEqual([t('books', 'isbn')])
    expect(s[2]).toEqual({ present: [], absent: [t('books', 'isbn')] })
  })
})

describe('judgeApplied', () => {
  const signatures = migrationSignatures([M0, M1, M2, M3])
  const db = (...objects: DbObject[]) => catalogOf(objects)

  it('finds the last migration the catalog shows in full', () => {
    expect(judgeApplied(signatures, db())).toEqual({ applied: 0, unsure: 0 })
    expect(judgeApplied(signatures, db(t('books'), t('members')))).toEqual({
      applied: 1,
      unsure: 0,
    })
    // after M1, M2 (an index only) may or may not be applied
    expect(judgeApplied(signatures, db(t('books'), t('members'), t('books', 'subtitle')))).toEqual({
      applied: 2,
      unsure: 1,
    })
    expect(judgeApplied(signatures, db(t('books'), t('patrons')))).toEqual({
      applied: 4,
      unsure: 0,
    })
  })

  it('counts a migration that only partly shows as not applied', () => {
    expect(judgeApplied(signatures, db(t('books')))).toEqual({ applied: 0, unsure: 0 })
  })

  it('does not count trailing migrations with nothing to see as unsure once a later one is missing', () => {
    const s = migrationSignatures([M0, M2, M1, M2])
    expect(judgeApplied(s, db(t('books'), t('members')))).toEqual({ applied: 1, unsure: 1 })
  })
})
