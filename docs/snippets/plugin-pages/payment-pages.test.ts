import { afterAll, beforeAll } from 'bun:test'
import { load } from './test-env'

// Mollie reads this one when the app starts, which is after `load` has put the variables back.
const before = process.env.APP_URL
beforeAll(() => {
  process.env.APP_URL = 'https://library.example.com'
})
afterAll(() => {
  if (before === undefined) delete process.env.APP_URL
  else process.env.APP_URL = before
})

// Each of these is the test its page shows, run against the app the page shows.
await load(() => import('./cashfree/src/modules/fines/fines.payments.check'))
await load(() => import('./mollie/src/modules/fines/fines.payments.check'))
await load(() => import('./paddle/src/modules/fines/fines.payments.check'))
await load(() => import('./paypal/src/modules/fines/fines.payments.check'))
await load(() => import('./paystack/src/modules/fines/fines.payments.check'))
