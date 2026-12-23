// A load test for a Temenos JS app or service with k6 (https://k6.io): `k6 run k6.js`.
//
// It ramps up to TARGET_RPS requests per second, holds, and fails when the run breaks the same
// limits the alert rules in ../prometheus/temenos-alerts.yml page on (p95 over 1 s, over 5% errors).
// Edit `requests` to the routes your users call most, in about the mix they call them.
//
//   BASE_URL=https://staging.example.com TOKEN=... TARGET_RPS=200 k6 run k6.js
//
// Settings (environment variables): BASE_URL (default http://localhost:3000), TOKEN (sent as a
// bearer token when set), TARGET_RPS (default 50), HOLD (default 5m). Raise the app's rate limit
// for the test (createApp({ security: { rateLimit } })) or every request past it answers 429.

import { check } from 'k6'
import http from 'k6/http'

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000'
const TARGET = Number(__ENV.TARGET_RPS || 50)
const HOLD = __ENV.HOLD || '5m'
const headers = { 'content-type': 'application/json' }
if (__ENV.TOKEN) headers.authorization = `Bearer ${__ENV.TOKEN}`

/** The routes to call and how often, relative to each other. Change these to your app's. */
const requests = [
  { weight: 6, method: 'GET', path: '/health' },
  { weight: 3, method: 'GET', path: '/ready' },
  // { weight: 5, method: 'GET', path: '/books?limit=20' },
  // { weight: 1, method: 'POST', path: '/loans', body: () => ({ bookId: 1 + Math.floor(Math.random() * 100) }) },
]
const total = requests.reduce((sum, r) => sum + r.weight, 0)

export const options = {
  scenarios: {
    load: {
      executor: 'ramping-arrival-rate',
      startRate: 1,
      timeUnit: '1s',
      preAllocatedVUs: Math.max(10, TARGET),
      maxVUs: TARGET * 10,
      stages: [
        { target: TARGET, duration: '1m' },
        { target: TARGET, duration: HOLD },
        { target: 0, duration: '30s' },
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.05'],
    http_req_duration: ['p(95)<1000'],
    checks: ['rate>0.95'],
  },
}

export default function () {
  // a route picked at random, in proportion to its weight
  let pick = Math.random() * total
  let request = requests[0]
  for (const candidate of requests) {
    pick -= candidate.weight
    if (pick < 0) {
      request = candidate
      break
    }
  }
  const body = request.body ? JSON.stringify(request.body()) : null
  const res = http.request(request.method, `${BASE_URL}${request.path}`, body, {
    headers,
    tags: { name: `${request.method} ${request.path.split('?')[0]}` },
  })
  check(res, { 'not a server error': (r) => r.status < 500 && r.status !== 0 })
}
