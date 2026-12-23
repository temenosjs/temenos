const REDACTED = '[REDACTED]'
const MAX_DEPTH = 8
/** Written in place of a value that threw when it was read. */
const UNREADABLE = '[Unreadable]'

/**
 * Whole names that are never logged, whatever the schemas say. Compared lower-cased with `-` and
 * `_` removed, so `Set-Cookie`, `x-api-key` and `access_token` are all covered. Names written in
 * several words are judged word by word as well (`builtinHidden`).
 */
const ALWAYS = new Set([
  'password',
  'passwd',
  'secret',
  'clientsecret',
  'privatekey',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'authtoken',
  'sessiontoken',
  'csrftoken',
  'xsrftoken',
  'xcsrftoken',
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'apikey',
  'xapikey',
  'sid',
  'sessionid',
  'connectionstring',
  'cardnumber',
  'passcode',
  'secretkey',
])
/** A name that ends in one of these, however it is joined (`userpassword`, `bearertoken`). */
const ENDINGS = ['password', 'passwd', 'secret', 'token', 'apikey', 'privatekey']

/** A word that makes a name sensitive wherever it stands in it: `newPassword`, `x-hub-signature-256`. */
const WORDS = new Set([
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'passcode',
  'secret',
  'authorization',
  'signature',
  'credential',
  'credentials',
  'otp',
  'totp',
  'cvv',
  'cvc',
  'dsn',
  'ssn',
])
/** A word that makes a name sensitive when it is the last one: `resetToken` yes, `tokenCount` no. */
const LAST_WORDS = new Set(['token', 'cookie', 'jwt', 'bearer', 'sig', 'pin'])
/** `key` after one of these is a credential (`apiKey`, `x-api-key`, `signing_key`); `cacheKey` is not. */
const KEY_OWNERS = new Set([
  'api',
  'private',
  'secret',
  'encryption',
  'signing',
  'access',
  'subscription',
  'master',
])
/** What may follow such a key and make it a harmless label: `apiKeyId`, `accessKeyId`. */
const LABELS = new Set(['id', 'ids', 'name', 'prefix', 'count', 'hint'])
/** `code` after one of these is a one-time credential: `verificationCode`, `recovery_codes`. */
const CODE_OWNERS = new Set([
  'verification',
  'recovery',
  'backup',
  'reset',
  'security',
  'auth',
  'access',
  'pin',
  'pass',
  'mfa',
  'confirmation',
  'invite',
])
/** After `session`: `sessionId`, `session_key`. A field named just `session` is walked, not hidden. */
const SESSION_PARTS = new Set(['id', 'token', 'key', 'secret'])

const normalise = (key: string) => {
  const lower = key.toLowerCase()
  return lower.includes('-') || lower.includes('_') ? lower.replace(/[-_]/g, '') : lower
}

/** The words of a name: `newPassword`, `new_password`, `X-New-Password` are all `new`, `password`. */
const WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g

/**
 * Whether a field name is one of the built-in sensitive names. Judged by whole words, never by a
 * piece of a word: `secretKey` and `client_secret` are hidden, `secretary`, `author`, `keyboard`
 * and `maxTokens` are not.
 */
function builtinHidden(key: string): boolean {
  // a very long name is judged by its ending alone: splitting it into words is not worth the time
  const joined = normalise(key.length > 128 ? key.slice(-128) : key)
  if (ALWAYS.has(joined)) return true
  for (const ending of ENDINGS) if (joined.endsWith(ending)) return true
  if (key.length > 128) return false
  const words = key.match(WORD)
  if (!words) return false
  // a trailing number is not a word of its own: `password2`, `token_1`
  let last = words.length - 1
  while (last > 0 && /^[0-9]+$/.test(words[last] as string)) last--
  for (let i = 0; i <= last; i++) {
    const word = (words[i] as string).toLowerCase()
    if (WORDS.has(word)) return true
    if (i === last && LAST_WORDS.has(word)) return true
    if (i === 0) continue
    const before = (words[i - 1] as string).toLowerCase()
    if (word === 'key' && KEY_OWNERS.has(before)) {
      const after = words[i + 1]?.toLowerCase()
      if (after === undefined || !LABELS.has(after)) return true
    }
    if ((word === 'code' || word === 'codes') && CODE_OWNERS.has(before)) return true
    if (before === 'session' && SESSION_PARTS.has(word)) return true
    if (before === 'card' && word === 'number') return true
    if (before === 'connection' && word === 'string') return true
  }
  return false
}

