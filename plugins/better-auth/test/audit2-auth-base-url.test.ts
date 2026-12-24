import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, it } from 'bun:test'
import { betterAuth as createAuth } from 'better-auth'
import { createApp, definePlugin, type LogRecord, setLogLevel } from 'temenos'
import { betterAuth } from '../src'

const saved = process.env.NODE_ENV
afterEach(() => {
  if (saved === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = saved
})

/** The lines the plugin writes about its address while the app starts. */
async function started(baseURL: string, mode: string) {
  process.env.NODE_ENV = mode
  const auth = createAuth({
    database: new Database(':memory:'),
    emailAndPassword: { enabled: true },
    secret: 'a-very-long-test-secret-value-0123456789',
    baseURL,
    logger: { disabled: true },
  })
  await (await auth.$context).runMigrations()
  const lines: LogRecord[] = []
  const capture = definePlugin({
    name: 'capture',
    setup: ({ onLog }) => onLog((line) => lines.push(line)),
  })
  const app = createApp({ logger: { level: 'silent' } })
    .use(capture())
    .use(betterAuth(auth))
  setLogLevel(app, 'warn')
  // the first request waits for the plugins to start
  const res = await app.handle(new Request('http://localhost/api/auth/ok'))
  setLogLevel(app, 'silent')
  return {
    status: res.status,
    lines: lines.filter((l) => String(l.msg).includes("Better Auth's address")),
  }
}

describe("betterAuth(): the instance's address in production", () => {
  it('writes an error line for a localhost address, says what breaks, and still starts', async () => {
    for (const url of ['http://localhost:3000', 'http://127.0.0.1:3000']) {
      const { status, lines } = await started(url, 'production')
      expect(status).toBe(200)
      expect(lines.length).toBe(1)
      expect(lines[0]?.level).toBe('error')
      expect(lines[0]?.msg).toContain('without Secure')
      expect(lines[0]?.msg).toContain('reset')
      expect(lines[0]?.msg).toContain('BETTER_AUTH_URL')
    }
  })

  it('warns about another plain http address', async () => {
    const { lines } = await started('http://library.example', 'production')
    expect(lines.map((l) => l.level)).toEqual(['warn'])
  })

  it('is silent for an https address, and while developing', async () => {
    expect((await started('https://library.example', 'production')).lines).toEqual([])
    expect((await started('http://localhost:3000', 'development')).lines).toEqual([])
  })
})
