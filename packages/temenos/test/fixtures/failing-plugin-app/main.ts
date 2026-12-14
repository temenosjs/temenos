// A server whose cache plugin cannot start: the process must stop, not serve 500s.
import { createApp, definePlugin } from '../../../src'

const say = (line: string) => process.stdout.write(`${line}\n`)

const shelves = definePlugin({
  name: 'shelves',
  onStart: () => say('shelves:start'),
  onStop: () => say('shelves:stop'),
})
const cache = definePlugin({
  name: 'loan-cache',
  setup: () => {
    throw new Error('loan-cache(): no connection string. Set LOAN_CACHE_URL.')
  },
})

createApp({ logger: { level: 'error' } })
  .use(shelves())
  .use(cache())
  .listen(0, (server) => {
    say(`listening:${server.port}`)
  })
