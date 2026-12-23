import { describe, expect, test } from 'bun:test'
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  ilike,
  inArray,
  isNull,
  not,
  or,
  relations,
  SQL,
  sql,
} from 'drizzle-orm'
import * as my from 'drizzle-orm/mysql-core'
import * as pg from 'drizzle-orm/pg-core'
import { drizzle as pgProxy } from 'drizzle-orm/pg-proxy'
import * as lite from 'drizzle-orm/sqlite-core'
import { writeSqlInOnePass } from '../src/sql-text'

writeSqlInOnePass()
const proto = SQL.prototype as unknown as Record<PropertyKey, unknown>
const ours = proto.buildQueryFromSourceParams
const drizzles = proto[Symbol.for('temenos.drizzle.sqlText')]

/** What Drizzle's own code and ours make of the same query. */
function both<T>(build: () => T): [T, T] {
  proto.buildQueryFromSourceParams = drizzles
  try {
    const expected = build()
    proto.buildQueryFromSourceParams = ours
    return [build(), expected]
  } finally {
    proto.buildQueryFromSourceParams = ours
  }
}

const shelf = pg.pgSchema('library')
const genre = pg.pgEnum('genre', ['novel', 'essay'])
const format = shelf.enum('format', ['paper', 'audio'])
const reversed = pg.customType<{ data: string; driverData: string }>({
  dataType: () => 'text',
  toDriver: (value) => sql`reverse(${value})`,
})
const books = pg.pgTable('books', {
  id: pg.serial('id').primaryKey(),
  title: pg.text().notNull(),
  shelfMark: pg.text(),
  genre: genre('genre'),
  tags: pg.text('tags').array(),
  details: pg.jsonb('details'),
  price: pg.numeric('price'),
  bought: pg.timestamp('bought', { withTimezone: true }),
  secret: reversed('secret'),
  code: pg.uuid('code').$defaultFn(() => '00000000-0000-4000-8000-000000000001'),
  changed: pg.timestamp('changed').$onUpdateFn(() => new Date(0)),
})
const loans = shelf.table('loans', {
  id: pg.serial('id').primaryKey(),
  bookId: pg.integer('book_id').references(() => books.id),
  member: pg.text('mem"ber'),
})
const novels = pg.pgView('novels').as((q) => q.select().from(books).where(eq(books.genre, 'novel')))
const late = shelf.view('late').as((q) => q.select({ id: loans.id }).from(loans))
const schema = {
  books,
  loans,
  bookLoans: relations(books, ({ many }) => ({ loans: many(loans) })),
  loanBook: relations(loans, ({ one }) => ({
    book: one(books, { fields: [loans.bookId], references: [books.id] }),
  })),
}
const db = pgProxy(async () => ({ rows: [] }), { schema, casing: 'snake_case' })
const other = pg.alias(books, 'other')

const day = new Date('2026-12-23T10:00:00Z')
const row = {
  title: "O'Hara",
  tags: ['a', 'b "c"'],
  details: { pages: 3, list: [1, null] },
  price: '3.50',
  bought: day,
  secret: 'x',
}

const queries: Record<string, () => { toSQL(): unknown }> = {
  'a plain select': () => db.select().from(books),
  'where, order, limit': () =>
    db
      .select({ id: books.id, upper: sql<string>`upper(${books.title})`.as('upper') })
      .from(books)
      .where(
        and(
          or(eq(books.id, 3), gt(books.price, '2')),
          not(ilike(books.title, '%x%')),
          isNull(books.shelfMark),
          inArray(books.genre, ['novel', 'essay']),
        ),
      )
      .orderBy(desc(sql`upper`), asc(books.id))
      .limit(5)
      .offset(10),
  'joins, aliases and another schema': () =>
    db
      .select()
      .from(books)
      .leftJoin(loans, eq(loans.bookId, books.id))
      .innerJoin(other, eq(other.id, books.id)),
  'a subquery, a common table and exists': () => {
    const sub = db
      .select({ bookId: loans.bookId, n: count().as('n') })
      .from(loans)
      .groupBy(loans.bookId)
      .as('sub')
    const recent = db.$with('recent').as(db.select().from(books).where(gt(books.bought, day)))
    return db
      .with(recent)
      .select()
      .from(recent)
      .leftJoin(sub, eq(sub.bookId, recent.id))
      .where(exists(db.select().from(loans).where(eq(loans.member, 'ann'))))
  },
  'a subquery as a value': () =>
    db
      .select()
      .from(books)
      .where(eq(books.id, db.select({ id: loans.bookId }).from(loans).limit(1))),
  views: () => db.select().from(novels).leftJoin(late, eq(late.id, novels.id)),
  'a union': () =>
    db
      .select({ id: books.id })
      .from(books)
      .union(db.select({ id: loans.id }).from(loans)),
  'an insert of several rows': () =>
    db
      .insert(books)
      .values([row, { title: 'Dune', genre: 'novel', shelfMark: null, details: null }])
      .returning(),
  'an upsert': () =>
    db
      .insert(books)
      .values(row)
      .onConflictDoUpdate({ target: books.id, set: { title: sql`excluded.title` } })
      .returning({ id: books.id, at: sql`now()` }),
  'an update': () => db.update(books).set({ title: 'x', tags: [] }).where(eq(books.id, 1)),
  'a delete': () => db.delete(loans).where(eq(loans.id, 1)).returning(),
  relations: () =>
    db.query.books.findMany({
      with: { loans: { with: { book: true }, limit: 2 } },
      where: (b, { eq }) => eq(b.title, 'Dune'),
    }),
}

