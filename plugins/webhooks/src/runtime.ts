import type { Contract } from 'temenos'
import type { WebhookEvent } from './events'
import type { WebhookStore } from './store'

/** What the plugin keeps per app, for the services and routes. */
export interface WebhooksRuntime {
  readonly store: WebhookStore
  readonly events: readonly WebhookEvent[]
  readonly allowInternal: boolean
  readonly maxEndpoints: number
  /** Looks for due deliveries now instead of at the next tick. */
  wake(): void
  /** Sends everything that is due and waits for it. */
  drain(): Promise<number>
}

/** Found with `provider(Webhooks)`, so two apps in one process keep their own. */
export const Webhooks: Contract<'Webhooks', WebhooksRuntime> = { name: 'Webhooks', version: 1 }
