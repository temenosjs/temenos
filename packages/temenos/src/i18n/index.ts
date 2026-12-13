import type { AuthUser } from '../context'
import { TemenosConfigError } from '../errors/config-error'

/** Options of `createApp({ i18n })`. */
export interface I18nOptions {
  /** The language of the messages written in your code, and the one used when nothing else matches. Such as `'en'`. */
  default: string
  /**
   * Translated error messages: language → error `code` → message. `{name}` in a message is replaced
   * by `details.name` of the error when it is a string, number or boolean. A code missing from the
   * request's language falls back to the default language's entry, then to the message as written.
   *
   * @example
   * { hi: { NOT_FOUND: 'नहीं मिला', BOOK_UNAVAILABLE: '{title} अभी उपलब्ध नहीं है' } }
   */
  locales: Record<string, Record<string, string>>
  /**
   * Picks the language by other means than `Accept-Language`, such as the user's saved setting.
   * Return one of your languages, or `undefined` to fall back to the header.
   */
  resolve?: (request: Request, user: AuthUser | null) => string | undefined
}

/** What a request's error responses use. Built once per request. */
export interface RequestI18n {
  /** The message to send for `code`, and the language of the response. */
  translate(code: string, message: string, details: unknown): { message: string; locale: string }
}

export interface ResolvedI18n {
  forRequest(request: Request, user: () => AuthUser | null): RequestI18n
}

const TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

/** The languages of an `Accept-Language` header, best first. */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return []
  const entries: { tag: string; q: number; order: number }[] = []
  header.split(',').forEach((part, order) => {
    const [tag, ...params] = part.trim().split(';')
    if (!tag || tag === '*' || !TAG.test(tag.trim())) return
    let q = 1
    for (const param of params) {
      const m = /^\s*q\s*=\s*([\d.]+)\s*$/i.exec(param)
      if (m) q = Number(m[1])
    }
    if (Number.isFinite(q) && q > 0) entries.push({ tag: tag.trim().toLowerCase(), q, order })
  })
  return entries.sort((a, b) => b.q - a.q || a.order - b.order).map((e) => e.tag)
}

function fill(template: string, details: unknown): string {
  if (details === null || typeof details !== 'object') return template
  const values = details as Record<string, unknown>
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name]
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : whole
  })
}

/** Validates the options once, at `createApp`. */
export function resolveI18n(options: I18nOptions): ResolvedI18n {
  const where = 'createApp({ i18n })'
  if (typeof options.default !== 'string' || !TAG.test(options.default)) {
    throw new TemenosConfigError(
      `${where}: default must be a language such as 'en' or 'en-GB'; got ${JSON.stringify(options.default)}.`,
    )
  }
  const catalogs = new Map<string, Record<string, string>>()
  for (const [locale, messages] of Object.entries(options.locales ?? {})) {
    if (!TAG.test(locale)) {
      throw new TemenosConfigError(
        `${where}: '${locale}' is not a language such as 'hi' or 'pt-BR'.`,
      )
    }
    for (const [code, text] of Object.entries(messages ?? {})) {
      if (typeof text !== 'string' || text === '') {
        throw new TemenosConfigError(
          `${where}: locales.${locale}.${code} must be a non-empty string.`,
        )
      }
    }
    catalogs.set(locale.toLowerCase(), messages)
  }
  const fallback = options.default.toLowerCase()
  const supported = new Map<string, string>([[fallback, options.default]])
  for (const locale of Object.keys(options.locales ?? {}))
    supported.set(locale.toLowerCase(), locale)

  /** `hi-in` matches `hi-in`, then `hi`. */
  const match = (tag: string): string | undefined => {
    for (let t = tag; t; t = t.includes('-') ? t.slice(0, t.lastIndexOf('-')) : '') {
      const found = supported.get(t)
      if (found) return found
    }
    return undefined
  }

  return {
    forRequest(request, user) {
      let locale: string | undefined
      if (options.resolve) {
        try {
          const chosen = options.resolve(request, user())
          locale = chosen ? match(chosen.toLowerCase()) : undefined
        } catch {
          // a broken resolver must not turn an error response into a crash
        }
      }
      if (!locale) {
        for (const tag of parseAcceptLanguage(request.headers.get('accept-language'))) {
          locale = match(tag)
          if (locale) break
        }
      }
      const chosen = locale ?? options.default
      const own = catalogs.get(chosen.toLowerCase())
      const base = catalogs.get(fallback)
      return {
        translate(code, message, details) {
          const text = own?.[code] ?? base?.[code]
          return { message: text === undefined ? message : fill(text, details), locale: chosen }
        },
      }
    },
  }
}
