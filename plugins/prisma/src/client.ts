/** The raw-query methods the stores need; a Prisma 7 client and its transaction handle have them. */
export interface RawExecutor {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>
}

/**
 * What the plugin needs from a Prisma 7 client (a `PrismaClient` made with a driver adapter): interactive
 * transactions and raw queries. Both a client and a transaction handle have the raw methods.
 */
export interface PrismaClientLike extends RawExecutor {
  $transaction<T>(
    // biome-ignore lint/suspicious/noExplicitAny: Prisma's transaction handle type is generated per schema
    fn: (tx: any) => Promise<T>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<T>
}

/**
 * What the plugin needs from a Prisma 8 client (what `postgres()` of `@prisma/orm-postgres/runtime`
 * answers): transactions, and raw SQL to run.
 */
export interface Prisma8ClientLike {
  transaction<T>(
    // biome-ignore lint/suspicious/noExplicitAny: Prisma's transaction type depends on the contract
    fn: (tx: any) => PromiseLike<T>,
    options?: { timeout?: number },
  ): Promise<T>
  // biome-ignore lint/suspicious/noExplicitAny: a plan's type depends on the contract
  query(plan: any): PromiseLike<unknown>
  // biome-ignore lint/suspicious/noExplicitAny: a plan's type depends on the contract
  execute(plan: any): PromiseLike<{ affectedRows: number }>
  // biome-ignore lint/suspicious/noExplicitAny: the tag's types depend on the contract
  readonly raw: { readonly sql: any }
}

/** A client of Prisma 8, not of 7. */
export function isPrisma8(
  client: PrismaClientLike | Prisma8ClientLike,
): client is Prisma8ClientLike {
  return !('$transaction' in client)
}

/** Gives the raw methods for the open transaction `tx`, or for the client without one. */
export type RawSource = (tx?: unknown) => RawExecutor

/** The two raw methods on Prisma 8. */
export function prisma8Raw(client: Prisma8ClientLike): RawSource {
  return (tx) => {
    const on = (tx as Prisma8ClientLike | undefined) ?? client
    return {
      async $queryRawUnsafe<T>(text: string, ...values: unknown[]) {
        // Prisma 8 wants the type of every column. One jsonb column holds any row, in the same order.
        const statement = tagged(on, `with q as (${text}) select to_jsonb(q) as row from q`, values)
        const rows = (await on.query(statement.returnsRow({ row: 'pg/jsonb@1' }).build())) as {
          row: unknown
        }[]
        return rows.map((r) => r.row) as T
      },
      async $executeRawUnsafe(text, ...values) {
        const { affectedRows } = await on.execute(tagged(on, text, values).affectedCount().build())
        return affectedRows
      },
    }
  }
}

/**
 * SQL with `$1` parameters as a call of Prisma 8's `raw.sql` tag, which takes the text between the
 * values. The tag refuses `null`, so a null is written out.
 */
function tagged(client: Prisma8ClientLike, text: string, values: readonly unknown[]) {
  const parts = ['']
  const parameters: unknown[] = []
  for (const [i, piece] of text.split(/\$(\d+)/).entries()) {
    if (i % 2 === 0) {
      parts[parts.length - 1] += piece
      continue
    }
    const value = values[Number(piece) - 1] ?? null
    if (value === null) parts[parts.length - 1] += 'null'
    else {
      parameters.push(value)
      parts.push('')
    }
  }
  return client.raw.sql(Object.assign(parts, { raw: parts }), ...parameters)
}
