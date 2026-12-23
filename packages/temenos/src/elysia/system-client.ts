import type { Treaty } from '@elysiajs/eden'
import type { AnyElysia, Elysia } from 'elysia'

/**
 * Top-level paths a service serves that are not part of the system's API: its health, readiness,
 * metrics and API reference routes, and its `internal` routes (under `/internal`, as the
 * generators write them).
 */
export type OperationalPath = 'health' | 'ready' | 'metrics' | 'docs' | 'internal'

/**
 * A service's routes as a client outside the system sees them through the gateway. Not `Omit`: a
 * wildcard route (Better Auth's) has a plain `string` key, and `Omit` would then forget the others.
 */
type PublicRoutes<App extends AnyElysia> = {
  [Path in keyof App['~Routes'] as Path extends OperationalPath
    ? never
    : Path]: App['~Routes'][Path]
}

/**
 * The type of a whole system as the gateway serves it: each service's routes under its name
 * (`/catalog/books`), without operational and internal routes (ADR-103). Use it with Eden's
 * `treaty` in a frontend, or use `SystemClient`.
 *
 * @example
 * import { treaty } from '@elysiajs/eden'
 * import type { SystemApp } from 'temenos/services'
 * import type { App as CatalogApp } from '@library/catalog'
 * import type { App as LoansApp } from '@library/loans'
 *
 * type Library = SystemApp<{ catalog: CatalogApp; loans: LoansApp }>
 * const api = treaty<Library>('https://api.library.example')
 * const { data: books } = await api.catalog.books.get()
 */
export type SystemApp<Services extends Record<string, AnyElysia>> = Elysia & {
  '~Routes': { [Name in keyof Services]: PublicRoutes<Services[Name]> }
}

/** The typed client of a whole system through its gateway: `treaty<SystemApp<...>>`'s type. */
export type SystemClient<Services extends Record<string, AnyElysia>> = Treaty.Create<
  SystemApp<Services>
>
