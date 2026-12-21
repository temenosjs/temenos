import { createApp, logger, routes, t } from 'temenos'
import { Email } from 'temenos/schemas'

// #region app
export const app = createApp({
  logger: {
    level: 'info',
    // the loans module's own logger (`logger.child({ module: 'loans' })`) writes debug lines too
    levels: { loans: 'debug' },
    redact: ['internalNote', 'payment.card.number'],
    // every failed or slow request, and one successful request in four
    requests: { sampleRate: 0.25, slowMs: 500 },
  },
}).use(
  routes('/members', { public: true }).post(
    '/',
    ({ body }) => {
      // `email` is pii (Email() flags it), so it is hidden in the log line
      logger.info('member joined', { member: body })
      return { ok: true }
    },
    { body: t.Object({ name: t.String(), email: Email() }) },
  ),
)
// #endregion app
