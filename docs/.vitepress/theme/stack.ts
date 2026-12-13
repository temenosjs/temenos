/** The rules of picking plugins, as `tmn add` applies them. */
export interface Pickable {
  name: string
  provides: string
  needs?: readonly string[]
}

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
  let next = chosen.filter((n) => n !== name)
  if (next.length === chosen.length) {
    for (const wanted of [...(find(name).needs ?? []), name]) {
      if (next.includes(wanted)) continue
      next = [...next.filter((n) => find(n).provides !== find(wanted).provides), wanted]
    }
  }
  return next.filter((n) => (find(n).needs ?? []).every((need) => next.includes(need)))
}

/** `drizzle` is what the others build on, so it goes first; the rest keep the order picked. */
export function commands(chosen: readonly string[]): string[] {
  return [...chosen]
    .sort((a, b) => Number(b === 'drizzle') - Number(a === 'drizzle'))
    .map((name) => `bun run tmn add ${name}`)
}
