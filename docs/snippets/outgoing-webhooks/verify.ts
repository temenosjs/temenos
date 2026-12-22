// #region verify
import { createHmac, timingSafeEqual } from 'node:crypto'

/** `body` is the request's raw text: parse it only after this answers true. */
export function isGenuine(headers: Headers, body: string, secret: string): boolean {
  const id = headers.get('webhook-id')
  const timestamp = headers.get('webhook-timestamp')
  if (!id || !timestamp) return false
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) < 300)) return false // over 5 minutes old

  const key = Buffer.from(secret.replace('whsec_', ''), 'base64')
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest()
  // two signatures, separated by a space, while a secret is being changed
  return (headers.get('webhook-signature') ?? '').split(' ').some((part) => {
    const given = Buffer.from(part.replace('v1,', ''), 'base64')
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
}
// #endregion verify
