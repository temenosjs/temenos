/** The rules of picking plugins, as `tmn add` applies them. */
export interface Pickable {
  name: string
  provides: string
  needs?: readonly string[]
  /** Databases that do as well as `drizzle` in `needs`. */
  on?: Readonly<Record<string, unknown>>
}

/** The plugins that meet one need: itself, and for `drizzle` the other databases the plugin works on. */
export const meets = (plugin: Pickable, need: string): string[] =>
  need === 'drizzle' ? [need, ...Object.keys(plugin.on ?? {})] : [need]

/**
 * Picks or drops one plugin. A pick brings what it needs and replaces the provider of the same
 * contract; a plugin whose need is gone goes with it. Needs come before the plugins that have them.
 */
export function toggle(
  plugins: readonly Pickable[],
  chosen: readonly string[],
  name: string,
): string[] {
  const find = (n: string) => plugins.find((p) => p.name === n) as Pickable
  const met = (n: string, need: string, among: readonly string[]) =>
    meets(find(n), need).some((option) => among.includes(option))
  let next = chosen.filter((n) => n !== name)
  if (next.length === chosen.length) {
    const missing = (find(name).needs ?? []).filter((need) => !met(name, need, next))
    for (const wanted of [...missing, name])
      next = [...next.filter((n) => find(n).provides !== find(wanted).provides), wanted]
  }
  return next.filter((n) => (find(n).needs ?? []).every((need) => met(n, need, next)))
}

const DATABASES = [
  'drizzle',
  'prisma',
  'kysely',
  'typeorm',
  'mikro-orm',
  'sequelize',
  'mongodb',
  'mongoose',
  'dynamodb',
]

/** The database is what the others build on, so it goes first; the rest keep the order picked. */
export function commands(chosen: readonly string[]): string[] {
  return [...chosen]
    .sort((a, b) => Number(DATABASES.includes(b)) - Number(DATABASES.includes(a)))
    .map((name) => `bun run tmn add ${name}`)
}
