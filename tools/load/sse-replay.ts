// Replay at scale: CLIENTS Server-Sent Event streams over BASE_URLS while a publisher sends
// numbered messages at PUB_RPS. Every few seconds each client drops its stream and reconnects to
// the NEXT instance with Last-Event-ID, after a pause of GAP_MS. Every client must end up with
// every number from its first message to its last: no gap, no duplicate. Prints one JSON line.
//
//   BASE_URLS=... TOKEN=... CLIENTS=1000 PUB_RPS=20 HOLD=60 bun sse-replay.ts
const bases = (process.env.BASE_URLS ?? 'http://127.0.0.1:3101').split(',')
const token = process.env.TOKEN ?? ''
const clients = Number(process.env.CLIENTS ?? 500)
const pubRps = Number(process.env.PUB_RPS ?? 20)
const hold = Number(process.env.HOLD ?? 60) * 1000
const gapMs = Number(process.env.GAP_MS ?? 1000)
const run = Date.now() // numbers in this run start here, so earlier messages in the window are ignored

interface Client {
  seen: number[]
  lastId: string | undefined
  reconnects: number
  replayed: number
}
let stopping = false
const decoder = new TextDecoder()

async function stream(client: Client, instance: number, until: number): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(0, until - Date.now()))
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    accept: 'text/event-stream',
  }
  if (client.lastId) headers['last-event-id'] = client.lastId
  const resumed = client.lastId !== undefined
  const opened = Date.now()
  try {
    const res = await fetch(`${bases[instance % bases.length]}/live/stream`, {
      headers,
      signal: controller.signal,
    })
    const reader = (res.body as ReadableStream<Uint8Array>).getReader()
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let end = buffer.indexOf('\n\n')
      while (end >= 0) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        end = buffer.indexOf('\n\n')
        const id = /^id: (.+)$/m.exec(block)?.[1]
        const data = /^data: (.+)$/m.exec(block)?.[1]
        if (!id || !data) continue
        const { bookId, sentAt } = JSON.parse(data) as { bookId: number; sentAt: number }
        if (sentAt < run) continue
        client.lastId = id
        client.seen.push(bookId)
        if (resumed && sentAt < opened) client.replayed++
      }
    }
  } catch {
    // aborted: time to move to another instance
  } finally {
    clearTimeout(timer)
  }
}

async function life(client: Client, index: number) {
  let instance = index
  await Bun.sleep(Math.random() * 3000)
  while (!stopping) {
    await stream(client, instance++, Date.now() + 3000 + Math.random() * 4000)
    if (stopping) break
    client.reconnects++
    await Bun.sleep(gapMs) // messages published meanwhile must come back through replay
  }
}

const all: Client[] = Array.from({ length: clients }, () => ({
  seen: [],
  lastId: undefined,
  reconnects: 0,
  replayed: 0,
}))
const lives = all.map((c, i) => life(c, i))
await Bun.sleep(4000)
let n = 0
let publishFailed = 0
// one publish at a time, so the numbers reach Redis in order and a client can check its sequence
let publishing = pubRps > 0
const publisher = (async () => {
  while (publishing) {
    const started = Date.now()
    const bookId = ++n
    await fetch(`${bases[bookId % bases.length]}/live/publish`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ bookId, status: 'borrowed' }),
    }).then(
      (r) => r.status === 201 || publishFailed++,
      () => publishFailed++,
    )
    await Bun.sleep(Math.max(0, 1000 / pubRps - (Date.now() - started)))
  }
})()
await Bun.sleep(hold)
publishing = false
await publisher
await Bun.sleep(1500)
stopping = true
await Promise.race([Promise.all(lives), Bun.sleep(8000)])

let gaps = 0
let duplicates = 0
let outOfOrder = 0
let clientsWithGap = 0
for (const c of all) {
  const seen = new Set<number>()
  let missing = 0
  for (let i = 0; i < c.seen.length; i++) {
    const v = c.seen[i] as number
    if (seen.has(v)) duplicates++
    seen.add(v)
    if (i > 0 && v < (c.seen[i - 1] as number)) outOfOrder++
  }
  if (c.seen.length) {
    const lo = Math.min(...c.seen)
    const hi = Math.max(...c.seen)
    for (let v = lo; v <= hi; v++) if (!seen.has(v)) missing++
  }
  gaps += missing
  if (missing) clientsWithGap++
}
console.log(
  JSON.stringify({
    clients,
    published: n,
    publishFailed,
    reconnects: all.reduce((s, c) => s + c.reconnects, 0),
    replayed: all.reduce((s, c) => s + c.replayed, 0),
    received: all.reduce((s, c) => s + c.seen.length, 0),
    missing: gaps,
    clientsWithGap,
    duplicates,
    outOfOrder,
  }),
)
process.exit(0)

export {}
