import { createApp } from 'temenos'

// #region app
export const app = createApp({ timezone: 'Asia/Kolkata' }).get('/ping', () => 'pong')

export type App = typeof app
// #endregion app
