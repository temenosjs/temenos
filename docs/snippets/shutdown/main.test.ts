import { expect, it } from 'bun:test'
import { app, events, start } from './main'

it('stops plugins when the app stops', async () => {
  start(0)
  await fetch(`http://localhost:${app.server?.port}/loans`)
  await app.stop()
  await Bun.sleep(20)
  expect(events).toEqual(['database connected', 'database closed'])
})
