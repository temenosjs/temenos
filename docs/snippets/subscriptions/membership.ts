import { drizzle } from '@temenosjs/drizzle'
import { stripe } from '@temenosjs/stripe'
import { SQL } from 'bun'
import { and, eq, lt } from 'drizzle-orm'
import { drizzle as drizzleClient } from 'drizzle-orm/bun-sql'
import { boolean, pgTable, text } from 'drizzle-orm/pg-core'
import {
  createApp,
  database,
  definePlans,
  errors,
  on,
  routes,
  SubscriptionChanged,
  SubscriptionPaymentFailed,
  subscriptions,
  t,
} from 'temenos'

// #region plans
// src/modules/membership/membership.plans.ts
export const plans = definePlans({
  reader: {
    name: 'Reader',
    price: { INR: 19_900, USD: 400 }, // paise and cents: 199.00 INR or 4.00 USD
    every: 'month',
    trialDays: 14,
  },
  family: { name: 'Family', price: { INR: 199_900, USD: 4_000 }, every: 'year' },
})
// #endregion plans

// #region table
// src/modules/membership/membership.schema.ts
export const memberships = pgTable('memberships', {
  id: text('id').primaryKey(), // the provider's subscription id
  memberId: text('member_id').notNull(), // your `reference`
  provider: text('provider').notNull(),
  plan: text('plan').notNull(),
  state: text('state').notNull(),
  access: boolean('access').notNull(),
  periodEnd: text('period_end'),
  cancelsAt: text('cancels_at'),
  customerId: text('customer_id'),
  checkedAt: text('checked_at').notNull(),
})

export const MembershipError = errors({
  ALREADY_SUBSCRIBED: [409, 'You already have a membership'],
  MEMBERSHIP_NEEDED: [402, 'This needs a membership'],
})
// #endregion table

const client = new SQL(
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
  { max: 2 },
)
const db = database(drizzleClient({ client, schema: { memberships } }))
const APP_URL = 'https://library.example.com' // env.APP_URL in a real app

// #region listen
// src/modules/membership/membership.service.ts
export const membershipListeners = on(
  SubscriptionChanged,
  async function saveMembership({ id, reference, ...subscription }) {
    const { provider, plan, state, access, periodEnd, cancelsAt, customerId, checkedAt } =
      subscription
    const row = { provider, plan, state, access, periodEnd, cancelsAt, customerId, checkedAt }
    await db
      .insert(memberships)
      .values({ id, memberId: reference, ...row })
      .onConflictDoUpdate({
        target: memberships.id,
        set: row,
        // an older event that arrives late changes nothing
        setWhere: lt(memberships.checkedAt, checkedAt),
      })
  },
)
// #endregion listen

export const reminded: string[] = []

// #region failed
export const paymentFailedListeners = on(
  SubscriptionPaymentFailed,
  async function askForAnotherCard({ subscriptionId, reference, provider }) {
    const { url } = await subscriptions.manage(subscriptionId, {
      provider,
      returnUrl: `${APP_URL}/membership`,
    })
    await remindMember(reference, url) // your mail.queue(...)
  },
)
// #endregion failed

async function remindMember(memberId: string, url: string) {
  reminded.push(`${memberId} ${url}`)
}

// #region service
export const membershipService = {
  /** The member's membership that gives access now, if any. */
  async current(memberId: string) {
    const [row] = await db
      .select()
      .from(memberships)
      .where(and(eq(memberships.memberId, memberId), eq(memberships.access, true)))
    return row
  },

  /** Call this at the top of anything only paying members may do. */
  async require(memberId: string) {
    const membership = await this.current(memberId)
    if (!membership) throw MembershipError.MEMBERSHIP_NEEDED()
    return membership
  },

  async start(memberId: string, plan: keyof typeof plans) {
    if (await this.current(memberId)) throw MembershipError.ALREADY_SUBSCRIBED()
    // someone who was a member before has had the trial
    const [before] = await db.select().from(memberships).where(eq(memberships.memberId, memberId))
    return subscriptions.start({
      plan: plans[plan],
      currency: 'INR',
      reference: memberId,
      ...(before && { trialDays: 0 }),
      ...(before?.customerId && { customerId: before.customerId }),
      successUrl: `${APP_URL}/membership?done`,
      cancelUrl: `${APP_URL}/membership`,
    })
  },
}
// #endregion service

// #region routes
// src/modules/membership/membership.routes.ts
const Plan = t.Object({ plan: t.Union([t.Literal('reader'), t.Literal('family')]) })
const Url = t.Object({ url: t.String() })

export const membershipRoutes = routes('/membership', {
  tag: 'Membership',
  errors: MembershipError,
})
  .post('/', ({ user, body }) => membershipService.start(user.id, body.plan), {
    body: Plan,
    response: Url,
  })
  .patch(
    '/',
    async ({ user, body }) => {
      const { id, provider } = await membershipService.require(user.id)
      const changed = await subscriptions.change(id, { plan: plans[body.plan], provider })
      return { plan: changed.plan }
    },
    { body: Plan, response: t.Object({ plan: t.String() }) },
  )
  .delete(
    '/',
    async ({ user }) => {
      const { id, provider } = await membershipService.require(user.id)
      const { cancelsAt } = await subscriptions.cancel(id, { provider })
      return { cancelsAt }
    },
    { response: t.Object({ cancelsAt: t.Nullable(t.String()) }) },
  )
// #endregion routes

export const app = createApp({ logger: { level: 'silent' } })
  .use(drizzle(db))
  .use(stripe())
  .use(membershipListeners)
  .use(paymentFailedListeners)
  .use(membershipRoutes)

export { client, db }
