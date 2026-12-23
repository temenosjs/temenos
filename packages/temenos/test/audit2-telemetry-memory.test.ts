import { describe, expect, it, setSystemTime } from 'bun:test'
import { createApp, routes, t } from '../src'
import { MEMORY_WINDOWS, memoryStore } from '../src/elysia/rate-limit'
import { memoryRealtime, RECENT } from '../src/realtime/memory'

describe('the rate limit in memory', () => {
  it('keeps at most its cap of counters and says so once', () => {
    let told = 0
    const store = memoryStore(100, () => told++)
    for (let i = 0; i < 100; i++) store.hit(`member-${i}`, 60_000, false, 1)
    expect(told).toBe(0)
    for (let i = 100; i < 1_000; i++) store.hit(`member-${i}`, 60_000, false, 1)
    expect(told).toBe(1)
  })

  it('a running counter is never dropped to make room, however many new clients arrive', () => {
    const store = memoryStore(100)
    // five tries at one login: the budget is used up
    for (let i = 0; i < 5; i++) store.hit('login:ann@example.com', 3_600_000, false, 1)
    store.hit('login:idle@example.com', 3_600_000, false, 1)
    for (let i = 0; i < 50_000; i++) store.hit(`login:member-${i}@example.com`, 3_600_000, false, 1)
    expect(store.hit('login:ann@example.com', 3_600_000, false, 1).count).toBe(6)
    expect(store.hit('login:idle@example.com', 3_600_000, false, 1).count).toBe(2)
  })

  it('while it is full, clients without a counter share a fixed number of counters', () => {
    const store = memoryStore(100)
    for (let i = 0; i < 100; i++) store.hit(`member-${i}`, 60_000, false, 1)
    // 10 shared counters for the 1,000 clients that follow: nobody gets a budget of their own
    let total = 0
    const seen = new Set<unknown>()
    for (let i = 100; i < 1_100; i++) {
      const hit = store.hit(`member-${i}`, 60_000, false, 1)
      seen.add(hit)
      total = Math.max(total, hit.count)
    }
    expect(seen.size).toBeLessThanOrEqual(10)
    expect(total).toBeGreaterThan(1)
    // the same client is counted in the same place each time
    const first = store.hit('member-late', 60_000, false, 1)
    expect(store.hit('member-late', 60_000, false, 1)).toBe(first)
  })

  it('the same holds for sliding windows', () => {
    let told = 0
    const store = memoryStore(50, () => told++)
    store.hit('ann', 3_600_000, true, 1)
    for (let i = 0; i < 5_000; i++) store.hit(`member-${i}`, 3_600_000, true, 1)
    expect(told).toBe(1)
    expect(store.hit('ann', 3_600_000, true, 1).count).toBe(2)
    expect(store.hit('member-0', 3_600_000, true, 1).count).toBe(2)
  })

  it('ended counters make room, and new clients are counted on their own again', () => {
    try {
      setSystemTime(new Date('2026-01-05T10:00:00Z'))
      const store = memoryStore(10)
      for (let i = 0; i < 9; i++) store.hit(`old-${i}`, 1_000, false, 1)
      store.hit('kept', 3_600_000, false, 1)
      setSystemTime(new Date('2026-01-05T10:00:05Z'))
      const fresh = new Set<unknown>()
      for (let i = 0; i < 9; i++) fresh.add(store.hit(`new-${i}`, 3_600_000, false, 1))
      expect(fresh.size).toBe(9)
      expect(store.hit('kept', 3_600_000, false, 1).count).toBe(2)
    } finally {
      setSystemTime()
    }
  })

  it('a full table costs a request no more than a lookup', () => {
    const store = memoryStore(MEMORY_WINDOWS)
    for (let i = 0; i < MEMORY_WINDOWS; i++) store.hit(`member-${i}`, 3_600_000, false, 1)
    const started = performance.now()
    // searching the whole table on each of these would take minutes
    for (let i = 0; i < 20_000; i++) store.hit(`late-${i}`, 3_600_000, false, 1)
    expect(performance.now() - started).toBeLessThan(5_000)
  }, 30_000)

  it('an app counting by a name the client chooses stays bounded and keeps answering', async () => {
    expect(MEMORY_WINDOWS).toBe(100_000)
    const app = createApp({
      logger: { level: 'silent' },
      security: { rateLimit: false },
    }).use(
      routes('/members', { public: true }).post('/login', () => ({ ok: false }), {
        body: t.Object({ email: t.String({ maxLength: 254 }) }),
        rateLimit: { max: 2, per: '1h', by: ({ body }) => (body as { email?: string })?.email },
      }),
    )
    const login = (email: string) =>
      app.handle(
        new Request('http://localhost/members/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email }),
        }),
      )
    expect((await login('ann@example.com')).status).toBe(201)
    expect((await login('ann@example.com')).status).toBe(201)
    expect((await login('ann@example.com')).status).toBe(429)
  })
})

describe('the in-memory realtime fan-out', () => {
  const message = (channel: string, id: string) => ({ id, channel, data: { status: 'returned' } })

  it('forgets the messages of a room nobody listens to once they are too old to replay', async () => {
    try {
      setSystemTime(new Date('2026-01-05T10:00:00Z'))
      const realtime = memoryRealtime()
      for (let i = 0; i < 500; i++) await realtime.publish(message(`loans@loan-${i}`, `m${i}`))
      const stop = realtime.subscribe('loans@loan-7', () => {})
      expect(realtime.recent?.('loans@loan-3')).toHaveLength(1)
      setSystemTime(new Date(Date.now() + RECENT.ms + 60_000))
      await realtime.publish(message('loans@loan-new', 'n1'))
      const kept = (realtime as unknown as { rooms(): number }).rooms()
      // the new room, and the one with a listener
      expect(kept).toBe(2)
      expect(realtime.recent?.('loans@loan-new')).toHaveLength(1)
      stop()
    } finally {
      setSystemTime()
    }
  })

  it('keeps a bounded number of rooms, the most recently used ones', async () => {
    const realtime = memoryRealtime()
    for (let i = 0; i < RECENT.rooms + 2_000; i++)
      await realtime.publish(message(`loans@loan-${i}`, `m${i}`))
    expect((realtime as unknown as { rooms(): number }).rooms()).toBeLessThanOrEqual(RECENT.rooms)
    expect(realtime.recent?.(`loans@loan-${RECENT.rooms + 1_999}`)).toHaveLength(1)
    expect(realtime.recent?.('loans@loan-0')).toHaveLength(0)
  })

  it('replay inside the window still works', async () => {
    const realtime = memoryRealtime()
    await realtime.publish(message('loans@loan-1', 'a'))
    await realtime.publish(message('loans@loan-1', 'b'))
    expect(realtime.recent?.('loans@loan-1')?.map((m) => m.id)).toEqual(['a', 'b'])
  })
})
