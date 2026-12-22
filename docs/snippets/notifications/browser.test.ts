// The guide's service worker and browser code, run against stand-ins for the browser's own objects.
import { expect, it } from 'bun:test'
import { join } from 'node:path'

const source = (file: string) => Bun.file(join(import.meta.dir, file)).text()
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

it('the service worker shows the message and opens its page on a click', async () => {
  const on: Record<string, (event: unknown) => void> = {}
  const shown: unknown[] = []
  const opened: string[] = []
  const self = {
    location: { origin: 'https://library.example' },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      on[type] = handler
    },
    registration: { showNotification: async (...args: unknown[]) => void shown.push(args) },
    clients: { openWindow: async (url: string) => void opened.push(url) },
  }
  new Function('self', await source('sw.js'))(self)

  const message = { title: '"Dune" is due', body: 'By 5 Jan.', url: '/loans/loan-1', tag: 'due' }
  on.push?.({ data: { json: () => message }, waitUntil: () => {} })
  expect(shown).toEqual([
    [
      message.title,
      {
        body: message.body,
        tag: 'due',
        icon: '/icon-192.png',
        data: { url: message.url },
      },
    ],
  ])

  let closed = false
  on.notificationclick?.({
    notification: { data: { url: message.url }, close: () => (closed = true) },
    waitUntil: () => {},
  })
  expect(closed).toBe(true)
  expect(opened).toEqual(['https://library.example/loans/loan-1'])
})

it('the browser subscribes with the app’s key, registers itself and removes itself on logout', async () => {
  const calls: { path: string; method: string; body: unknown }[] = []
  const stored = new Map<string, string>()
  const subscription = { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } }
  let subscribedWith: unknown
  const worker = {
    pushManager: {
      subscribe: async (options: unknown) => {
        subscribedWith = options
        return { toJSON: () => subscription }
      },
    },
  }
  const browser = {
    navigator: { serviceWorker: { register: async () => {}, ready: Promise.resolve(worker) } },
    window: { PushManager: {} },
    Notification: { requestPermission: async () => 'granted' },
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
    fetch: async (path: string, init: { method?: string; body?: string } = {}) => {
      calls.push({ path, method: init.method ?? 'GET', body: init.body && JSON.parse(init.body) })
      return Response.json(path.endsWith('/push') ? { publicKey: 'BKey' } : { id: 'device-1' })
    },
  }
  const code = (await source('browser.js')).replaceAll('export ', '')
  const page = new Function(...Object.keys(browser), `${code}\nreturn { turnOnPush, turnOffPush }`)(
    ...Object.values(browser),
  )

  expect(await page.turnOnPush()).toBe('on')
  expect(subscribedWith).toEqual({ userVisibleOnly: true, applicationServerKey: 'BKey' })
  await page.turnOffPush()
  await settle()
  expect(calls).toEqual([
    { path: '/notifications/push', method: 'GET', body: undefined },
    { path: '/notifications/devices', method: 'POST', body: subscription },
    { path: '/notifications/devices/device-1', method: 'DELETE', body: undefined },
  ])
  expect(stored.size).toBe(0)
})
