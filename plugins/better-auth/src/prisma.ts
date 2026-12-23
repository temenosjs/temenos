/**
 * Better Auth on Prisma 8. Better Auth's own `better-auth/adapters/prisma` is for clients made by
 * `prisma generate`, so up to Prisma 7.
 */
import { all, and, not, or } from '@prisma/orm-postgres/orm-client'
import { BetterAuthError, type BetterAuthOptions } from 'better-auth'
import { type CleanedWhere, createAdapterFactory, type DBAdapter } from 'better-auth/adapters'
import { Database, provider, transaction } from 'temenos'
import { createSchema, modelOf } from './prisma-schema'

/** What the adapter needs from a Prisma 8 client (what `postgres()` of `@prisma/orm-postgres/runtime` answers). */
export interface PrismaAuthClient {
  // biome-ignore lint/suspicious/noExplicitAny: the models depend on the contract
  readonly orm: { readonly public: any }
  transaction<T>(
    // biome-ignore lint/suspicious/noExplicitAny: Prisma's transaction type depends on the contract
    fn: (tx: any) => PromiseLike<T>,
  ): Promise<T>
}

type Condition = ReturnType<typeof not>
/** The fields of a model inside `where()`, `select()` and `orderBy()`. */
// biome-ignore lint/suspicious/noExplicitAny: the fields depend on the contract
type Fields = Record<string, any>
type Row = Record<string, unknown>

/** Better Auth's names for the model and the fields, with its own (`modelKey`) for looking them up. */
interface Target {
  model: string
  modelKey?: string | undefined
  where?: CleanedWhere[] | undefined
}

/**
 * Stores Better Auth's users, sessions and accounts through your Prisma 8 client. Give it the client
 * from `database()`: what Better Auth writes inside `transaction()` is then saved or undone with the
 * rest. A sign-up saves the user and the password together, or neither.
 *
 * On Prisma 7 use `prismaAdapter` from `better-auth/adapters/prisma`.
 *
 * @example
 * // src/auth/auth.ts
 * import { prismaAdapter } from '@temenosjs/better-auth/prisma'
 * import { betterAuth } from 'better-auth'
 *
 * export const auth = betterAuth({
 *   database: prismaAdapter(db),
 *   emailAndPassword: { enabled: true },
 * })
 */
export function prismaAdapter(
  db: PrismaAuthClient,
): (options: BetterAuthOptions) => DBAdapter<BetterAuthOptions> {
  return (options) => {
    // Better Auth then reads a session and its user with two queries, which needs no relations in the
    // contract. With its option for joins on, it would expect this adapter to join.
    const { advanced } = options
    const own: BetterAuthOptions = {
      ...options,
      advanced: { ...advanced, database: { ...advanced?.database, joins: false } },
    }
    return adapterOn(db, (run) => inTransaction(db, (on) => run(adapterOn(on, false)(own))))(own)
  }
}

/** `transaction()` of the app when it runs on this client, so its events and hooks follow the commit. */
function inTransaction<T>(
  db: PrismaAuthClient,
  fn: (on: PrismaAuthClient) => Promise<T>,
): Promise<T> {
  return isDatabaseOfApp(db)
    ? (transaction(() => fn(db)) as Promise<T>)
    : db.transaction((tx) => fn(tx))
}

function isDatabaseOfApp(db: PrismaAuthClient): boolean {
  try {
    return provider(Database).client === db
  } catch {
    return false // outside a request or job: a script, a test
  }
}

type AdapterFactoryConfig = Parameters<typeof createAdapterFactory>[0]['config']

