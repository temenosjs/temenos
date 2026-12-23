import { defineProjectConfig } from 'temenos/cli'

export const editor =
  // #region devtools
  // temenos.config.ts
  defineProjectConfig({
    tools: [['@temenosjs/devtools', { port: 4500, dashboard: true }]],
  })
// #endregion devtools

export const preview =
  // #region react-email
  // temenos.config.ts
  defineProjectConfig({
    tools: [['@temenosjs/react-email', { port: 4500, files: ['emails/**/*.tsx'] }]],
  })
// #endregion react-email
