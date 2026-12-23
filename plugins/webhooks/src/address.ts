import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

/** What is said of a host name with no public address, whether it resolves or not. */
export const NO_PUBLIC_ADDRESS = 'the host name does not resolve to a public internet address'

/** Thrown for an address a delivery may not go to. The message never says what a name resolved to. */
export class AddressNotAllowed extends Error {
  /** The name's DNS answer decided it (not the URL as written): it may change. */
  readonly byName: boolean
  constructor(message = 'the address is not a public internet address', byName = false) {
    super(message)
    this.name = 'AddressNotAllowed'
    this.byName = byName
  }
}

// Everything the IANA special-purpose registries mark as not globally reachable.
const V4_BLOCKED: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], // this network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT; also some clouds' metadata
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local: cloud metadata services
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.31.196.0', 24], // AS112
  ['192.52.193.0', 24], // AMT
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['192.175.48.0', 24], // AS112
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved and broadcast
]
// Only 2000::/3 is global unicast; these parts of it are not, or carry an IPv4 address inside.
const V6_BLOCKED: readonly (readonly [string, number])[] = [
  ['2001::', 23], // IETF protocol assignments, Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['3fff::', 20], // documentation
]

const blocked4 = new BlockList()
for (const [net, bits] of V4_BLOCKED) blocked4.addSubnet(net, bits, 'ipv4')
const blocked6 = new BlockList()
for (const [net, bits] of V6_BLOCKED) blocked6.addSubnet(net, bits, 'ipv6')

/** The eight 16-bit groups of an IPv6 address, or `undefined` when it is not one. */
function groupsOf(address: string): number[] | undefined {
  let text = address
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text)
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number) as [number, number, number, number]
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head = '', tail] = text.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const fill = tail === undefined ? 0 : 8 - left.length - right.length
  const groups = [...left, ...Array<string>(Math.max(0, fill)).fill('0'), ...right].map((g) =>
    Number.parseInt(g, 16),
  )
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : undefined
}

/** `true` for an address on the public internet; anything not understood is `false`. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !blocked4.check(address, 'ipv4')
  if (family !== 6 || address.includes('%')) return false
  const groups = groupsOf(address)
  if (!groups) return false
  const [g0 = 0, g1 = 0, g2, g3, g4, g5, g6 = 0, g7 = 0] = groups
  // NAT64 (64:ff9b::/96), what a DNS64 resolver answers for an IPv4-only host: judge the IPv4 inside
  if (g0 === 0x64 && g1 === 0xff9b && !g2 && !g3 && !g4 && !g5)
    return isPublicAddress(`${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`)
  // global unicast only: this leaves out loopback, unique-local, link-local, multicast and mapped IPv4
  return (g0 & 0xe000) === 0x2000 && !blocked6.check(address, 'ipv6')
}

/** The host of a URL as DNS and TLS want it: no brackets, no trailing dot. */
export const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')

/** Checks what can be checked without DNS. Answers the parsed URL. */
export function checkUrl(text: string, allowInternal: boolean): URL {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new AddressNotAllowed('it is not a valid URL')
  }
  if (url.protocol !== 'https:' && !(allowInternal && url.protocol === 'http:'))
    throw new AddressNotAllowed('it must start with https://')
  if (url.username || url.password)
    throw new AddressNotAllowed('it must not contain a user name or password')
  const host = hostOf(url)
  if (!host) throw new AddressNotAllowed('it has no host')
  if (!allowInternal && isIP(host) && !isPublicAddress(host)) throw new AddressNotAllowed()
  // this machine by name: refused as written, without asking DNS
  if (!allowInternal && /(^|\.)localhost\.?$/i.test(host)) throw new AddressNotAllowed()
  return url
}

export type Resolve = (host: string) => Promise<readonly { address: string; family: number }[]>

const system: Resolve = (host) => lookup(host, { all: true, verbatim: true })

/**
 * The one address a request to `url` connects to, chosen after checking **every** address the name
 * has. The caller connects to this address and not to the name, so a DNS answer that changes
 * between the check and the connection (DNS rebinding) changes nothing.
 */
export async function resolveTarget(
  url: URL,
  allowInternal: boolean,
  resolve: Resolve = system,
): Promise<string> {
  const host = hostOf(url)
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host)
  // one answer for a name that does not resolve and a name that resolves inside the network, so
  // the answer does not tell which names exist there
  if (found.length === 0) throw new AddressNotAllowed(NO_PUBLIC_ADDRESS, true)
  if (!allowInternal && !found.every((a) => isPublicAddress(a.address)))
    throw new AddressNotAllowed(isIP(host) ? undefined : NO_PUBLIC_ADDRESS, !isIP(host))
  // IPv4 first (a server without IPv6 connectivity is common), any of them so a dead one is not tried forever
  const v4 = found.filter((a) => a.family === 4)
  const choices = v4.length > 0 ? v4 : found
  return (choices[Math.floor(Math.random() * choices.length)] as { address: string }).address
}
