// A WebSocket load test for a Temenos JS app with k6 (https://k6.io): `k6 run k6-ws.js`.
//
// Opens CONNS sockets to WS_PATH (spread over the instances in BASE_URLS), holds them for HOLD,
// and has each send MESSAGE every PING seconds. Counts what the sockets receive, so with a
// `channels` route you see every realtime message reach every socket. Fails the run when more
// than 1% of sockets cannot connect, when an answer takes over 500 ms (p95), or when an
// `{ error }` frame comes back.
//
//   BASE_URLS=https://a.staging.example.com,https://b.staging.example.com TOKEN=... \
//   WS_PATH=/loans/live CONNS=2000 HOLD=5m k6 run k6-ws.js
//
// Settings (environment variables): BASE_URLS (default http://localhost:3000), WS_PATH (default
// /live), TOKEN (sent as a bearer token when set), CONNS (default 500), RAMP (default 1m), HOLD
// (default 5m), PING (seconds between messages, default 10; 0 sends none), MESSAGE (the JSON each
// socket sends, default {"type":"ping"}). Turn the socket's messageLimit up or off for the test.
//
// One k6 process holds a few thousand sockets per CPU core before k6 itself becomes the limit:
// for more, run k6 on several machines, or watch k6's CPU and stop trusting its numbers past 80%.

import exec from 'k6/execution'
import { WebSocket } from 'k6/experimental/websockets'
import { Counter, Rate, Trend } from 'k6/metrics'

const BASES = (__ENV.BASE_URLS || 'http://localhost:3000').split(',')
const WS_PATH = __ENV.WS_PATH || '/live'
const CONNS = Number(__ENV.CONNS || 500)
const RAMP = __ENV.RAMP || '1m'
const HOLD = __ENV.HOLD || '5m'
const PING = Number(__ENV.PING ?? 10)
const MESSAGE = __ENV.MESSAGE || '{"type":"ping"}'
const headers = __ENV.TOKEN ? { authorization: `Bearer ${__ENV.TOKEN}` } : {}

const seconds = (text) =>
  Number.parseInt(text, 10) * (text.endsWith('m') ? 60 : text.endsWith('h') ? 3600 : 1)
const lifetime = (seconds(RAMP) + seconds(HOLD)) * 1000

const answer = new Trend('ws_answer_time', true)
const events = new Counter('ws_channel_messages')
const errorFrames = new Counter('ws_error_frames')
const failed = new Rate('ws_failed')

export const options = {
  scenarios: {
    sockets: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { target: CONNS, duration: RAMP },
        { target: CONNS, duration: HOLD },
      ],
      gracefulRampDown: '5s',
      gracefulStop: '10s',
    },
  },
  thresholds: {
    ws_failed: ['rate<0.01'],
    ws_answer_time: ['p(95)<500'],
    ws_error_frames: ['count<1'],
  },
}

export default function () {
  const base = BASES[exec.vu.idInTest % BASES.length]
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}${WS_PATH}`, null, { headers })
  let sentAt = 0
  let timer
  ws.onopen = () => {
    failed.add(false)
    if (PING > 0) {
      timer = setInterval(
        () => {
          sentAt = Date.now()
          ws.send(MESSAGE)
        },
        PING * 1000 * (0.5 + Math.random()),
      )
    }
    // each socket stays open until the end of the run
    const left = lifetime - (Date.now() - exec.scenario.startTime)
    setTimeout(
      () => {
        clearInterval(timer)
        ws.close()
      },
      Math.max(left, 1000),
    )
  }
  ws.onmessage = (e) => {
    let frame
    try {
      frame = JSON.parse(e.data)
    } catch {
      return
    }
    if (frame && frame.event !== undefined && frame.id !== undefined) events.add(1)
    else if (frame && frame.error) errorFrames.add(1)
    else if (sentAt) {
      answer.add(Date.now() - sentAt)
      sentAt = 0
    }
  }
  ws.onerror = () => {
    failed.add(true)
    clearInterval(timer)
  }
}