function adapterOn(db: PrismaAuthClient, transaction: AdapterFactoryConfig['transaction']) {
  return createAdapterFactory({
    config: {
      adapterId: 'temenos-prisma',
      adapterName: 'Temenos Prisma 8 Adapter',
      supportsArrays: true,
      // Better Auth counts in numbers; a BigInt column of Prisma takes and answers a bigint
      customTransformInput: ({ data, fieldAttributes }) =>
        fieldAttributes?.bigint && typeof data === 'number' ? BigInt(data) : data,
      customTransformOutput: ({ data }) => (typeof data === 'bigint' ? Number(data) : data),
      transaction,
    },
    adapter: ({ getFieldName, getFieldAttributes, options }) => {
      /** The rows of a model that match: `db.orm.public.User` for Better Auth's `user`. */
      const rows = ({ model, modelKey = model, where = [] }: Target) => {
        const name = modelOf(model)
        const collection = db.orm.public[name]
        if (!collection) {
          throw new BetterAuthError(
            `Better Auth stores "${model}" in a model ${name}, which is not in your Prisma contract. Add the model to prisma/schema.prisma, then run \`bunx prisma contract emit\` and \`tmn db generate\`.`,
          )
        }
        if (where.length === 0) return collection
        return collection.where((fields: Fields) => {
          const test = (w: CleanedWhere): Condition =>
            condition(fields[getFieldName({ model: modelKey, field: w.field })], w)
          const every = where.filter((w) => w.connector !== 'OR').map(test)
          const some = where.filter((w) => w.connector === 'OR').map(test)
          return and(...every, ...(some.length > 0 ? [or(...some)] : []))
        })
      }

      /**
       * At most one of the matching rows, still with every condition: a statement that changes it
       * checks them again, so of two requests at the same moment only one gets it.
       */
      const one = async (target: Target) => {
        const { model, modelKey = model, where = [] } = target
        if (where.length === 0) return null
        const matching = rows(target)
        const unique = where.some(
          (w) =>
            w.connector !== 'OR' &&
            w.operator === 'eq' &&
            w.mode !== 'insensitive' &&
            w.value !== null &&
            (w.field === 'id' || getFieldAttributes({ model: modelKey, field: w.field })?.unique),
        )
        if (unique) return matching
        const id = getFieldName({ model: modelKey, field: 'id' })
        const found: Row | null = await matching.select(id).first()
        return found && matching.where((fields: Fields) => fields[id].eq(found[id]))
      }

      const change = async <T>(target: Target, data: unknown): Promise<T | null> => {
        const row = await one(target)
        return row ? ((await row.updateAll(data))[0] ?? null) : null
      }

      return {
        createSchema: (wanted) => createSchema(wanted, options),
        create: ({ model, data }) => rows({ model }).create(data),

        findOne: ({ select, modelKey, model, where }) => {
          const matching = rows({ model, modelKey, where })
          return columns(matching, select, (field) =>
            getFieldName({ model: modelKey ?? model, field }),
          ).first()
        },

        async findMany({ model, modelKey = model, where, limit, offset, sortBy, select }) {
          const name = (field: string) => getFieldName({ model: modelKey, field })
          let found = columns(rows({ model, modelKey, where }), select, name)
          if (sortBy) {
            const field = name(sortBy.field)
            found = found.orderBy((fields: Fields) =>
              sortBy.direction === 'desc' ? fields[field].desc() : fields[field].asc(),
            )
          }
          if (offset) found = found.offset(offset)
          return await found.limit(limit || 100).all()
        },

        async count(target) {
          const { n } = await rows(target).aggregate((a: Fields) => ({ n: a.count() }))
          return Number(n)
        },

        update: ({ update, ...target }) => change(target, update),
        updateMany: ({ update, ...target }) =>
          everyRow(rows(target), target).updateAndCount(update),

        async delete(target) {
          await everyRow(rows(target), target).deleteAndCount()
        },
        deleteMany: (target) => everyRow(rows(target), target).deleteAndCount(),

        async consumeOne(target) {
          const row = await one(target)
          return row ? ((await row.deleteAll())[0] ?? null) : null
        },

        incrementOne: ({ increment, set, ...target }) =>
          change(target, (fields: Fields, { fns }: Fields) => ({
            ...set,
            ...Object.fromEntries(
              Object.entries(increment).map(([field, by]) => [
                field,
                fns.raw`${fields[field]} + ${by}`.returns(fields[field].returnType.codecId),
              ]),
            ),
          })),
      }
    },
  })
}

/** Prisma refuses to change rows without a condition; Better Auth means every row then. */
// biome-ignore lint/suspicious/noExplicitAny: a collection's type depends on the contract
function everyRow(collection: any, { where = [] }: Target) {
  return where.length === 0 ? collection.where(all()) : collection
}

// biome-ignore lint/suspicious/noExplicitAny: a collection's type depends on the contract
function columns(collection: any, select: string[] | undefined, name: (field: string) => string) {
  return select?.length ? collection.select(...select.map(name)) : collection
}

const likeText = (value: unknown) => String(value).replace(/[\\%_]/g, '\\$&')

/** One condition of Better Auth on one field. */
// biome-ignore lint/suspicious/noExplicitAny: a field's type depends on the contract
function condition(field: any, { operator, value, mode }: CleanedWhere): Condition {
  const anyCase = mode === 'insensitive'
  const like = (pattern: string) => (anyCase ? field.ilike(pattern) : field.like(pattern))
  const same = (one: unknown) =>
    anyCase && typeof one === 'string' ? field.ilike(likeText(one)) : field.eq(one)
  const among = () => {
    const values = (Array.isArray(value) ? value : [value]).filter((one) => one != null)
    return anyCase && values.length > 0 ? or(...values.map(same)) : field.in(values)
  }
  switch (operator) {
    case 'eq':
      return value === null ? field.isNull() : same(value)
    case 'ne':
      return value === null ? field.isNotNull() : not(same(value))
    case 'in':
      return among()
    case 'not_in':
      return not(among())
    case 'contains':
      return like(`%${likeText(value)}%`)
    case 'starts_with':
      return like(`${likeText(value)}%`)
    case 'ends_with':
      return like(`%${likeText(value)}`)
    default:
      return field[operator ?? 'eq'](value)
  }
}
