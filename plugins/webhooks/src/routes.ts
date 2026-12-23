import { currentTenant, type RouteGuard, routes, t } from 'temenos'
import { Pagination, paginated } from 'temenos/schemas'
import { WebhookError, webhookDeliveries, webhookEndpoints } from './services'

/** Options of `webhookRoutes()`. */
export interface WebhookRoutesOptions {
  /**
   * Whose endpoints the logged-in user manages. Default: the current tenant. An app without
   * tenants says it here: `(user) => user.id`, the same id its `webhookEvent({ owner })` answers.
   */
  owner?: (user: { id: string }) => string
  /** The role a user needs, such as `'admin'`. Default: any logged-in user. */
  role?: string | string[]
  /** Checks to run after the login check, such as `requireMembership()`. */
  guard?: RouteGuard | readonly RouteGuard[]
  /** The OpenAPI tag. Default `'Webhooks'`. */
  tag?: string
}

const Endpoint = t.Object({
  id: t.String(),
  url: t.String(),
  description: t.Nullable(t.String()),
  events: t.Array(t.String(), { description: 'The event types it receives; empty means all' }),
  enabled: t.Boolean(),
  disabledReason: t.Nullable(t.String()),
  failingSince: t.Nullable(t.Date()),
  createdAt: t.Date(),
  updatedAt: t.Date(),
})
const Secret = t.String({ description: 'Signing secret (whsec_…). Shown once: store it now' })

/** `UnionEnum` fills in its first value when a query leaves it out, unless told not to. */
const Status = t.UnionEnum(['pending', 'delivered', 'failed'], { default: undefined })

const Delivery = t.Object({
  id: t.String(),
  endpointId: t.String(),
  messageId: t.String({ description: 'The webhook-id header' }),
  eventType: t.String(),
  payload: t.Object({ type: t.String(), timestamp: t.String(), data: t.Any() }),
  status: Status,
  attempts: t.Integer(),
  nextAttemptAt: t.Nullable(t.Date()),
  log: t.Array(
    t.Object({
      at: t.String(),
      durationMs: t.Integer(),
      status: t.Nullable(t.Integer()),
      error: t.Nullable(t.String()),
      response: t.Nullable(t.String()),
    }),
  ),
  createdAt: t.Date(),
  finishedAt: t.Nullable(t.Date()),
})

const UrlField = t.String({
  minLength: 1,
  maxLength: 2000,
  examples: ['https://example.com/hooks'],
})
const Events = t.Array(t.String({ maxLength: 200 }), { maxItems: 200 })
const Description = t.Nullable(t.String({ maxLength: 500 }))
const Id = t.Object({ id: t.String({ maxLength: 100 }) })
const DeliveryId = t.Object({
  id: t.String({ maxLength: 100 }),
  deliveryId: t.String({ maxLength: 100 }),
})

/**
 * Routes that let your customers manage their own endpoints: list, create, change, remove, rotate
 * the secret, send a test event, read the delivery log and resend. Add them after `webhooks()`.
 * Whoever may call them decides where the tenant's data is sent, so limit them with `role` or
 * `guard`.
 *
 * @example
 * createApp().use(webhooks({ store, events: [LoanCreated] })).use(webhookRoutes('/webhooks', { role: 'admin' }))
 */
