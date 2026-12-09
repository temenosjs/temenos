import { expect, it } from 'bun:test'
import { app } from './loans'

it('shows the due date in the app timezone', async () => {
  const body = (await (
    await app.handle(new Request('http://localhost/loans/due'))
  ).json()) as Record<string, unknown>
  expect(body).toEqual({
    dueDay: '2026-03-11',
    dueText: '11/03/2026 02:00',
    remindAt: '2026-03-09T20:30:00.000Z',
    graceEnds: '2026-03-10T20:45:00.000Z',
    hoursLeft: 12,
  })
})
