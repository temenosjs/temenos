import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import requests from './home-requests.json'
import { app } from './src/app'
import { booksService } from './src/modules/books/books.service'

// The home page shows these requests and their answers. This replays them, so it cannot drift.
const users = {
  visitor: undefined,
  member: 'member-1',
  admin: { id: 'lib-1', role: 'admin' as const },
}

it('gets exactly the answers the home page shows, in order', async () => {
  booksService.reset()
  booksService.add({ title: 'Emma', author: 'Jane Austen' })
  const t = testApp(app)

  for (const r of requests) {
    const init: Parameters<typeof t.request>[1] = { method: r.method }
    const user = users[r.who as keyof typeof users]
    if (user) init.user = user
    if (r.body) {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(r.body)
    }
    const response = await t.request(r.path, init)
    const answer = await response.json()
    // every error carries the id of its request, which differs each time
    if (!response.ok) delete (answer as { requestId?: string }).requestId
    expect({ label: r.label, status: response.status, answer }).toEqual({
      label: r.label,
      status: r.status,
      answer: r.answer as never,
    })
  }
  await t.stop()
})
