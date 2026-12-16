import { messageFlagged } from '../events/secure'

type Schema = Record<string, unknown>
type RouteInfo = { hooks?: Record<string, unknown> }

const FLAGS = ['pii', 'secret'] as const

function collect(schema: unknown, out: Set<string>, depth = 0): void {
  if (typeof schema !== 'object' || schema === null || depth > 10) return
  const node = schema as Schema
  const properties = node.properties as Record<string, Schema> | undefined
  if (properties) {
    for (const [key, child] of Object.entries(properties)) {
      if (FLAGS.some((flag) => child[flag] === true)) out.add(key.toLowerCase())
      collect(child, out, depth + 1)
    }
  }
  if (node.items) collect(node.items, out, depth + 1)
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const list = node[key] as Schema[] | undefined
    if (list) for (const member of list) collect(member, out, depth + 1)
  }
  // a response map: { 200: schema, 404: schema }
  if (!node.properties && !node.type && !node.items) {
    for (const value of Object.values(node))
      if (typeof value === 'object') collect(value, out, depth + 1)
  }
}

/**
 * Field names marked `pii: true` or `secret: true` anywhere in the route schemas of an app
 * (body, query, params, headers, response; nested objects, arrays and unions included).
 * The result is recomputed only when routes are added.
 */
export function flaggedKeysOf(app: object): () => ReadonlySet<string> {
  let count = -1
  let keys: ReadonlySet<string> = new Set()
  // and the fields events and commands mark pii, secret or encrypt (MICROSERVICES §7)
  let merged: { base: ReadonlySet<string>; all: ReadonlySet<string> } = { base: keys, all: keys }
  let messageSize = -1
  return () => {
    const routes = (app as { routes?: RouteInfo[] }).routes ?? []
    if (routes.length !== count) {
      const found = new Set<string>()
      for (const route of routes) {
        for (const part of ['body', 'query', 'params', 'headers', 'response'] as const)
          collect(route.hooks?.[part], found)
      }
      keys = found
      count = routes.length
    }
    if (messageFlagged.size === 0) return keys
    if (messageSize !== messageFlagged.size || merged.base !== keys) {
      merged = { base: keys, all: new Set([...keys, ...messageFlagged]) }
      messageSize = messageFlagged.size
    }
    return merged.all
  }
}
