import { webhookDeliveries, webhookEndpoints } from '@temenosjs/webhooks'

// #region manage
/** Adds an endpoint for the current tenant and sends it a first event. */
export async function connect(url: string) {
  const { id, secret } = await webhookEndpoints.create({ url, events: ['loan.created'] })
  await webhookEndpoints.test(id)
  return { id, secret } // show the secret now: it cannot be read again
}

/** Sends every delivery that failed for good once more, after the customer fixed their server. */
export async function resendFailed(endpointId: string) {
  const { data } = await webhookDeliveries.list({ endpointId, status: 'failed', limit: 100 })
  for (const delivery of data) await webhookDeliveries.resend(delivery.id)
  return data.length
}
// #endregion manage

// #region rotate
/** Both secrets are signed with for two days, so the customer can change theirs in between. */
export const rotate = (id: string) => webhookEndpoints.rotateSecret(id, { keepOldFor: '48h' })

/** After a leak: the old secret stops working at once. */
export const replaceLeaked = (id: string) => webhookEndpoints.rotateSecret(id, { keepOldFor: 0 })
// #endregion rotate
