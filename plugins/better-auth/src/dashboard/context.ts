// The parts of Better Auth's context (`auth.$context`, better-auth 1.7) the dashboard uses.

export type Row = Record<string, unknown>

export interface Field {
  defaultValue?: unknown
  type: string | readonly string[]
  required?: boolean
  returned?: boolean
  references?: { model: string; field: string }
  validator?: {
    input?: {
      '~standard': {
        validate(value: unknown): StandardResult | Promise<StandardResult>
      }
    }
  }
}

interface StandardResult {
  value?: unknown
  issues?: readonly { message: string }[]
}

export interface Where {
  field: string
  value: string | number | boolean | string[] | Date | null
  operator?: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'contains'
  connector?: 'AND' | 'OR'
  mode?: 'insensitive'
}

export interface Plugin {
  id: string
  options?: Record<string, unknown>
}

export interface AuthContext {
  appName: string
  options: {
    emailAndPassword?: {
      enabled?: boolean
      sendResetPassword?: unknown
      minPasswordLength?: number
      requireEmailVerification?: boolean
      disableSignUp?: boolean
    }
    emailVerification?: { sendVerificationEmail?: unknown }
    session?: { expiresIn?: number }
    plugins?: readonly Plugin[]
    advanced?: { database?: { generateId?: unknown } }
  }
  tables: Record<string, { modelName: string; fields: Record<string, Field> }>
  socialProviders: readonly { id: string; name: string }[]
  password: { hash(password: string): Promise<string> }
  adapter: {
    /** Which Better Auth adapter it is, for example `mongodb-adapter`. */
    id?: string
    findMany(query: {
      model: string
      where?: Where[]
      limit?: number
      offset?: number
      sortBy?: { field: string; direction: 'asc' | 'desc' }
    }): Promise<Row[]>
    count(query: { model: string; where?: Where[] }): Promise<number | string>
    delete(query: { model: string; where: Where[] }): Promise<unknown>
    deleteMany(query: { model: string; where: Where[] }): Promise<unknown>
  }
  internalAdapter: {
    createUser(user: Row): Promise<Row | null>
    linkAccount(account: Row): Promise<unknown>
    findUserById(id: string): Promise<Row | null>
    findUserByEmail(email: string): Promise<{ user: Row } | null>
    updateUser(id: string, data: Row): Promise<Row | null>
    deleteUser(id: string): Promise<unknown>
    listSessions(userId: string): Promise<Row[]>
    deleteSession(token: string): Promise<unknown>
    deleteUserSessions(userId: string): Promise<unknown>
    findAccounts(userId: string): Promise<Row[]>
    deleteAccount(id: string): Promise<unknown>
  }
}

/** An endpoint of `auth.api`, called on the server. */
export type ApiCall = (input: { body?: unknown; headers?: Headers }) => Promise<unknown>

export const pluginOf = (context: AuthContext, id: string): Plugin | undefined =>
  context.options.plugins?.find((plugin) => plugin.id === id)
