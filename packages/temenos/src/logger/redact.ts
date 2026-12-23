const REDACTED = '[REDACTED]'
const MAX_DEPTH = 8

/**
 * Key names that are never logged, whatever the schemas say. Compared lower-cased with `-` and `_`
 * removed, so `Set-Cookie`, `x-api-key` and `access_token` are all covered.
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
])

const normalise = (key: string) => {
  const lower = key.toLowerCase()
  return lower.includes('-') || lower.includes('_') ? lower.replace(/[-_]/g, '') : lower
}

/** Values of `secret: true` environment variables; shared because the environment is process-wide. */
const secretValues = new Set<string>()

/** Registers a secret so any log line containing it has it removed. Short values are ignored (too many false hits). */
export function registerSecretValue(value: string): void {
  if (value.length >= 6) secretValues.add(value)
}

/**
 * Postgres puts row values in its error messages (`Key (email)=(ann@example.com) already exists`,
 * `Failing row contains (1, Ann, ...)`): keep the column, drop the value.
 */
const ROW_VALUES: [marker: string, RegExp, string][] = [
  ['Key (', /(Key \([^)]*\)=)\([^)]*\)/g, `$1(${REDACTED})`],
  ['Failing row contains (', /(Failing row contains )\(.*\)/g, `$1(${REDACTED})`],
  // a query that failed, as Drizzle reports it: the statement, then every value it was run with
  ['\nparams: ', /(\nparams: )[\s\S]*?(?=\n {4}at |$)/g, `$1${REDACTED}`],
  // Postgres quotes the value it could not read: `invalid input syntax for type integer: "..."`
  ['invalid input syntax for ', /(invalid input syntax for [^:\n]+: ).*/g, `$1${REDACTED}`],
]

/** Fields of a database driver's error that hold the values a query was run with. */
const QUERY_VALUES = new Set(['params', 'parameters', 'bindings', 'values'])

export function scrubSecrets(text: string): string {
  let result = text
  for (const secret of secretValues) {
    if (result.includes(secret)) result = result.split(secret).join(REDACTED)
  }
  // `includes` first: almost no string has the marker, and it is far cheaper than a regex replace
  for (const [marker, pattern, replacement] of ROW_VALUES)
    if (result.includes(marker)) result = result.replace(pattern, replacement)
  return result
}

/**
 * A copy of an error that is safe to hand to an error tracker: message, stack and cause chain have
 * secret values and database row values removed, and so have errors kept in other fields (a
 * driver's own error). The values a query ran with are dropped. Keeps the class, `name` and own
 * fields such as `status`.
 */
export function sanitizeError(error: Error, depth = 0): Error {
  const copy = Object.create(Object.getPrototypeOf(error)) as Error
  for (const [key, value] of Object.entries(error)) {
    if (QUERY_VALUES.has(key)) continue
    ;(copy as unknown as Record<string, unknown>)[key] =
      typeof value === 'string'
        ? scrubSecrets(value)
        : value instanceof Error
          ? depth < 5
            ? sanitizeError(value, depth + 1)
            : undefined
          : value
  }
  Object.defineProperty(copy, 'name', { value: error.name, configurable: true, writable: true })
  Object.defineProperty(copy, 'message', {
    value: scrubSecrets(error.message),
    configurable: true,
    writable: true,
  })
  Object.defineProperty(copy, 'stack', {
    value: error.stack ? scrubSecrets(error.stack) : undefined,
    configurable: true,
    writable: true,
  })
  if (error.cause !== undefined) {
    const cause = error.cause
    Object.defineProperty(copy, 'cause', {
      value:
        cause instanceof Error && depth < 5
          ? sanitizeError(cause, depth + 1)
          : typeof cause === 'string'
            ? scrubSecrets(cause)
            : undefined,
      configurable: true,
      writable: true,
    })
  }
  return copy
}

/** Whether a field of this name is hidden in logs: the built-in names, flagged schema fields, configured names. */
export function isHiddenKey(key: string, rules: RedactRules): boolean {
  const lower = key.toLowerCase()
  return (
    ALWAYS.has(normalise(key)) ||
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
  {
    anyDepth: ReadonlySet<string>
    exact: readonly (readonly string[])[]
    /** Field names already looked up (all but the exact paths), and the flagged names they were judged by. */
    names: Map<string, boolean>
    flagged: { keys: ReadonlySet<string>; size: number }
  }
>()
/** Field names remembered per app; past it the list starts over. */
const MAX_NAMES = 1_000

function compiled({ paths, keys }: RedactRules) {
  let found = compiledPaths.get(paths)
  if (!found) {
    const entries = paths.map((p) => p.split('.'))
    found = {
      anyDepth: new Set(
        entries
          .filter((e) => e.length === 1 && e[0] !== '*')
          .map((e) => (e[0] as string).toLowerCase()),
      ),
      exact: entries.filter((e) => e.length > 1),
      names: new Map(),
      flagged: { keys, size: keys.size },
    }
    compiledPaths.set(paths, found)
  }
  // a route added later can flag more names
  if (found.flagged.keys !== keys || found.flagged.size !== keys.size) {
    found.flagged = { keys, size: keys.size }
    found.names.clear()
  }
  return found
}

/**
 * Copies `value` for logging with sensitive data replaced by `[REDACTED]`: flagged keys, configured
 * paths, the built-in key list and known secret values. Safe for cycles, errors, dates and bigint.
 */
export function redact(value: unknown, rules: RedactRules): unknown {
  const { anyDepth, exact, names } = compiled(rules)
  /** The objects being copied now, outermost first: at most `MAX_DEPTH`. */
  const open: object[] = []

  const hiddenName = (key: string): boolean => {
    let hidden = names.get(key)
    if (hidden === undefined) {
      const lower = key.toLowerCase()
      hidden = ALWAYS.has(normalise(key)) || rules.keys.has(lower) || anyDepth.has(lower)
      if (names.size >= MAX_NAMES) names.clear()
      names.set(key, hidden)
    }
    return hidden
  }

  const walk = (node: unknown, path: string[], depth: number): unknown => {
    if (typeof node === 'string') return scrubSecrets(node)
    if (typeof node === 'bigint') return node.toString()
    if (node === null || typeof node !== 'object') return node
    if (node instanceof Date) return Number.isNaN(node.getTime()) ? null : node.toISOString()
    if (open.includes(node)) return '[Circular]'
    if (depth >= MAX_DEPTH) return '[Truncated]'
    open.push(node)
    try {
      if (node instanceof Error) {
        const out: Record<string, unknown> = {
          name: node.name,
          message: scrubSecrets(node.message),
          stack: node.stack ? scrubSecrets(node.stack) : undefined,
        }
        if (node.cause !== undefined) out.cause = walk(node.cause, [...path, 'cause'], depth + 1)
        return out
      }
      if (Array.isArray(node)) return node.map((item) => walk(item, path, depth + 1))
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
        const child = (node as Record<string, unknown>)[key]
        // the path is only read by `a.b.c` entries; without any, it is not built
        const childPath = exact.length ? [...path, key] : path
        const hidden =
          hiddenName(key) ||
          (exact.length > 0 && exact.some((entry) => pathMatches(entry, childPath)))
        out[key] = hidden ? REDACTED : walk(child, childPath, depth + 1)
      }
      return out
    } finally {
      open.pop()
    }
  }
  return walk(value, [], 0)
}
