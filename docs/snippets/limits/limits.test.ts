import { expect, it } from 'bun:test'
import { app } from './limits'

const post = (path: string, body: string, type: string) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      // a real server adds Content-Length itself; a hand-made Request needs it
      headers: {
        'content-type': type,
        'content-length': String(Buffer.byteLength(body)),
        'x-user': 'u',
      },
      body,
    }),
  )

it('the limits guide behaves as written', async () => {
  expect(
    (await post('/covers/', JSON.stringify({ title: 'Emma' }), 'application/json')).status,
  ).toBe(401)
  const big = await post(
    '/covers/',
    JSON.stringify({ title: 'x'.repeat(300 * 1024) }),
    'application/json',
  )
  expect(big.status).toBe(413)
  expect(((await big.json()) as { code: string }).code).toBe('PAYLOAD_TOO_LARGE')
  // the upload route is allowed more than the app default
  const upload = await post('/covers/image', 'x'.repeat(300 * 1024), 'text/plain')
  expect(upload.status).not.toBe(413)
})
