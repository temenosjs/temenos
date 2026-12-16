/**
 * The addresses, and the user and password of `nats://user:pass@host` (the client does not read
 * them from the address itself; `tmn contracts permissions` gives each service such a user).
 */
export function serversOf(value: string): {
  servers: string[]
  credentials: { user?: string; pass?: string }
} {
  let credentials: { user?: string; pass?: string } = {}
  const servers = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((server) => {
      const found = /^([a-z]+:\/\/)?([^:@/]+)(?::([^@/]*))?@(.+)$/.exec(server)
      if (!found) return server
      const [, scheme = '', user = '', pass, rest = ''] = found
      credentials = {
        user: decodeURIComponent(user),
        ...(pass === undefined ? {} : { pass: decodeURIComponent(pass) }),
      }
      return `${scheme}${rest}`
    })
  return { servers, credentials }
}
