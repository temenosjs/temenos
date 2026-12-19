import { afterEach, expect, it } from 'bun:test'
import { createApp } from 'temenos'
import { type TestApp, testApp } from 'temenos/testing'
import { {{camel}}Socket } from './{{name}}.socket'

let t: TestApp<ReturnType<typeof app>>
const app = () => createApp().use({{camel}}Socket)
afterEach(() => t.stop())

it('a message reaches everyone in the room, and only them', async () => {
  t = testApp(app())
  const ada = await t.socket('/{{name}}/42/live', { user: 'ada' })
  const bob = await t.socket('/{{name}}/42/live', { user: 'bob' })
  const elsewhere = await t.socket('/{{name}}/7/live', { user: 'cy' })
  ada.send({ text: 'hello' })
  expect(await bob.next('{{name}}-message')).toMatchObject({ from: 'ada', text: 'hello' })
  await expect(elsewhere.next('{{name}}-message', { timeout: 200 })).rejects.toThrow()
})

it('the room knows who is online', async () => {
  t = testApp(app())
  const ada = await t.socket('/{{name}}/42/live', { user: 'ada' })
  expect(await ada.next('presence')).toEqual({ room: '42', userId: 'ada', online: true })
  const bob = await t.socket('/{{name}}/42/live', { user: 'bob' })
  expect(await ada.next('presence')).toEqual({ room: '42', userId: 'bob', online: true })
  await bob.close()
  expect(await ada.next('presence')).toEqual({ room: '42', userId: 'bob', online: false })
})
