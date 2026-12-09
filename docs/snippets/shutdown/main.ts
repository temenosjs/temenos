import { createApp, definePlugin, routes } from 'temenos'

export const events: string[] = []

// #region app
const database = definePlugin({
  name: 'database',
  onStart: () => void events.push('database connected'),
  onStop: () => void events.push('database closed'), // runs after in-flight requests finish
})

export const app = createApp()
  .use(database())
  .use(routes('/loans', { public: true }).get('/', () => []))

// Starting the server also installs the SIGTERM / SIGINT handlers.
// On a signal: stop accepting, finish in-flight requests, stop plugins in reverse order, exit.
export const start = (port: number) => app.listen(port)
// #endregion app
