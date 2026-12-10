import { type Column, eq, getTableColumns, type Table } from 'drizzle-orm'
import { currentUser } from 'temenos'

/** Deterministic stand-in data: the same `seq` always gives the same values, so tests repeat. */
export interface Fake {
  /** `member-7@example.test` */
  email(): string
  /** `Member 7` */
  name(): string
  /** An E.164 Indian number. */
  phone(): string
  /** `word-7 word-8 …` */
  words(count?: number): string
  /** A whole number in the range (inclusive). */
  int(min: number, max: number): number
  /** A date `days` from now (negative for the past). */
  date(days?: number): Date
}

export interface FactoryArgs {
  /** 1 for the first row this factory makes, 2 for the next, and so on. */
  seq: number
  fake: Fake
  /** The logged-in user, when the factory runs inside a request or job. */
  user: ReturnType<typeof currentUser>
}

function fakeFor(seq: number): Fake {
  return {
    email: () => `member-${seq}@example.test`,
    name: () => `Member ${seq}`,
    phone: () => `+9198${String(76543000 + seq).slice(0, 8)}`,
    words: (count = 3) => Array.from({ length: count }, (_, i) => `word-${seq + i}`).join(' '),
    int: (min, max) => min + (seq % Math.max(1, max - min + 1)),
    date: (days = 0) => new Date(Date.now() + days * 86_400_000),
  }
}

/** The part of a Drizzle client a factory uses. */
interface FactoryClient {
  insert(table: Table): {
    values(rows: Record<string, unknown>[]): { returning(): PromiseLike<Record<string, unknown>[]> }
  }
  select(): {
    from(table: Table): { where(c: unknown): PromiseLike<Record<string, unknown>[]> }
  }
}

export interface Factory<Row> {
  /** Inserts one row; anything in `overrides` wins over the builder. */
  create(overrides?: Partial<Row>): Promise<Row>
  /** Inserts `count` rows, each with its own `seq`. */
  createMany(count: number, overrides?: Partial<Row>): Promise<Row[]>
  /** Reads the row again from the database, for after something changed it. */
  reload(row: Row): Promise<Row>
  /** Builds the values without inserting them. */
  build(overrides?: Partial<Row>): Partial<Row>
}

/**
 * Test data for one table: a builder for the boring fields, and `overrides` for the ones the test
 * is about. Pass the `db` you wrapped with `database()`, so rows join an open `transaction()` —
 * which is how `testApp({ database: 'rollback' })` undoes them.
 *
 * @example
 * import { defineFactory } from '@temenos/drizzle'
 *
 * export const memberFactory = defineFactory(db, members, ({ seq, fake }) => ({
 *   email: fake.email(),
 *   name: fake.name(),
 * }))
 *
 * const member = await memberFactory.create({ name: 'Ann' })
 * const three = await memberFactory.createMany(3)
 */
export function defineFactory<T extends Table, Row = T['$inferSelect']>(
  db: unknown,
  table: T,
  build: (args: FactoryArgs) => Partial<T['$inferInsert']>,
): Factory<Row> {
  let seq = 0
  const client = () => db as FactoryClient
  const values = (overrides?: Partial<Row>) => {
    seq += 1
    return { ...build({ seq, fake: fakeFor(seq), user: currentUser() }), ...overrides }
  }
  const primaryKey = () => {
    const columns = getTableColumns(table) as Record<string, Column>
    for (const [key, column] of Object.entries(columns)) {
      if ((column as unknown as { primary?: boolean }).primary) return { key, column }
    }
    throw new Error(
      `defineFactory() needs a primary key for reload(), and this table has none. Use create() only, or add one.`,
    )
  }

  return {
    build: (overrides) => values(overrides) as Partial<Row>,
    async create(overrides) {
      const [row] = await client()
        .insert(table)
        .values([values(overrides) as Record<string, unknown>])
        .returning()
      return row as Row
    },
    async createMany(count, overrides) {
      if (count < 1) return []
      const rows = Array.from({ length: count }, () => values(overrides) as Record<string, unknown>)
      return (await client().insert(table).values(rows).returning()) as Row[]
    },
    async reload(row) {
      const { key, column } = primaryKey()
      const [fresh] = await client()
        .select()
        .from(table)
        .where(eq(column, (row as Record<string, unknown>)[key]))
      if (!fresh) throw new Error('reload(): the row is no longer in the database')
      return fresh as Row
    },
  }
}
