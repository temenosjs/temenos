// WebSockets at scale: CONNS sockets spread over the instances in BASE_URLS, held for HOLD, each
// pinging every PING seconds, while a publisher posts PUB_RPS realtime messages a second to
// /live/publish (round robin over the instances). Every socket should receive every message,
// whichever instance it is on (Redis pub/sub).
//
//   BASE_URLS=http://127.0.0.1:3101,http://127.0.0.1:3102 TOKEN=... CONNS=4000 k6 run k6-ws.js
//
// Measures: ws_connecting (upgrade time), ws_ping_rtt (message -> handler -> answer),
// ws_delivery (publish -> socket), ws_received vs ws_expected.
import { check } from 'k6'
import exec from 'k6/execution'
import { WebSocket } from 'k6/experimental/websockets'
import http from 'k6/http'
import { Counter, Rate, Trend } from 'k6/metrics'

const BASES = (__ENV.BASE_URLS || 'http://127.0.0.1:3101').split(',')
const TOKEN = __ENV.TOKEN || ''
const CONNS = Number(__ENV.CONNS || 1000)
const RAMP = __ENV.RAMP || '30s'
const HOLD = __ENV.HOLD || '60s'
const PING = Number(__ENV.PING || 10)
const PUB_RPS = Number(__ENV.PUB_RPS || 5)

const rtt = new Trend('ws_ping_rtt', true)
const delivery = new Trend('ws_delivery', true)
const received = new Counter('ws_received')
const published = new Counter('ws_published')
const opened = new Counter('ws_opened')
const failed = new Rate('ws_failed')
const errors = new Counter('ws_error_frames')

const holdSeconds = Number.parseInt(HOLD, 10) * (HOLD.endsWith('m') ? 60 : 1)
const rampSeconds = Number.parseInt(RAMP, 10) * (RAMP.endsWith('m') ? 60 : 1)

export const options = {
  scenarios: {
    sockets: {
      executor: 'ramping-vus',
      exec: 'socket',
      startVUs: 0,
      stages: [
        { target: CONNS, duration: RAMP },
        { target: CONNS, duration: HOLD },
      ],
      gracefulRampDown: '5s',
      gracefulStop: '10s',
    },
    publisher: {
      executor: 'constant-arrival-rate',
      exec: 'publish',
      rate: PUB_RPS,
      timeUnit: '1s',
      // start once every socket is open, stop before they close
      startTime: `${rampSeconds + 5}s`,
      duration: `${Math.max(holdSeconds - 15, 5)}s`,
      preAllocatedVUs: 20,
      maxVUs: 200,
    },
  },
  thresholds: {
    ws_failed: ['rate<0.01'],
    ws_ping_rtt: ['p(95)<500'],
    ws_delivery: ['p(95)<1000'],
  },
}

const auth = { authorization: `Bearer ${TOKEN}` }

export function socket() {
  const base = BASES[exec.vu.idInTest % BASES.length]
  const url = `${base.replace(/^http/, 'ws')}/live/socket`
  const started = Date.now()
  const ws = new WebSocket(url, null, { headers: auth })
  let pinger
  // a socket stays open until the end of the test (closed by k6 at its end)
  const lifetime = (rampSeconds + holdSeconds) * 1000 - (started - exec.scenario.startTime)
  ws.onopen = () => {
    opened.add(1)
    failed.add(false)
    pinger = setInterval(
      () => {
        ws.send(JSON.stringify({ type: 'ping', t: Date.now() }))
      },
      PING * 1000 * (0.5 + Math.random()),
    )
    setTimeout(
      () => {
        clearInterval(pinger)
        ws.close()
      },
      Math.max(lifetime, 1000),
    )
  }
  ws.onmessage = (e) => {
    const frame = JSON.parse(e.data)
    if (frame.event === 'book-updates') {
      received.add(1)
      delivery.add(Date.now() - frame.data.sentAt)
    } else if (frame.pong !== undefined) {
      rtt.add(Date.now() - frame.pong)
    } else if (frame.error) {
      errors.add(1)
    }
  }
  ws.onerror = () => {
    failed.add(true)
    clearInterval(pinger)
  }
}

export function publish() {
  const base = BASES[exec.scenario.iterationInTest % BASES.length]
  const res = http.post(
    `${base}/live/publish`,
    JSON.stringify({ bookId: exec.scenario.iterationInTest, status: 'borrowed' }),
    { headers: { ...auth, 'content-type': 'application/json' }, tags: { name: 'publish' } },
  )
  if (check(res, { published: (r) => r.status === 201 })) published.add(1)
}
