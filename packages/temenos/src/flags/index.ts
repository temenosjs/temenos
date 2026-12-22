import { createHash } from 'node:crypto'
import { currentTenant, currentUser } from '../context'
import { TemenosConfigError } from '../errors/config-error'
import { type FlagContext, Flags, type FlagsProvider, type FlagValue } from '../plugins/contracts'
import { currentRegistry, getProvider } from '../plugins/registry'

const NAME = /^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/

/** A feature flag: its name and what it is when nothing says otherwise. Make one with `defineFlag()`. */
export interface FlagDefinition<T extends FlagValue = FlagValue> {
  readonly name: string
  readonly default: T
}

/**
 * Declares a feature flag. Put it in the module's `*.schema.ts`. The default is what everyone gets
 * until the provider says otherwise, and what is used when it cannot be reached. The type of the
 * default is the type of the flag: `false` makes an on/off flag, a number or string a value.
 *
 * @example
 * import { defineFlag } from 'temenos'
 *
 * export const newFineRules = defineFlag('new-fine-rules', { default: false })
 * export const maxLoans = defineFlag('max-loans', { default: 5 })
 */
export function defineFlag<const T extends FlagValue>(
  name: string,
  options: { default: T },
): FlagDefinition<T extends boolean ? boolean : T extends number ? number : string> {
  if (!NAME.test(name)) {
    throw new TemenosConfigError(
      `defineFlag('${name}'): the name must be lower-case words joined by dashes or dots, such as 'new-fine-rules'.`,
    )
  }
  const value = options?.default
  if (typeof value !== 'boolean' && typeof value !== 'string' && typeof value !== 'number') {
    throw new TemenosConfigError(
      `defineFlag('${name}'): give a default of true or false, a string or a number.`,
    )
  }
  return Object.freeze({ name, default: value }) as never
}

/** `FLAG_NEW_FINE_RULES` for `'new-fine-rules'`. */
export const flagEnvName = (name: string): string =>
  `FLAG_${name.replace(/[.-]/g, '_').toUpperCase()}`

/** A stable number from 0 to 99.99 for this person and flag: the same person stays in or out of a rollout. */
function bucket(name: string, who: string): number {
  const digest = createHash('sha256').update(`${name}:${who}`).digest()
  return (digest.readUInt32BE(0) % 10_000) / 100
}

const PERCENT = /^(\d{1,3}(?:\.\d+)?)%$/
const warned = new Set<string>()

/**
 * The provider used when the app has none: reads `FLAG_<NAME>` from the environment. `true`, `on`,
 * `1` and `false`, `off`, `0` switch a flag for everyone; `25%` switches it on for that share of
 * people, chosen by a stable hash of the user id (no user, never on); anything else is the value of
 * a string or number flag. Read at each call, so a restart is not needed in tests. A Flags plugin
 * can provide it when its service is not configured, as `@temenosjs/posthog` does without a key.
 */
export function envFlags(env: Record<string, string | undefined> = process.env): FlagsProvider {
  return {
    evaluate(name, context) {
      const raw = env[flagEnvName(name)]?.trim()
      if (raw === undefined || raw === '') return undefined
      const lower = raw.toLowerCase()
      if (['true', 'on', '1'].includes(lower)) return true
      if (['false', 'off', '0'].includes(lower)) return false
      const percent = PERCENT.exec(raw)
      if (percent) {
        const share = Number(percent[1])
        const who = context.userId ?? context.tenantId
        if (share > 100) return undefined
        return who === undefined ? false : bucket(name, who) < share
      }
      return Number.isFinite(Number(raw)) ? Number(raw) : raw
    },
  }
}

/**
 * A provider for tests: the flags you give, nothing else. A value may be a function of the context.
 *
 * @example
 * testApp(app, { overrides: [[Flags, memoryFlags({ 'new-fine-rules': true })]] })
 */
export function memoryFlags(
  values: Record<string, FlagValue | ((context: FlagContext) => FlagValue)> = {},
): FlagsProvider & { set(name: string, value: FlagValue | undefined): void } {
  const table = new Map(Object.entries(values))
  return {
    evaluate(name, context) {
      const value = table.get(name)
      return typeof value === 'function' ? value(context) : value
    },
    set(name, value) {
      if (value === undefined) table.delete(name)
      else table.set(name, value)
    },
  }
}

const fallback = envFlags()

function providerOf(): { provider: FlagsProvider; warn: (message: string) => void } {
  const registry = currentRegistry()
  const installed = registry ? getProvider(registry, Flags) : undefined
  return {
    provider: installed ?? fallback,
    warn: (message) => {
      if (warned.has(message)) return
      warned.add(message)
      registry?.logger.warn(message)
    },
  }
}

function contextOf(given: FlagContext | undefined): FlagContext {
  const userId = given?.userId ?? currentUser()?.id
  const tenantId = given?.tenantId ?? currentTenant() ?? undefined
  return {
    ...given,
    ...(userId !== undefined && userId !== null && { userId: String(userId) }),
    ...(tenantId !== undefined && { tenantId: String(tenantId) }),
  }
}

async function resolveFlag<T extends FlagValue>(
  flag: FlagDefinition<T>,
  context: FlagContext | undefined,
): Promise<T> {
  const { provider, warn } = providerOf()
  try {
    const value = await provider.evaluate(flag.name, contextOf(context), flag.default)
    if (value === undefined) return flag.default
    if (typeof value !== typeof flag.default) {
      warn(
        `flag '${flag.name}' is a ${typeof flag.default} flag but the provider gave a ${typeof value}; using the default.`,
      )
      return flag.default
    }
    return value as T
  } catch (error) {
    // a flag service that is down must not take the app down with it
    warn(`flag '${flag.name}' could not be read (${String(error)}); using the default.`)
    return flag.default
  }
}

/**
 * Asks whether a feature is on, for the person making the request (the `userId` and `tenantId` are
 * taken from the request unless given). Answers the flag's declared default when the provider does
 * not know it or fails, so a flag service outage never breaks a request. With no Flags plugin the
 * values come from `FLAG_<NAME>` environment variables.
 *
 * @example
 * import { flags } from 'temenos'
 *
 * if (await flags.enabled(newFineRules)) return newFines.calculate(loan)
 * const limit = await flags.value(maxLoans, { userId: member.id })
 */
export const flags = {
  /** Whether an on/off flag is on. */
  enabled(flag: FlagDefinition<boolean>, context?: FlagContext): Promise<boolean> {
    return resolveFlag(flag, context)
  },
  /** The value of a string or number flag (also works for an on/off flag). */
  value<T extends FlagValue>(flag: FlagDefinition<T>, context?: FlagContext): Promise<T> {
    return resolveFlag(flag, context)
  },
}
