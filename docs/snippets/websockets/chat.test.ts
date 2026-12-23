import { afterEach, beforeEach, expect, it } from 'bun:test'
import { type TestApp, testApp } from 'temenos/testing'
import { app } from './chat'

let t: TestApp<typeof app>
beforeEach(() => {
  t = testApp(app)
})
afterEach(() => t.stop())

// #region test
it('a message reaches everyone in the club room, and only them', async () => {
  const asha = await t.socket('/clubs/7/live', { user: 'asha' })
  const ravi = await t.socket('/clubs/7/live', { user: 'ravi' })
  const elsewhere = await t.socket('/clubs/8/live', { user: 'mei' })

  asha.send({ type: 'say', text: 'Chapter 3 tonight?' })
  expect(await ravi.next('club-message')).toMatchObject({
    from: 'asha',
    text: 'Chapter 3 tonight?',
  })
  await expect(elsewhere.next('club-message', { timeout: 200 })).rejects.toThrow()
})

it('typing goes to the others; presence and online() say who is there', async () => {
  const asha = await t.socket('/clubs/7/live', { user: 'asha' })
  expect(await asha.next('presence')).toEqual({ room: '7', userId: 'asha', online: true })
  const ravi = await t.socket('/clubs/7/live', { user: 'ravi' })
  expect(await asha.next('presence')).toEqual({ room: '7', userId: 'ravi', online: true })

  ravi.send({ type: 'typing' })
  expect(await asha.next('club-typing')).toEqual({ from: 'ravi' })

  const online = await t.as('asha').clubs({ clubId: '7' }).online.get()
  expect(online.data).toEqual(['asha', 'ravi'])

  await ravi.close()
  expect(await asha.next('presence')).toEqual({ room: '7', userId: 'ravi', online: false })
})
// #endregion test

it('someone who is not in the club is not let into its room', async () => {
  const asha = await t.socket('/clubs/7/live', { user: 'asha' })
  const mei = await t.socket('/clubs/7/live', { user: 'mei' })
  mei.send({ type: 'say', text: 'hello?' })
  asha.send({ type: 'say', text: 'Chapter 3 tonight?' })
  expect(await asha.next('club-message')).toMatchObject({ from: 'asha' })
  for (let waited = 0; !mei.closed && waited < 2000; waited += 10) await Bun.sleep(10)
  expect(mei.closed).toMatchObject({ code: 1008 })
  expect(mei.frames.filter((frame) => JSON.stringify(frame).includes('Chapter'))).toEqual([])
  expect((await t.request('/clubs/7/online', { user: 'mei' })).status).toBe(403)
})
