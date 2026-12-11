import { circuitBreaker, http } from 'temenos'

// #region client
// one client per service you call: base address, credentials and defaults in one place
const gateway = http.create({
  baseUrl: 'https://pay.example.com/v1',
  headers: { authorization: 'Bearer from-your-env' },
  timeout: '5s',
})

export async function chargeFine(memberId: string, amount: number, fineId: string) {
  // a POST is retried only with an idempotencyKey (sent as `Idempotency-Key`)
  const response = await gateway.post('/charges', {
    json: { memberId, amount },
    idempotencyKey: `fine-${fineId}`,
  })
  return response.json<{ id: string }>()
}
// #endregion client

// #region breaker
// after 5 failures in 30 s, calls fail at once for 15 s instead of waiting on a dead service
const payments = circuitBreaker(chargeFine, { name: 'payments', failures: 5, resetAfter: '15s' })
export const charge = (memberId: string, amount: number, fineId: string) =>
  payments(memberId, amount, fineId)
// #endregion breaker
