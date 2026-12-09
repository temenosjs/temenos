// A real server process for the shutdown test: prints one line per event.
import { createApp, definePlugin, routes } from '../../../src'

const say = (line: string) => process.stdout.write(`${line}\n`)

const plugin = (name: string) =>
  definePlugin({
    name,
    onStart: () => say(`${name}:start`),
    onStop: async () => {
      await Bun.sleep(20)
      say(`${name}:stop`)
    },
  })

const app = createApp({ logger: { level: 'silent' } })
  .use(plugin('db')())
  .use(plugin('queue')())
  .use(
    routes('/x', { public: true }).get('/slow', async () => {
      say('slow:begin')
      await Bun.sleep(Number(process.env.SLOW_MS ?? 400))
      say('slow:end')
      return { ok: true }
    }),
  )
  .onStop(() => say('app:stop'))
  .listen(0, (server) => {
    say(`listening:${server.port}`)
  })

// start the plugins now instead of at the first request
await fetch(`http://localhost:${app.server?.port}/x/nothing`).catch(() => undefined)
