import { call } from './api'

const bytes = (text) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const text = (buffer) =>
  buffer &&
  btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

/** The browser can use passkeys here: they need https, or localhost. */
export const canUsePasskeys = () => typeof PublicKeyCredential === 'function'

/** Signs in with a passkey through Better Auth's passkey plugin. */
export async function signInWithPasskey(authPrefix) {
  const options = await call(`${authPrefix}/passkey/generate-authenticate-options`)
  let credential
  try {
    credential = await navigator.credentials.get({
      publicKey: {
        ...options,
        challenge: bytes(options.challenge),
        allowCredentials: options.allowCredentials?.map((c) => ({ ...c, id: bytes(c.id) })),
      },
    })
  } catch {
    // closed, timed out, or no passkey for this app: browsers do not say which
    throw new Error('No passkey was used. Try again, or sign in another way.')
  }
  const { response } = credential
  await call(`${authPrefix}/passkey/verify-authentication`, {
    method: 'POST',
    body: {
      response: {
        id: credential.id,
        rawId: text(credential.rawId),
        type: credential.type,
        authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
        response: {
          authenticatorData: text(response.authenticatorData),
          clientDataJSON: text(response.clientDataJSON),
          signature: text(response.signature),
          userHandle: text(response.userHandle) ?? undefined,
        },
      },
    },
  })
}
