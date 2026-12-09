import type { t } from 'elysia'
import { FormatRegistry } from 'elysia/type-system'

/** Any TypeBox schema, taken from Elysia's own `t` so only one copy of TypeBox is involved. */
export type TSchema = Parameters<typeof t.Array>[0]
export type TProperties = Parameters<typeof t.Object>[0]
export type StringOptions = NonNullable<Parameters<typeof t.String>[0]>

/** Registers a named string format once. Formats are how schemas report the failing field. */
export function ensureFormat(name: string, check: (value: string) => boolean): void {
  if (!FormatRegistry.Has(name)) FormatRegistry.Set(name, check)
}
