import { afterEach, expect, it, spyOn } from 'bun:test'
import { createApp } from 'temenos'
import { type TestApp, testApp } from 'temenos/testing'
import { {{camel}}Access, {{camel}}Socket } from './{{name}}.socket'

let t: TestApp<ReturnType<typeof app>>
const app = () => createApp().use({{camel}}Socket)
/** Lets these users into every room. Once `canJoin` holds your rule, set up what it reads instead. */
const allow = (...users: string[]) =>
  spyOn({{camel}}Access, 'canJoin').mockImplementation(
    async (user) => user !== null && users.includes(user.id),
  )
afterEach(async () => {
  await t.stop()
  spyOn({{camel}}Access, 'canJoin').mockRestore()
})

it('a message reaches everyone in the room, and only them', async () => {
  allow('ada', 'bob', 'cy')
  t = testApp(app())
  const ada = await t.socket('/{{name}}/42/live', { user: 'ada' })
  const bob = await t.socket('/{{name}}/42/live', { user: 'bob' })
  const elsewhere = await t.socket('/{{name}}/7/live', { user: 'cy' })
  ada.send({ text: 'hello' })
  expect(await bob.next('{{name}}-message')).toMatchObject({ from: 'ada', text: 'hello' })
  await expect(elsewhere.next('{{name}}-message', { timeout: 200 })).rejects.toThrow()
})

it('the room knows who is online', async () => {
  allow('ada', 'bob')
  t = testApp(app())
  const ada = await t.socket('/{{name}}/42/live', { user: 'ada' })
  expect(await ada.next('presence')).toEqual({ room: '42', userId: 'ada', online: true })
  const bob = await t.socket('/{{name}}/42/live', { user: 'bob' })
  expect(await ada.next('presence')).toEqual({ room: '42', userId: 'bob', online: true })
  await bob.close()
  expect(await ada.next('presence')).toEqual({ room: '42', userId: 'bob', online: false })
})

it('someone canJoin refuses hears nothing, sends nothing and is not told who is online', async () => {
  allow('ada')
  t = testApp(app())
  const ada = await t.socket('/{{name}}/42/live', { user: 'ada' })
  const eve = await t.socket('/{{name}}/42/live', { user: 'eve' })
  eve.send({ text: 'let me in' })
  ada.send({ text: 'hello' })
  expect(await ada.next('{{name}}-message')).toMatchObject({ from: 'ada', text: 'hello' })
  for (let waited = 0; !eve.closed && waited < 2000; waited += 10) await Bun.sleep(10)
  expect(eve.closed).toMatchObject({ code: 1008 })
  expect(eve.frames.filter((frame) => JSON.stringify(frame).includes('hello'))).toEqual([])
  expect((await t.request('/{{name}}/42/online', { user: 'eve' })).status).toBe(403)
  expect(await (await t.request('/{{name}}/42/online', { user: 'ada' })).json()).toEqual(['ada'])
})
