import { expect, it, spyOn } from 'bun:test'
import { app } from './app'

it('writes JSON lines with the request id and hides pii fields', async () => {
  const write = spyOn(process.stdout, 'write').mockImplementation(() => true)
  await app.handle(
    new Request('http://localhost/members', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'req-1' },
      body: JSON.stringify({ name: 'Ann', email: 'ann@example.com' }),
    }),
  )
  const lines = write.mock.calls.map((call) => JSON.parse(String(call[0])))
  write.mockRestore()
  expect(lines.find((l) => l.msg === 'member joined')).toMatchObject({
    requestId: 'req-1',
    member: { name: 'Ann', email: '[REDACTED]' },
  })
})
