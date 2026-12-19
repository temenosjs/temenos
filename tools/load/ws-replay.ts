// Socket catch-up at scale (ADR-136, ADR-140): CLIENTS WebSockets over BASE_URLS while a publisher
// sends numbered messages at PUB_RPS. Every few seconds each client closes its socket and, after
// GAP_MS, opens one on the NEXT instance with ?lastEventId=. Every client must end up with every
// number from its first message to its last (no gap, no duplicate), except across a reconnect that
// was answered with { resync: true }: then more went by than is kept, and the app would reload.
// STALLED sockets upgrade and then never read (frozen tabs): each instance must cut them off and
// log it ('realtime client is not reading', temenos_realtime_slow_clients_total). PAD adds that many bytes to each message, so stalled sockets fall behind sooner.
// Prints one JSON line.
//
//   BASE_URLS=... TOKEN=... CLIENTS=500 PUB_RPS=20 HOLD=60 bun ws-replay.ts
//   BASE_URLS=... TOKEN=... CLIENTS=20 STALLED=30 PUB_RPS=20 PAD=16000 HOLD=30 bun ws-replay.ts
import { connect as connectNet, type Socket } from 'node:net'

const bases = (process.env.BASE_URLS ?? 'http://127.0.0.1:3101').split(',')
const token = process.env.TOKEN ?? ''
const clients = Number(process.env.CLIENTS ?? 500)
const stalledCount = Number(process.env.STALLED ?? 0)
const pubRps = Number(process.env.PUB_RPS ?? 20)
const hold = Number(process.env.HOLD ?? 60) * 1000
const gapMs = Number(process.env.GAP_MS ?? 1000)
const pad = 'x'.repeat(Number(process.env.PAD ?? 0))
const run = Date.now() // numbers in this run start here, so earlier messages in the window are ignored

interface Client {
  /** Numbers seen, one list per stretch between resyncs. */
  stretches: number[][]
  lastId: string | undefined
  reconnects: number
  replayed: number
  resyncs: number
  failed: number
}
let stopping = false

function socket(client: Client, instance: number, until: number): Promise<void> {
  const url = new URL(`${bases[instance % bases.length]?.replace(/^http/, 'ws')}/live/socket`)
  if (client.lastId) url.searchParams.set('lastEventId', client.lastId)
  const resumed = client.lastId !== undefined
  const opened = Date.now()
  return new Promise((resolve) => {
    const ws = new WebSocket(url.toString(), {
      headers: { authorization: `Bearer ${token}` },
    } as never)
    const timer = setTimeout(() => ws.close(), Math.max(0, until - Date.now()))
    ws.onmessage = (event) => {
      const frame = JSON.parse(String(event.data)) as {
        resync?: boolean
        event?: string
        id?: string
        data?: { bookId: number; sentAt: number }
      }
      if (frame.resync) {
        client.resyncs++
        client.stretches.push([])
        return
      }
      if (frame.event !== 'book-updates' || !frame.id || !frame.data) return
      if (frame.data.sentAt < run) return
      client.lastId = frame.id
      client.stretches.at(-1)?.push(frame.data.bookId)
      if (resumed && frame.data.sentAt < opened) client.replayed++
    }
    ws.onerror = () => {
      client.failed++
    }
    ws.onclose = () => {
      clearTimeout(timer)
      resolve()
    }
  })
}

async function life(client: Client, index: number) {
  let instance = index
  await Bun.sleep(Math.random() * 3000)
  while (!stopping) {
    await socket(client, instance++, Date.now() + 3000 + Math.random() * 4000)
    if (stopping) break
    client.reconnects++
    await Bun.sleep(gapMs) // messages published meanwhile must come back through the catch-up
  }
}

/** A socket that upgrades and then never reads again. */
function stall(index: number): Socket {
  const { hostname, port } = new URL(bases[index % bases.length] as string)
  const raw = connectNet(Number(port), hostname)
  raw.on('connect', () =>
    raw.write(
      `GET /live/socket HTTP/1.1\r\nHost: ${hostname}:${port}\r\nauthorization: Bearer ${token}\r\n` +
        'upgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-version: 13\r\n' +
        `sec-websocket-key: ${btoa(crypto.randomUUID().slice(0, 16))}\r\n\r\n`,
    ),
  )
  raw.once('data', () => raw.pause())
  raw.on('error', () => {})
  return raw
}

const all: Client[] = Array.from({ length: clients }, () => ({
  stretches: [[]],
  lastId: undefined,
  reconnects: 0,
  replayed: 0,
  resyncs: 0,
  failed: 0,
}))
const stalled = Array.from({ length: stalledCount }, (_, i) => stall(i))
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
      body: JSON.stringify({ bookId, status: `borrowed${pad}` }),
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
// a paused socket does not notice it was dropped: the instances' logs and /metrics say so
for (const s of stalled) s.destroy()

let gaps = 0
let duplicates = 0
let outOfOrder = 0
let clientsWithGap = 0
let received = 0
for (const c of all) {
  let missing = 0
  for (const stretch of c.stretches) {
    received += stretch.length
    const seen = new Set<number>()
    for (let i = 0; i < stretch.length; i++) {
      const v = stretch[i] as number
      if (seen.has(v)) duplicates++
      seen.add(v)
      if (i > 0 && v < (stretch[i - 1] as number)) outOfOrder++
    }
    if (stretch.length) {
      const lo = Math.min(...stretch)
      const hi = Math.max(...stretch)
      for (let v = lo; v <= hi; v++) if (!seen.has(v)) missing++
    }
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
    resyncs: all.reduce((s, c) => s + c.resyncs, 0),
    failed: all.reduce((s, c) => s + c.failed, 0),
    received,
    missing: gaps,
    clientsWithGap,
    duplicates,
    outOfOrder,
    ...(stalledCount && { stalled: stalledCount }),
  }),
)
process.exit(0)
