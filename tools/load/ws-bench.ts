// The server's cost per WebSocket message: CONNS sockets to `bench.ts` over a port each keep WINDOW
// messages in flight until N answers came back; prints messages per second and, with SERVER_PID,
// the server's CPU time per message (from /proc, so the client's own work is left out).
//
//   PORT=3200 taskset -c 0 bun bench.ts | cat >/dev/null &
//   SERVER_PID=$! taskset -c 2,3 bun ws-bench.ts
//
// SCENARIO=channel publishes instead (one message in, a channel frame out to every socket).
import { readFileSync } from 'node:fs'

const port = Number(process.env.PORT ?? 3200)
const conns = Number(process.env.CONNS ?? 50)
const window = Number(process.env.WINDOW ?? 16)
const total = Number(process.env.N ?? 300_000)
const pid = process.env.SERVER_PID

/** The server's [user, system] CPU ticks (1/100 s). */
function cpuTicks(): [number, number] {
  if (!pid) return [0, 0]
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  return [Number(fields[11]), Number(fields[12])]
}

const frame = JSON.stringify({ type: 'ping', bookId: 7, t: 1 })
let answered = 0
let sent = 0
let started = 0
let ticks: [number, number] = [0, 0]
let finish: () => void
const finished = new Promise<void>((resolve) => {
  finish = resolve
})
let warm = true
const WARMUP = Math.min(20_000, total / 5)

const sockets = await Promise.all(
  Array.from(
    { length: conns },
    () =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/live/socket`)
        ws.onopen = () => resolve(ws)
        ws.onerror = reject
        ws.onmessage = (event) => {
          if (typeof event.data === 'string' && event.data.includes('"error"')) {
            console.error(event.data)
            process.exit(1)
          }
          answered++
          if (warm && answered >= WARMUP) {
            warm = false
            answered = 0
            started = performance.now()
            ticks = cpuTicks()
          }
          if (!warm && answered >= total) return finish()
          if (sent < total + WARMUP + conns * window) {
            sent++
            ws.send(frame)
          }
        }
      }),
  ),
)
for (const ws of sockets) for (let i = 0; i < window; i++, sent++) ws.send(frame)
await finished
const seconds = (performance.now() - started) / 1000
const [user, system] = cpuTicks()
const perMessage = (t: number) => ((t * 10_000) / total).toFixed(2)
console.log(
  `${Math.round(total / seconds)} msgs/s` +
    (pid
      ? `, server CPU ${perMessage(user - ticks[0] + system - ticks[1])} µs/msg` +
        ` (user ${perMessage(user - ticks[0])}, kernel ${perMessage(system - ticks[1])})`
      : ''),
)
for (const ws of sockets) ws.close()
process.exit(0)
