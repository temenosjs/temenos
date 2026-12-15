// Type-level composition of several services' App types into one Eden client.
// Nothing here imports service runtime code: only `import type`.
import type { App as CatalogApp } from '@spike-ms/catalog'
import type { App as LoansApp } from '@spike-ms/loans'
import type { App as MembersApp } from '@spike-ms/members'
import type { Elysia } from 'elysia'

type AnyApp = { '~Routes': Record<string, unknown> }

/** Prefixed: the gateway serves `/<service>/...` and strips the prefix (MICROSERVICES §8 example). */
export type PrefixedSystem<S extends Record<string, AnyApp>> = Elysia & {
  '~Routes': { [K in keyof S]: S[K]['~Routes'] }
}

/** Merged: services own distinct top-level paths, the gateway routes by first segment. */
type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (
  x: infer I,
) => void
  ? I
  : never
export type MergedSystem<S extends Record<string, AnyApp>> = Elysia & {
  '~Routes': UnionToIntersection<S[keyof S]['~Routes']>
}

export type LibrarySystem = PrefixedSystem<{
  catalog: CatalogApp
  members: MembersApp
  loans: LoansApp
}>
export type LibraryMerged = MergedSystem<{
  catalog: CatalogApp
  members: MembersApp
  loans: LoansApp
}>
