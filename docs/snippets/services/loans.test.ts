import { expect, it } from 'bun:test'
import { app, outbox } from './loans'

it('the service sends through whichever Mail provider the app has', async () => {
  const response = await app.handle(
    new Request('http://localhost/loans/1/remind', { method: 'POST' }),
  )
  expect(response.status).toBe(201)
  expect(outbox).toEqual(['ann@example.com: Dune is due soon'])
})