/** Values of `secret: true` environment variables; shared because the environment is process-wide. */
const secretValues = new Set<string>()

/** Registers a secret so any log line containing it has it removed. Short values are ignored (too many false hits). */
export function registerSecretValue(value: string): void {
  if (value.length >= 6) secretValues.add(value)
}

/**
 * Text a database or a client library is known to put values into, wherever the text ended up (an
 * error message copied into another error, a string field). An error that still is the driver's
 * own object is handled by its fields instead (`safeErrorMessage`), which does not depend on wording.
 */
const VALUE_TEXT: [marker: string, RegExp, string][] = [
  // `Key (email)=(ann@example.com) already exists`: keep the column, drop the value (it may hold `)`)
  ['Key (', /(Key \([^)\n]*\)=)\(.*\)/g, `$1(${REDACTED})`],
  ['Failing row contains (', /(Failing row contains )\(.*\)/g, `$1(${REDACTED})`],
  // a query that failed, as Drizzle reports it: the statement, then every value it was run with
  ['\nparams: ', /(\nparams: )[\s\S]*?(?=\n {4}at |$)/g, `$1${REDACTED}`],
  // the database quotes the value it could not read
  ['invalid input syntax for ', /(invalid input syntax for [^:\n]+: ).*/g, `$1${REDACTED}`],
  ['invalid input value for ', /(invalid input value for [^:\n]+: ).*/g, `$1${REDACTED}`],
  [' out of range', /(value )".*"( is out of range)/g, `$1"${REDACTED}"$2`],
  [' out of range: ', /( out of range: ).*/g, `$1${REDACTED}`],
  [' in tsquery: ', /( in tsquery: ).*/g, `$1${REDACTED}`],
  ['does not contain key ', /(does not contain key ).*/g, `$1${REDACTED}`],
  ['Token "', /(Token )".*"( is invalid)/g, `$1"${REDACTED}"$2`],
  ['Duplicate entry ', /(Duplicate entry )'.*'( for key)/g, `$1'${REDACTED}'$2`],
  ['dup key: ', /(dup key: ).*/g, `$1${REDACTED}`],
  // a credential written out as a header value
  ['Bearer ', /\b(Bearer )[A-Za-z0-9._~+/=-]{16,}/g, `$1${REDACTED}`],
  ['Basic ', /\b(Basic )[A-Za-z0-9+/=]{16,}/g, `$1${REDACTED}`],
]
/** The password of an address: `postgres://app:...@db/library`. It runs to the last `@` before the path. */
const ADDRESS_PASSWORD = /(:\/\/[^\s:/?#@]*):[^\s/?#]+@/g
/** Shorter than this, a string cannot hold any of the above (the shortest is `://u:p@h`). */
const SHORTEST = 8
/** Longer than this, a text is cut before it is searched (and logged). */
const LONGEST = 16_384

export function scrubSecrets(text: string): string {
  let result = text
  for (const secret of secretValues) {
    if (result.includes(secret)) result = result.split(secret).join(REDACTED)
  }
  if (result.length < SHORTEST) return result
  // The patterns below look back over a line for each marker they meet, so a very long text made of
  // markers would cost far more than its length. Text past the limit is not written at all.
  if (result.length > LONGEST) {
    return `${scrubSecrets(result.slice(0, LONGEST))}… [${result.length - LONGEST} more characters not shown]`
  }
  // `includes` first: almost no string has a marker, and it is far cheaper than a regex replace
  if (result.includes('://') && result.includes('@'))
    result = result.replace(ADDRESS_PASSWORD, `$1:${REDACTED}@`)
  // every other marker has a space in it: an id, a path, a word is done here
  if (!result.includes(' ')) return result
  for (const [marker, pattern, replacement] of VALUE_TEXT)
    if (result.includes(marker)) result = result.replace(pattern, replacement)
  return result
}

/** Fields of a database driver's or data library's error that hold the values a query was run with. */
const QUERY_VALUES = new Set([
  'params',
  'parameters',
  'bindings',
  'values',
  'args',
  'bind',
  'input',
  'keyValue',
  'fields',
])
/** The same names, as redaction rules for what is nested inside an error's other fields. */
const INSIDE_ERRORS: RedactRules = {
  keys: new Set([...[...QUERY_VALUES].map((name) => name.toLowerCase()), 'value', 'sql']),
  paths: [],
}

/** What is kept of a database driver's error: codes and the names of things, never text with values. */
const DATABASE_FIELDS = new Set([
  'code',
  'errno',
  'sqlState',
  'sqlstate',
  'severity',
  'constraint',
  'table',
  'column',
  'schema',
  'dataType',
  'constraint_name',
  'table_name',
  'column_name',
  'schema_name',
  'routine',
  'file',
  'line',
  'position',
  'fatal',
  'status',
  'statusCode',
])
/** The fields that name the thing an error is about; a quoted run equal to one of them is a name. */
const NAME_FIELDS = [
  'constraint',
  'table',
  'column',
  'schema',
  'dataType',
  'constraint_name',
  'table_name',
  'column_name',
  'schema_name',
] as const

/** A five-character SQLSTATE; the letter-only codes of the runtime (`EPIPE`) are not one. */
const SQLSTATE = /^(?:[0-9][0-9A-Z]{4}|(?:F0|HV|HY|P0|XX)[0-9A-Z]{3})$/

interface DatabaseError {
  /** The SQLSTATE, when the driver gave one. */
  state?: string
  kind: 'postgres' | 'mysql' | 'sqlite'
}

/** Whether this is a database driver's own error, told by its fields (drivers name their classes differently). */
function databaseError(error: object): DatabaseError | undefined {
  const e = error as Record<string, unknown>
  if (typeof e.code === 'string' && e.code.startsWith('SQLITE_')) return { kind: 'sqlite' }
  let state: string | undefined
  for (const field of ['code', 'errno', 'sqlState', 'sqlstate']) {
    const value = e[field]
    if (typeof value === 'string' && SQLSTATE.test(value)) {
      state = value
      break
    }
  }
  if (typeof e.sqlMessage === 'string' || typeof e.sqlState === 'string') {
    return { kind: 'mysql', ...(state && { state }) }
  }
  if (state && (typeof e.severity === 'string' || typeof e.routine === 'string')) {
    return { kind: 'postgres', state }
  }
  return undefined
}

/**
 * SQLSTATE classes whose messages name things (a missing table, a syntax error, a lost connection)
 * and never quote a row's values.
 */
const NAMES_ONLY = new Set([
  '08',
  '0A',
  '25',
  '26',
  '28',
  '2D',
  '34',
  '3B',
  '3D',
  '3F',
  '40',
  '42',
  '53',
  '54',
  '55',
  '57',
  '58',
])
/**
 * Where Postgres says an error was raised: these are the statements of a function written in a
 * procedural language (`RAISE`, `ASSERT`), which can carry any SQLSTATE the function chooses.
 */
const RAISED_ROUTINE = /^(?:exec_stmt_(?:raise|assert)|PLy_|plperl_|plv8_|pltcl_)/
const RAISED_FILE = /^pl[a-z0-9_]*\.(?:c|cc|cpp)$/

/** Classes whose messages are the database's own wording with the value in quotes. */
const QUOTES_VALUES = new Set(['21', '22', '23', '44', 'HY', 'XX'])
/** A quoted run right after one of these words is the name of a thing, not a value. */
const NAMED =
  /(?:column|columns|relation|table|constraint|index|key|type|enum|function|schema|database|role|user|sequence|view|field|encoding|domain|trigger|partition|collation|language)\s$/i

function namesOf(error: Record<string, unknown>): string {
  const names: string[] = []
  for (const field of NAME_FIELDS) {
    const value = error[field]
    if (typeof value === 'string' && value && value.length <= 128)
      names.push(`${field.replace(/_name$/, '')} "${value}"`)
  }
  return names.length ? ` (${names.join(', ')})` : ''
}

/**
 * A database message with every quoted run that is not the name of a thing replaced. From the
 * first value to the last everything goes, so a value that holds quotes itself is covered too.
 */
function maskQuoted(message: string, error: Record<string, unknown>, quotes: string): string {
  const known = new Set<string>()
  for (const field of NAME_FIELDS) {
    const value = error[field]
    if (typeof value === 'string' && value) known.add(value)
  }
  let first = -1
  let end = -1
  let open = -1
  let mark = ''
  for (let i = 0; i < message.length; i++) {
    const char = message[i] as string
    if (open < 0) {
      if (!quotes.includes(char)) continue
      // an apostrophe inside a word (`doesn't`) opens nothing
      if (char === "'" && /\w/.test(message[i - 1] ?? '') && /\w/.test(message[i + 1] ?? ''))
        continue
      open = i
      mark = char
    } else if (char === mark) {
      const inner = message.slice(open + 1, i)
      const name = known.has(inner) || NAMED.test(message.slice(Math.max(0, open - 16), open))
      if (!name) {
        if (first < 0) first = open
        end = i
      }
      open = -1
    }
  }
  // a quote that never closes: all of the rest may be a value
  if (open >= 0) {
    if (first < 0) first = open
    end = message.length - 1
  }
  if (first < 0) return message
  return `${message.slice(0, first)}${mark || '"'}${REDACTED}${mark || '"'}${message.slice(end + 1)}`
}

/**
 * The message of an error as it may be logged or sent on. A database driver's error is judged by
 * its fields: the SQLSTATE says whether the message can hold row values, and then the values (or,
 * for text the application itself raised in the database, the whole message) are left out. The
 * SQLSTATE and the names of the constraint, table and column stay.
 */
function safeErrorMessage(error: Error): string {
  let message: string
  try {
    message = String(error.message)
  } catch {
    return UNREADABLE
  }
  const database = databaseError(error)
  if (!database) return scrubSecrets(message)
  const fields = error as unknown as Record<string, unknown>
  if (database.kind === 'sqlite') {
    // SQLite names the constraint, never the row; text raised by a trigger is the application's
    return fields.code === 'SQLITE_CONSTRAINT_TRIGGER'
      ? 'Database error SQLITE_CONSTRAINT_TRIGGER: the text raised in the database is not logged, because it can hold row values'
      : scrubSecrets(message)
  }
  const state = database.state
  const family = state?.slice(0, 2)
  const raised =
    database.kind === 'postgres' &&
    ((typeof fields.routine === 'string' && RAISED_ROUTINE.test(fields.routine)) ||
      (typeof fields.file === 'string' && RAISED_FILE.test(fields.file)))
  if (!raised && database.kind === 'postgres' && family && NAMES_ONLY.has(family))
    return scrubSecrets(message)
  if (
    raised ||
    (database.kind === 'mysql' ? state === '45000' : !family || !QUOTES_VALUES.has(family))
  ) {
    // raised by the application's own SQL (`RAISE`, `SIGNAL`), or a class not known here
    return `Database error ${state ?? ''}: the text raised in the database is not logged, because it can hold row values${namesOf(fields)}`
  }
  let safe = maskQuoted(message, fields, database.kind === 'mysql' ? '\'"' : '"')
  // what follows a colon unquoted is the value as well (`invalid byte sequence ...: 0xe9 0x61`)
  if (family !== '23') safe = safe.replace(/: (?!["'`[])[^\n]*/, `: ${REDACTED}`)
  // typographic quotes (a server that answers in another language): nothing can be told apart
  if (/[«»‘’“”„]/.test(safe)) {
    return `Database error ${state ?? ''}: the message is not logged, because it can hold row values${namesOf(fields)}`
  }
  return scrubSecrets(safe)
}

/** The stack with the message at its top replaced by the safe one. */
function safeStack(error: Error, message: string): string | undefined {
  let stack: unknown
  let original: unknown
  try {
    stack = error.stack
    original = error.message
  } catch {
    return undefined
  }
  if (typeof stack !== 'string') return undefined
  if (typeof original === 'string' && original && original !== message) {
    stack = (stack as string).split(original).join(message)
  }
  return scrubSecrets(stack as string)
}

/**
 * A copy of an error that is safe to record on a span or hand to an error tracker: message, stack
 * and cause chain have secret values and database row values removed, and so have errors kept in
 * other fields (a driver's own error). The values a query ran with are dropped, and of a database
 * driver's error only codes and names are kept. Keeps the class, `name` and own fields such as `status`.
 */
export function sanitizeError(error: Error, depth = 0): Error {
  const copy = Object.create(Object.getPrototypeOf(error)) as Error
  const database = databaseError(error)
  for (const [key, value] of Object.entries(error)) {
    if (QUERY_VALUES.has(key)) continue
    if (database && !DATABASE_FIELDS.has(key)) continue
    ;(copy as unknown as Record<string, unknown>)[key] =
      typeof value === 'string'
        ? scrubSecrets(value)
        : value instanceof Error
          ? depth < 5
            ? sanitizeError(value, depth + 1)
            : undefined
          : value !== null && typeof value === 'object'
            ? Array.isArray(value) && value.every((item) => item instanceof Error)
              ? depth < 5
                ? value.map((item) => sanitizeError(item as Error, depth + 1))
                : undefined
              : redact(value, INSIDE_ERRORS)
            : value
  }
  const message = safeErrorMessage(error)
  Object.defineProperty(copy, 'name', { value: error.name, configurable: true, writable: true })
  Object.defineProperty(copy, 'message', { value: message, configurable: true, writable: true })
  Object.defineProperty(copy, 'stack', {
    value: safeStack(error, message),
    configurable: true,
    writable: true,
  })
  if (error.cause !== undefined) {
    const cause = error.cause
    Object.defineProperty(copy, 'cause', {
      value:
        cause instanceof Error
          ? depth < 5
            ? sanitizeError(cause, depth + 1)
            : undefined
          : typeof cause === 'string'
            ? scrubSecrets(cause)
            : undefined,
      configurable: true,
      writable: true,
    })
  }
  return copy
}

/**
 * What goes on a trace span for something thrown: the safe copy of an error, text for anything
 * else. Never throws.
 */
export function sanitizeThrown(thrown: unknown): unknown {
  try {
    return thrown instanceof Error ? sanitizeError(thrown) : scrubSecrets(String(thrown))
  } catch {
    return new Error('An error that could not be read')
  }
}

/** Whether a field of this name is hidden in logs: the built-in names, flagged schema fields, configured names. */
export function isHiddenKey(key: string, rules: RedactRules): boolean {
  const lower = key.toLowerCase()
  return (
    builtinHidden(key) ||
    rules.keys.has(lower) ||
    rules.paths.some((p) => p.toLowerCase() === lower)
  )
}

export interface RedactRules {
  /** Lower-cased key names redacted at any depth (flagged `pii`/`secret` in route schemas). */
  keys: ReadonlySet<string>
  /** Configured entries: `'password'` matches that key at any depth; `'a.b.*'` matches that exact path. */
  paths: readonly string[]
}

function pathMatches(entry: readonly string[], path: readonly string[]): boolean {
  return entry.length === path.length && entry.every((part, i) => part === '*' || part === path[i])
}

/** The configured entries, split once per list (the app's list is the same array for every line). */
const compiledPaths = new WeakMap<
  readonly string[],
  { anyDepth: ReadonlySet<string>; exact: readonly (readonly string[])[]; length: number }
>()

function compiled(paths: readonly string[]) {
  let found = compiledPaths.get(paths)
  if (!found || found.length !== paths.length) {
    const entries = paths.map((p) => p.split('.'))
    found = {
      anyDepth: new Set(
        entries
          .filter((e) => e.length === 1 && e[0] !== '*')
          .map((e) => (e[0] as string).toLowerCase()),
      ),
      exact: entries.filter((e) => e.length > 1),
      length: paths.length,
    }
    compiledPaths.set(paths, found)
  }
  return found
}

/**
 * Field names already judged by the built-in rules: `true` for a hidden one, otherwise the name
 * lower-cased (what the flagged and configured names are compared with). It depends on the name
 * alone, so it is right for every app and every set of rules; those are looked up on each call.
 */
const judged = new Map<string, true | string>()
/** Field names remembered; past it the list starts over. */
const MAX_NAMES = 2_000

function judge(key: string): true | string {
  let verdict = judged.get(key)
  if (verdict === undefined) {
    verdict = builtinHidden(key) || key.toLowerCase()
    if (judged.size >= MAX_NAMES) judged.clear()
    // a very long name is one a caller made up: judged, not remembered
    if (key.length <= 128) judged.set(key, verdict)
  }
  return verdict
}

/**
 * Copies `value` for logging with sensitive data replaced by `[REDACTED]`: flagged keys, configured
 * paths, the built-in names and known secret values. Safe for cycles, errors, dates and bigint, and
 * for values that cannot be read (a getter that throws): those are written as `[Unreadable]`.
 */
export function redact(value: unknown, rules: RedactRules): unknown {
  const { anyDepth, exact } = compiled(rules.paths)
  const { keys } = rules
  /** The objects being copied now, outermost first: at most `MAX_DEPTH`. */
  const open: object[] = []

  const named = keys.size > 0 || anyDepth.size > 0
  const hiddenName = (key: string): boolean => {
    // `judge`, written out: this runs for every field of every line
    let verdict = judged.get(key)
    if (verdict === undefined) verdict = judge(key)
    return verdict === true || (named && (keys.has(verdict) || anyDepth.has(verdict)))
  }

  const copy = (node: object, path: string[], depth: number): unknown => {
    if (node instanceof Date) return Number.isNaN(node.getTime()) ? null : node.toISOString()
    if (node instanceof Error) {
      const message = safeErrorMessage(node)
      const out: Record<string, unknown> = {
        name: node.name,
        message,
        stack: safeStack(node, message),
      }
      const cause = node.cause
      if (cause !== undefined) {
        out.cause =
          cause !== null && typeof cause === 'object' && !(cause instanceof Error)
            ? redact(walk(cause, [...path, 'cause'], depth + 1), INSIDE_ERRORS)
            : walk(cause, [...path, 'cause'], depth + 1)
      }
      return out
    }
    if (Array.isArray(node)) {
      return node.map((item) => {
        // a header list written as pairs: `['authorization', 'Bearer ...']`
        if (
          Array.isArray(item) &&
          item.length === 2 &&
          typeof item[0] === 'string' &&
          typeof item[1] === 'string' &&
          hiddenName(item[0])
        )
          return [item[0], REDACTED]
        return walk(item, path, depth + 1)
      })
    }
    // a value that says how it is written as JSON (a MongoDB ObjectId, a Prisma Decimal, a URL)
    const { toJSON } = node as { toJSON?: unknown }
    if (typeof toJSON === 'function') {
      try {
        return walk(toJSON.call(node), path, depth + 1)
      } catch {
        // it cannot: its fields, below
      }
    }
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(node)) {
      // the path is only read by `a.b.c` entries; without any, it is not built
      const childPath = exact.length ? [...path, key] : path
      if (hiddenName(key) || (exact.length > 0 && exact.some((e) => pathMatches(e, childPath)))) {
        out[key] = REDACTED
        continue
      }
      let child: unknown
      try {
        child = (node as Record<string, unknown>)[key]
      } catch {
        out[key] = UNREADABLE
        continue
      }
      out[key] = walk(child, childPath, depth + 1)
    }
    return out
  }

  const walk = (node: unknown, path: string[], depth: number): unknown => {
    if (typeof node === 'string') return scrubSecrets(node)
    if (typeof node === 'bigint') return node.toString()
    if (typeof node === 'symbol') return node.toString()
    if (node === null || typeof node !== 'object') return node
    if (open.includes(node)) return '[Circular]'
    if (depth >= MAX_DEPTH) return '[Truncated]'
    open.push(node)
    try {
      return copy(node, path, depth)
    } catch {
      // a Proxy whose traps throw, a revoked one, an object that fails when it is read
      return UNREADABLE
    } finally {
      open.pop()
    }
  }
  return walk(value, [], 0)
}
