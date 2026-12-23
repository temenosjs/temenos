import { createApp, definePlugin } from 'temenos'

// #region config
export const app = createApp({
  ops: {
    // /health and /ready are on; /metrics is off until asked for
    ready: { path: '/ready' },
    metrics: { token: 'a-long-random-token-from-env' }, // callers send "Authorization: Bearer <token>"
  },
})
// #endregion config

// #region heap
export const debuggable = createApp({
  ops: { heap: { token: 'another-long-random-token-of-32-chars' } }, // or `heap: true` with HEAP_TOKEN set
})
// #endregion heap

// #region plugin
/** A plugin reports whether what it depends on is up: `/ready` answers 503 while it is not. */
export const ledger = definePlugin({
  name: 'ledger',
  setup: () => {},
  health: async (ctx) => {
    ctx.logger.debug('checking the ledger')
    return true // or `false`, or throw
  },
})
// #endregion plugin
