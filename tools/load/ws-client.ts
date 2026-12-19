// A light WebSocket load client (one Bun process holds thousands of sockets, where k6 needs a VU
// per socket and becomes the limit first). Opens CONNS sockets over BASE_URLS, pings, and records
// how long each published message takes to reach each socket. Prints one JSON line of results.
//
//   BASE_URLS=http://127.0.0.1:3101,http://127.0.0.1:3102 TOKEN=... CONNS=5000 HOLD=60 bun ws-client.ts
//
// PUB_RPS > 0 also publishes (POST /live/publish, round robin) once every socket is open.
const bases = (process.env.BASE_URLS ?? 'http://127.0.0.1:3101').split(',')
const token = process.env.TOKEN ?? ''
const conns = Number(process.env.CONNS ?? 1000)
const openPerSecond = Number(process.env.OPEN_RATE ?? 500)
const hold = Number(process.env.HOLD ?? 60) * 1000
const pubRps = Number(process.env.PUB_RPS ?? 0)
const ping = Number(process.env.PING ?? 10) * 1000
const offset = Number(process.env.OFFSET ?? 0)

const delivery: number[] = []
const rtt: number[] = []
const connectMs: number[] = []
let received = 0
let opened = 0
let failed = 0
let closedEarly = 0
let errorFrames = 0
let published = 0
let publishFailed = 0
const publishMs: number[] = []
let done = false

function pct(list: number[], p: number) {
  if (list.length === 0) return 0
  const sorted = Float64Array.from(list).sort()
  return (
    Math.round(
      (sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0) * 10,
    ) / 10
  )
}

const sockets: WebSocket[] = []
function open(i: number): Promise<void> {
  return new Promise((resolve) => {
    const base = bases[(i + offset) % bases.length] as string
    const started = performance.now()
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/live/socket`, {
      headers: { authorization: `Bearer ${token}` },
    } as never)
    let timer: ReturnType<typeof setInterval> | undefined
    ws.onopen = () => {
      opened++
      connectMs.push(performance.now() - started)
      setTimeout(() => {
        timer = setInterval(
          () =>
            ws.send(
              JSON.stringify({ type: 'ping', t: performance.timeOrigin + performance.now() }),
            ),
          ping,
        )
      }, Math.random() * ping)
      resolve()
    }
    ws.onmessage = (event) => {
      const frame = JSON.parse(event.data as string)
      const now = Date.now()
      if (frame.event === 'book-updates') {
        received++
        delivery.push(now - frame.data.sentAt)
      } else if (frame.pong !== undefined) {
        rtt.push(performance.timeOrigin + performance.now() - frame.pong)
      } else if (frame.error) errorFrames++
    }
    ws.onerror = () => {
      failed++
      resolve()
    }
    ws.onclose = () => {
      clearInterval(timer)
      if (!done) closedEarly++
      resolve()
    }
    sockets.push(ws)
  })
}

const t0 = performance.now()
const batch = Math.max(1, Math.round(openPerSecond / 10))
for (let i = 0; i < conns; i += batch) {
  const round = []
  for (let j = i; j < Math.min(conns, i + batch); j++) round.push(open(j))
  await Promise.all([Promise.all(round), Bun.sleep(100)])
}
const rampMs = performance.now() - t0

let stopPublishing = () => {}
if (pubRps > 0) {
  let n = 0
  const tick = setInterval(() => {
    const base = bases[n++ % bases.length]
    const started = performance.now()
    fetch(`${base}/live/publish`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ bookId: n, status: 'borrowed' }),
    })
      .then((r) => {
        if (r.status === 201) published++
        else publishFailed++
        publishMs.push(performance.now() - started)
        return r.arrayBuffer()
      })
      .catch(() => publishFailed++)
  }, 1000 / pubRps)
  stopPublishing = () => clearInterval(tick)
}
await Bun.sleep(hold)
stopPublishing()
await Bun.sleep(3000) // let the last messages arrive
done = true
for (const ws of sockets) ws.close()

console.log(
  JSON.stringify({
    conns,
    opened,
    failed,
    closedEarly,
    errorFrames,
    rampSeconds: Math.round(rampMs / 100) / 10,
    connectMs: { p50: pct(connectMs, 50), p95: pct(connectMs, 95), p99: pct(connectMs, 99) },
    pingRttMs: {
      n: rtt.length,
      p50: pct(rtt, 50),
      p95: pct(rtt, 95),
      p99: pct(rtt, 99),
      max: pct(rtt, 100),
    },
    published,
    publishFailed,
    publishMs: { p50: pct(publishMs, 50), p95: pct(publishMs, 95), p99: pct(publishMs, 99) },
    received,
    deliveryMs: {
      p50: pct(delivery, 50),
      p95: pct(delivery, 95),
      p99: pct(delivery, 99),
      max: pct(delivery, 100),
    },
  }),
)
process.exit(0)

export {}
