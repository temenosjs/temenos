import { WebhookEndpointDisabled } from '@temenosjs/webhooks'
import { mail, on } from 'temenos'

const emailOfAdmin = async (_owner: string) => 'admin@example.com'

// #region disabled
export const tellCustomer = on(WebhookEndpointDisabled, async function tellCustomer(endpoint) {
  await mail.queue({
    to: await emailOfAdmin(endpoint.owner),
    subject: 'We stopped sending your webhooks',
    text: `Your endpoint ${endpoint.url} is switched off: ${endpoint.reason}.`,
  })
})
// #endregion disabled
