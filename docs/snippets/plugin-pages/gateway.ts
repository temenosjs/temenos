import { gateway } from '@temenosjs/gateway'

export const withOwnSettings = () =>
  // #region route
  gateway({
    routes: {
      '/catalog': 'catalog',
      '/reports': { service: 'reports', timeout: '20s', retry: false }, // slow, and only once
    },
  })
// #endregion route
