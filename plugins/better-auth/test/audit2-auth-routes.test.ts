import { describe, expect, it } from 'bun:test'
import { dirname, join } from 'node:path'
import { Glob } from 'bun'
import { ACCOUNT_FIELD, isGuarded } from '../src/plugin'

/**
 * Routes of the installed Better Auth (and the plugins it ships) that were reviewed and need no
 * login budget, with the reason. A `/*` entry covers every route under it.
 */
const REVIEWED: Record<string, string> = {
  '/admin/*': 'needs an admin session',
  '/organization/*': 'needs a session; invitations need the right to invite',
  '/multi-session/*': 'needs a session',
  '/device/*': 'the device flow polls /device/token and Better Auth slows it down itself',
  '/callback/:id': 'the provider calls it; the state is signed',
  '/callback/:id/oauth-proxy': 'the provider calls it; the state is signed',
  '/oauth-proxy-callback': 'carries an encrypted payload',
  '/oauth-popup/start': 'starts a provider flow, sends nothing',
  '/one-tap/callback': 'checks a token the provider signed',
  '/one-time-token/generate': 'needs a session',
  '/magic-link/verify': 'GET with a long random token',
  '/verify-email': 'GET with a signed token',
  '/reset-password/:token': 'GET with a long random token, redirects only',
  '/delete-user/callback': 'GET with a long random token',
  '/delete-anonymous-user': 'needs a session, checks no secret',
  '/is-username-available': 'a sign-up form asks on every change; checks no secret',
  '/account-info': 'needs a session',
  '/list-accounts': 'needs a session',
  '/list-sessions': 'needs a session',
  '/get-session': 'reads the session',
  '/update-session': 'needs a session',
  '/update-user': 'needs a session, checks no secret',
  '/sign-out': 'ends the session',
  '/revoke-session': 'needs a session',
  '/revoke-sessions': 'needs a session',
  '/revoke-other-sessions': 'needs a session',
  '/link-social': 'needs a session, starts a provider flow',
  '/unlink-account': 'needs a fresh session',
  '/get-access-token': 'needs a session',
  '/refresh-token': 'needs a session',
  '/token': 'needs a session',
  '/device': 'GET, looks up a user code Better Auth limits itself',
  '/open-api/generate-schema': 'the API reference',
  '/ok': 'health',
  '/error': 'the error page',
}

const reviewed = (path: string) =>
  Object.keys(REVIEWED).some((entry) =>
    entry.endsWith('/*') ? path.startsWith(entry.slice(0, -1)) : path === entry,
  )

/** Every route path with its methods, read from the installed package's own files. */
async function installedRoutes(): Promise<Map<string, Set<string>>> {
  const root = dirname(Bun.resolveSync('better-auth', import.meta.dir))
  const found = new Map<string, Set<string>>()
  for await (const file of new Glob('**/*.mjs').scan(root)) {
    const source = await Bun.file(join(root, file)).text()
    const endpoint =
      /createAuthEndpoint\(\s*"([^"]+)",\s*\{[\s\S]{0,400}?method:\s*(\[[^\]]*\]|"[A-Z]+")/g
    for (const [, path, methods] of source.matchAll(endpoint)) {
      const list = found.get(path as string) ?? new Set<string>()
      for (const [method] of (methods as string).matchAll(/[A-Z]+/g)) list.add(method)
      found.set(path as string, list)
    }
  }
  return found
}

describe('the guarded routes of betterAuth()', () => {
  it('knows every route of the installed Better Auth', async () => {
    const routes = await installedRoutes()
    // the scan itself works: well-known routes are found
    expect(routes.size).toBeGreaterThan(100)
    expect(routes.get('/sign-in/email')?.has('POST')).toBe(true)
    const unknown = [...routes]
      .filter(([path, methods]) => !(methods.has('POST') && isGuarded(path)) && !reviewed(path))
      .map(([path, methods]) => `${[...methods].join('|')} ${path}`)
      .sort()
    // A route listed here is new in the installed Better Auth. Decide: does it check a password, a
    // code or a token someone could guess, or send a mail or a text message? Then add it to GUARDED
    // (and to ACCOUNT_FIELD) in src/plugin.ts. Otherwise add it to REVIEWED above with the reason.
    expect(unknown).toEqual([])
  })

  it('knows which field names the account on every guarded route', async () => {
    const routes = await installedRoutes()
    const unmapped = [...routes]
      .filter(([path, methods]) => methods.has('POST') && isGuarded(path))
      .map(([path]) => path)
      .filter((path) => !Object.hasOwn(ACCOUNT_FIELD, path))
      .sort()
    // A route listed here is guarded but new: read its body schema in the installed Better Auth and
    // add it to ACCOUNT_FIELD in src/plugin.ts with the field it reads the account from (`null`
    // when it works on the session, a token or a provider).
    expect(unmapped).toEqual([])
  })

  it('guards the routes that send a message or check a secret', () => {
    for (const path of [
      '/sign-in/email',
      '/sign-in/username',
      '/sign-in/phone-number',
      '/sign-in/magic-link',
      '/sign-in/email-otp',
      '/sign-up/email',
      '/request-password-reset',
      '/reset-password',
      '/forget-password/email-otp',
      '/send-verification-email',
      '/change-password',
      '/verify-password',
      '/change-email',
      '/delete-user',
      '/email-otp/send-verification-otp',
      '/email-otp/request-password-reset',
      '/email-otp/reset-password',
      '/phone-number/send-otp',
      '/phone-number/verify',
      '/phone-number/request-password-reset',
      '/two-factor/send-otp',
      '/two-factor/verify-totp',
      '/two-factor/verify-backup-code',
      '/one-time-token/verify',
      '/siwe/verify',
    ])
      expect([path, isGuarded(path)]).toEqual([path, true])
    expect(isGuarded('/get-session')).toBe(false)
    expect(isGuarded('/sign-in/')).toBe(false)
  })
})
