import type { TSchema } from '@sinclair/typebox'
import { decryptWith, encryptWith } from '../crypto/cipher'
import { loadKeys } from '../crypto/keys'
import { TemenosConfigError } from '../errors/config-error'
import { redact } from '../logger/redact'

/** The shared key of message fields marked `encrypt: true` (every service of the system has it). */
const MESSAGE_KEYS = {
  current: 'MESSAGE_ENCRYPTION_KEY',
  previous: 'MESSAGE_ENCRYPTION_KEYS_PREVIOUS',
}
/** Set on a message whose `encrypt: true` fields are encrypted. */
export const ENCRYPTED_HEADER = 'temenos-encrypted'

type Node = Record<string, unknown>

/** Where a schema has fields marked `encrypt: true` (string fields of objects, at any depth). */
export function encryptedPaths(name: string, schema: TSchema, path: string[] = []): string[][] {
  const out: string[][] = []
  const properties = (schema as Node).properties as Record<string, Node> | undefined
  for (const [key, child] of Object.entries(properties ?? {})) {
    if (child.encrypt === true) {
      if (child.type !== 'string') {
        throw new TemenosConfigError(
          `event('${name}'): ${[...path, key].join('.')} is marked encrypt: true, but only string fields can be encrypted.`,
        )
      }
      out.push([...path, key])
    } else if (child.type === 'object')
      out.push(...encryptedPaths(name, child as TSchema, [...path, key]))
  }
  return out
}

/** Field names marked `pii` or `secret` in an event's schema, at any depth. */
export function flaggedNames(schema: unknown, out = new Set<string>(), depth = 0): Set<string> {
  if (typeof schema !== 'object' || schema === null || depth > 10) return out
  const node = schema as Node
  for (const [key, child] of Object.entries((node.properties as Record<string, Node>) ?? {})) {
    if (child.pii === true || child.secret === true || child.encrypt === true)
      out.add(key.toLowerCase())
    flaggedNames(child, out, depth + 1)
  }
  if (node.items) flaggedNames(node.items, out, depth + 1)
  for (const list of [node.anyOf, node.oneOf, node.allOf])
    if (Array.isArray(list)) for (const member of list) flaggedNames(member, out, depth + 1)
  return out
}

/** Field names flagged in any event or command declared in this process: logs redact them too. */
export const messageFlagged = new Set<string>()

/** A message's payload for a person to read (`tmn dlq show`): flagged fields replaced. */
export function redactPayload(schema: TSchema | undefined, payload: unknown): unknown {
  const keys = schema ? flaggedNames(schema) : messageFlagged
  return redact(payload, { keys, paths: [] })
}

const mapAt = (value: unknown, path: readonly string[], fn: (text: string) => string): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const [head, ...rest] = path as [string, ...string[]]
  const node = value as Node
  if (!(head in node)) return value
  const child = node[head]
  const next =
    rest.length === 0 ? (typeof child === 'string' ? fn(child) : child) : mapAt(child, rest, fn)
  return { ...node, [head]: next }
}

/** Encrypts a payload's `encrypt: true` fields with the system's message key. */
export function sealFields(paths: readonly string[][], payload: unknown): unknown {
  if (paths.length === 0) return payload
  const keys = loadKeys(MESSAGE_KEYS)
  return paths.reduce(
    (value, path) => mapAt(value, path, (text) => encryptWith(keys, text)),
    payload,
  )
}

/** Decrypts what `sealFields` encrypted. */
export function openFields(paths: readonly string[][], payload: unknown): unknown {
  if (paths.length === 0) return payload
  const keys = loadKeys(MESSAGE_KEYS)
  return paths.reduce(
    (value, path) => mapAt(value, path, (text) => decryptWith(keys, text, MESSAGE_KEYS.previous)),
    payload,
  )
}
