import { expect, it } from 'bun:test'
import { app } from './plugin'

it('mounts the plugin routes with the chosen options', async () => {
  const response = await app.handle(new Request('http://localhost/sms/sender'))
  expect(await response.json()).toEqual({ sender: 'READ' })
})
