// Writes log lines through the default (buffered) standard output, then ends the way HOW says.
// Run with NODE_ENV=production: under NODE_ENV=test the logger writes each line at once.
import { createLogger } from '../../../src/logger/logger'

const log = createLogger({ level: 'info', redact: [], flaggedKeys: () => new Set() })
const count = Number(process.env.COUNT ?? 1000)
for (let i = 0; i < count; i++) log.info('line', { i, pad: 'x'.repeat(40) })
const how = process.env.HOW ?? 'end'
if (how === 'exit') process.exit(3)
if (how === 'throw') throw new Error('boom')
if (how === 'error-then-hang') {
  log.error('fatal', { i: count })
  // an error line is written at once: the parent reads it while this process is still running
  setTimeout(() => {}, 60_000)
}
