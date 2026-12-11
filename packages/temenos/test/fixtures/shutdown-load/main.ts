// A real server process for the shutdown-under-load test. It prints one line per event:
// `began:<id>` and `ended:<id>` around each unit of work, then `drained` when the plugin stops.
import { createApp, definePlugin, routes } from '../../../src'

const say = (line: string) => process.stdout.write(`${line}\n`)
let open = 0

const ledger = definePlugin({
  name: 'ledger',
  onStart: () => say('ledger:start'),
  onStop: async () => {
    // stopping plugins must not run while work is still open
    say(`ledger:stop open=${open}`)
  },
})

const app = createApp({ logger: { level: 'silent' }, security: { rateLimit: false } })
  .use(ledger())
  .use(
    routes('/loans', { public: true }).post('/', async ({ request }) => {
      const id = request.headers.get('x-test-id')
      open++
      say(`began:${id}`)
      await Bun.sleep(20 + Math.floor(Math.random() * 180))
      open--
      say(`ended:${id}`)
      return { id }
    }),
  )
  .onStop(() => say('app:stop'))
  .listen(0, (server) => {
    say(`listening:${server.port}`)
  })

await fetch(`http://localhost:${app.server?.port}/loans/none`).catch(() => undefined)
