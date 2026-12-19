// HTTP load on the load-test app: a constant arrival rate (RATE requests a second) over the
// instances in BASE_URLS, with a mix of database reads, a write path and health checks.
//
//   BASE_URLS=http://127.0.0.1:3101,http://127.0.0.1:3102 TOKEN=... RATE=2000 HOLD=60s k6 run k6-http.js
import { check } from 'k6'
import exec from 'k6/execution'
import http from 'k6/http'

const BASES = (__ENV.BASE_URLS || 'http://127.0.0.1:3101').split(',')
const RATE = Number(__ENV.RATE || 500)
const headers = { authorization: `Bearer ${__ENV.TOKEN || ''}`, 'content-type': 'application/json' }

const requests = [
  {
    weight: 5,
    name: 'GET /books',
    make: () => ['GET', `/books?limit=20&sort=title&page=${1 + Math.floor(Math.random() * 50)}`],
  },
  {
    weight: 3,
    name: 'GET /books/:id',
    make: () => ['GET', `/books/${1 + Math.floor(Math.random() * 10000)}`],
  },
  {
    weight: 1,
    name: 'GET /books?author=',
    make: () => ['GET', `/books?author=Author%20${Math.floor(Math.random() * 500)}&limit=20`],
  },
  { weight: 1, name: 'GET /health', make: () => ['GET', '/health'] },
]
const total = requests.reduce((s, r) => s + r.weight, 0)

export const options = {
  discardResponseBodies: true,
  scenarios: {
    load: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: __ENV.HOLD || '60s',
      preAllocatedVUs: Math.max(50, RATE / 10),
      maxVUs: RATE,
    },
  },
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<1000'] },
}

export default function () {
  let pick = Math.random() * total
  let request = requests[0]
  for (const r of requests) {
    pick -= r.weight
    if (pick < 0) {
      request = r
      break
    }
  }
  const [method, path] = request.make()
  const base = BASES[exec.scenario.iterationInTest % BASES.length]
  const res = http.request(method, `${base}${path}`, null, {
    headers,
    tags: { name: request.name },
  })
  check(res, { 'status 2xx': (r) => r.status >= 200 && r.status < 300 })
}