test('there are two to compare', () => {
  expect(drizzles).toBeFunction()
  expect(ours).not.toBe(drizzles)
})

describe('queries written in one pass are Drizzle’s own', () => {
  for (const [name, build] of Object.entries(queries)) {
    test(name, () => {
      const [actual, expected] = both(() => build().toSQL())
      expect(actual).toEqual(expected)
    })
  }

  const dialect = new pg.PgDialect({ casing: 'snake_case' })
  const pieces: Record<string, () => SQL> = {
    'an empty query': () => sql``,
    'values as they are': () =>
      sql`${1} ${'a'} ${null} ${undefined} ${true} ${day} ${[1, [2, 'x']]} ${[]} ${{ a: 1 }}`,
    'values written into the text': () =>
      sql`${1} ${"it's"} ${null} ${true} ${{ a: "b'c" }} ${[1, 'x']} ${sql.param(day, books.bought)}`.inlineParams(),
    'an inlined part inside another': () =>
      sql`${1} ${sql`${2} ${sql`${'x'}`}`.inlineParams()} ${3}`,
    placeholders: () =>
      sql`${sql.placeholder('a')} ${sql.param(sql.placeholder('b'), books.id)} ${eq(books.id, sql.placeholder('c'))}`,
    'names, enums and raw text': () =>
      sql`${sql.identifier('we"ird')} ${genre} ${format} ${sql.raw('now()')} ${books} ${other} ${other.id} ${loans.member}`,
    'raw text that is not there': () =>
      sql`limit ${sql.raw(null as unknown as string)} offset ${sql.raw(undefined as unknown as string)}${sql.raw('')} ${sql.raw(0 as unknown as string)}`,
    'aliased expressions': () => sql`${sql`1`.as('one')} ${sql.join([sql`a`, sql`b`], sql`, `)}`,
    'a value its column turns into SQL': () => sql`${sql.param('x', books.secret)}`,
    'typed values': () =>
      sql`${sql.param('1', books.price)} ${sql.param({}, books.details)} ${sql.param(null, books.id)}`,
  }
  for (const [name, build] of Object.entries(pieces)) {
    test(name, () => {
      const [actual, expected] = both(() => dialect.sqlToQuery(build()))
      expect(actual).toEqual(expected)
    })
    test(`${name}, in an index`, () => {
      const [actual, expected] = both(() => dialect.sqlToQuery(build(), 'indexes'))
      expect(actual).toEqual(expected)
    })
  }

  test('MySQL and SQLite', () => {
    const mine = my.mysqlTable('books', { id: my.int('id').primaryKey(), title: my.text('ti`tle') })
    const theirs = lite.sqliteTable('books', {
      id: lite.integer('id').primaryKey(),
      read: lite.integer('read', { mode: 'boolean' }),
    })
    const where = () => [
      new my.MySqlDialect().sqlToQuery(
        sql`select ${mine.title} from ${mine} where ${eq(mine.id, 3)}`,
      ),
      new my.MySqlDialect().sqlToQuery(sql`${"a'b\\"}`.inlineParams()),
      new lite.SQLiteSyncDialect().sqlToQuery(
        sql`select ${theirs.read} from ${theirs} where ${eq(theirs.read, true)}`,
      ),
    ]
    const [actual, expected] = both(where)
    expect(actual).toEqual(expected)
  })

  test('an encoder that throws, throws the same', () => {
    const broken = () => dialect.sqlToQuery(sql`${sql.param('x', getTableColumns(books).bought)}`)
    expect(() => both(broken)).toThrow()
    proto.buildQueryFromSourceParams = ours
    expect(broken).toThrow()
  })
})
