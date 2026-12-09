import { createApp, logger, routes, t } from 'temenos'
import { Email } from 'temenos/schemas'

// #region app
export const app = createApp({
  logger: { level: 'info', redact: ['internalNote', 'payment.card.number'] },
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