export function webhookRoutes<const Prefix extends string = '/webhooks'>(
  prefix: Prefix = '/webhooks' as Prefix,
  options: WebhookRoutesOptions = {},
) {
  const whose = (user: { id: string }) => {
    const owner = options.owner ? options.owner(user) : currentTenant()
    if (!owner)
      throw new Error(
        "webhookRoutes(): there is no current tenant. Set createApp({ tenant }), or say whose endpoints a user manages: webhookRoutes('/webhooks', { owner: (user) => user.id }).",
      )
    return { owner }
  }
  // a test or a resend makes the app call the customer's server: so many a minute per owner
  const paced = (max: number) => ({
    rateLimit: {
      max,
      per: '1m' as const,
      by: ({ user, tenant }: { user: { id: string } | null; tenant: string | null }) => {
        const owner = user && options.owner ? options.owner(user) : tenant
        return owner ? `webhooks:${owner}` : null
      },
    },
  })
  const access = (options.role === undefined ? {} : { role: options.role }) as { role: never }
  /** The delivery, when it belongs to the endpoint in the path. */
  const deliveryOf = async (params: { id: string; deliveryId: string }, owner: string) => {
    const delivery = await webhookDeliveries.get(params.deliveryId, { owner })
    if (delivery.endpointId !== params.id) throw WebhookError.WEBHOOK_DELIVERY_NOT_FOUND()
    return delivery
  }

  return routes(prefix, {
    tag: options.tag ?? 'Webhooks',
    errors: WebhookError,
    ...(options.guard && { guard: options.guard }),
  })
    .get('/', ({ user }) => webhookEndpoints.list(whose(user)), {
      ...access,
      response: t.Array(Endpoint),
      detail: { summary: 'List webhook endpoints' },
    })
    .post('/', ({ user, body }) => webhookEndpoints.create({ ...body, ...whose(user) }), {
      ...access,
      body: t.Object({
        url: UrlField,
        events: t.Optional(Events),
        description: t.Optional(Description),
      }),
      response: t.Composite([Endpoint, t.Object({ secret: Secret })]),
      detail: { summary: 'Add a webhook endpoint' },
    })
    .get('/event-types', () => webhookEndpoints.eventTypes(), {
      ...access,
      response: t.Array(
        t.Object({ name: t.String(), description: t.Nullable(t.String()), schema: t.Any() }),
      ),
      detail: { summary: 'List the event types' },
    })
    .get('/:id', ({ user, params }) => webhookEndpoints.get(params.id, whose(user)), {
      ...access,
      params: Id,
      response: Endpoint,
      detail: { summary: 'Get a webhook endpoint' },
    })
    .patch(
      '/:id',
      ({ user, params, body }) => webhookEndpoints.update(params.id, body, whose(user)),
      {
        ...access,
        params: Id,
        body: t.Object({
          url: t.Optional(UrlField),
          events: t.Optional(Events),
          description: t.Optional(Description),
          enabled: t.Optional(t.Boolean()),
        }),
        response: Endpoint,
        detail: { summary: 'Change a webhook endpoint' },
      },
    )
    .delete(
      '/:id',
      async ({ user, params }) => {
        await webhookEndpoints.remove(params.id, whose(user))
        return { removed: true }
      },
      {
        ...access,
        params: Id,
        response: t.Object({ removed: t.Boolean() }),
        detail: { summary: 'Remove a webhook endpoint and its delivery log' },
      },
    )
    .post(
      '/:id/rotate-secret',
      ({ user, params, body }) =>
        webhookEndpoints.rotateSecret(params.id, {
          ...whose(user),
          ...(body?.revokeOld && { keepOldFor: 0 }),
        }),
      {
        ...access,
        params: Id,
        body: t.Optional(
          t.Object({
            revokeOld: t.Optional(
              t.Boolean({ description: 'Stop signing with the old secret at once, after a leak' }),
            ),
          }),
        ),
        response: t.Object({ secret: Secret }),
        detail: { summary: 'Give an endpoint a new signing secret' },
      },
    )
    .post('/:id/test', ({ user, params }) => webhookEndpoints.test(params.id, whose(user)), {
      ...access,
      ...paced(10),
      params: Id,
      response: Delivery,
      detail: { summary: 'Send a webhook.test event' },
    })
    .get(
      '/:id/deliveries',
      async ({ user, params, query }) => {
        await webhookEndpoints.get(params.id, whose(user))
        return webhookDeliveries.list({ ...query, endpointId: params.id, ...whose(user) })
      },
      {
        ...access,
        params: Id,
        query: t.Composite([
          Pagination,
          t.Object({
            status: t.Optional(Status),
            eventType: t.Optional(t.String({ maxLength: 200 })),
          }),
        ]),
        response: paginated(Delivery),
        detail: { summary: 'The delivery log of an endpoint' },
      },
    )
    .get(
      '/:id/deliveries/:deliveryId',
      ({ user, params }) => deliveryOf(params, whose(user).owner),
      {
        ...access,
        params: DeliveryId,
        response: Delivery,
        detail: { summary: 'Get a delivery' },
      },
    )
    .post(
      '/:id/deliveries/:deliveryId/resend',
      async ({ user, params }) => {
        const { owner } = whose(user)
        await deliveryOf(params, owner)
        return webhookDeliveries.resend(params.deliveryId, { owner })
      },
      {
        ...access,
        ...paced(60),
        params: DeliveryId,
        response: Delivery,
        detail: { summary: 'Send a delivery again' },
      },
    )
}
