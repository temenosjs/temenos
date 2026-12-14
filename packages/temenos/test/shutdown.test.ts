import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { createApp, definePlugin, ErrorTracker, routes } from '../src'
import { shutdown } from '../src/elysia/shutdown'
import { registryOf } from '../src/plugins/registry'

const quiet = { logger: { level: 'silent' as const } }
const plugin = (name: string, log: string[], stopMs = 0) =>
  definePlugin({
    name,
    onStart: () => void log.push(`${name}:start`),
    onStop: async () => {
      if (stopMs) await Bun.sleep(stopMs)
      log.push(`${name}:stop`)
    },
  })

const serve = (log: string[], slowMs: number, stopMs = 0) => {
  const app = createApp(quiet)
    .use(plugin('db', log, stopMs)())
    .use(plugin('queue', log)())
    .use(
      routes('/x', { public: true }).get('/slow', async () => {
        log.push('slow:begin')
        await Bun.sleep(slowMs)
        log.push('slow:end')
        return { ok: true }
      }),
    )
    .onStop(() => void log.push('app:stop'))
    .listen(0)
  return app
}
const url = (app: ReturnType<typeof serve>, path: string) =>
  `http://localhost:${app.server?.port}${path}`
// plugins start on the first request
const warm = (app: ReturnType<typeof serve>) => fetch(url(app, '/x/none'))

describe('shutdown()', () => {
  it('lets in-flight requests finish, then stops plugins in reverse, then runs the app hooks', async () => {
    const log: string[] = []
    const app = serve(log, 150)
    await warm(app)
    const inflight = fetch(url(app, '/x/slow')).then((r) => r.status)
    await Bun.sleep(30)
    const clean = await shutdown(app, registryOf(app) as never)
    expect(clean).toBe(true)
    expect(await inflight).toBe(200)
    expect(log).toEqual([
      'db:start',
      'queue:start',
      'slow:begin',
      'slow:end',
      'queue:stop',
      'db:stop',
      'app:stop',
    ])
  })

  it('refuses new connections once it began', async () => {
    const log: string[] = []
    const app = serve(log, 150)
    await warm(app)
    const inflight = fetch(url(app, '/x/slow'))
    await Bun.sleep(30)
    const done = shutdown(app, registryOf(app) as never)
    await Bun.sleep(10)
    expect(registryOf(app)?.stopping).toBe(true)
    await expect(fetch(url(app, '/x/slow'), { keepalive: false })).rejects.toThrow()
    await inflight
    await done
  })

  it('cuts requests that outlive the time limit and reports it', async () => {
    const log: string[] = []
    const app = serve(log, 800)
    await warm(app)
    const inflight = fetch(url(app, '/x/slow')).then(
      (r) => r.status,
      () => 'closed',
    )
    await Bun.sleep(30)
    const started = Date.now()
    const clean = await shutdown(app, registryOf(app) as never, 100)
    expect(clean).toBe(false)
    expect(Date.now() - started).toBeLessThan(600)
    expect(await inflight).toBe('closed')
    expect(log).toContain('db:stop')
  })

  it('stops waiting for a plugin that hangs when stopping', async () => {
    const log: string[] = []
    const app = serve(log, 0, 5_000)
    await warm(app)
    const started = Date.now()
    const clean = await shutdown(app, registryOf(app) as never, 150)
    expect(clean).toBe(false)
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('is safe to call twice', async () => {
    const log: string[] = []
    const app = serve(log, 0)
    await warm(app)
    const registry = registryOf(app) as never
    const [a, b] = await Promise.all([shutdown(app, registry), shutdown(app, registry)])
    expect([a, b]).toEqual([true, true])
    expect(log.filter((l) => l === 'db:stop')).toHaveLength(1)
  })

  it('works for an app that never listened (served through handle)', async () => {
    const log: string[] = []
    const app = createApp(quiet)
      .use(plugin('solo', log)())
      .use(routes('/x', { public: true }).get('/', () => 'x'))
    await app.handle(new Request('http://localhost/x'))
    expect(await shutdown(app, registryOf(app) as never)).toBe(true)
    expect(log).toEqual(['solo:start', 'solo:stop'])
  })

  it("runs the app's own onStop hooks when the app never listened", async () => {
    const log: string[] = []
    const app = createApp(quiet).onStop(() => void log.push('app:stop'))
    expect(await shutdown(app, registryOf(app) as never)).toBe(true)
    expect(log).toEqual(['app:stop'])
  })
})

describe('signals', () => {
  afterEach(() => {
    process.removeAllListeners('SIGTERM')
  })

  it('SIGTERM starts a shutdown and exits 0; handlers exist only while listening', async () => {
    const before = process.listenerCount('SIGTERM')
    const log: string[] = []
    const app = serve(log, 0)
    await warm(app)
    expect(process.listenerCount('SIGTERM')).toBe(before + 1)
    const exit = spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    try {
      process.emit('SIGTERM')
      await Bun.sleep(100)
      expect(exit).toHaveBeenCalledWith(0)
      expect(log).toEqual(['db:start', 'queue:start', 'queue:stop', 'db:stop', 'app:stop'])
      expect(registryOf(app)?.stopping).toBe(true)
    } finally {
      exit.mockRestore()
    }
    expect(process.listenerCount('SIGTERM')).toBe(before)
  })

  it('a second signal exits immediately with 1', async () => {
    const log: string[] = []
    const app = serve(log, 0, 300)
    await warm(app)
    const exit = spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    try {
      process.emit('SIGTERM')
      await Bun.sleep(20)
      process.emit('SIGTERM')
      expect(exit).toHaveBeenCalledWith(1)
      await Bun.sleep(400)
    } finally {
      exit.mockRestore()
    }
  })

  it('app.stop() removes the signal handlers too', async () => {
    const before = process.listenerCount('SIGINT')
    const app = serve([], 0)
    await warm(app)
    expect(process.listenerCount('SIGINT')).toBe(before + 1)
    await app.stop()
    expect(process.listenerCount('SIGINT')).toBe(before)
  })
})

describe('a real process', () => {
  it('finishes the in-flight request, stops plugins in reverse and exits 0 on SIGTERM', async () => {
    const child = Bun.spawn(['bun', 'test/fixtures/shutdown-app/main.ts'], {
      cwd: `${import.meta.dir}/..`,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, SLOW_MS: '600' },
    })
    const lines: string[] = []
    const reader = (async () => {
      const decoder = new TextDecoder()
      for await (const chunk of child.stdout)
        lines.push(...decoder.decode(chunk).split('\n').filter(Boolean))
    })()
    const waitFor = async (text: string) => {
      for (let i = 0; i < 100 && !lines.some((l) => l.startsWith(text)); i++) await Bun.sleep(50)
      expect(lines.some((l) => l.startsWith(text))).toBe(true)
    }
    await waitFor('queue:start')
    const port = lines.find((l) => l.startsWith('listening:'))?.split(':')[1]
    const inflight = fetch(`http://localhost:${port}/x/slow`).then(async (r) => [
      r.status,
      await r.json(),
    ])
    await waitFor('slow:begin')
    child.kill('SIGTERM')
    expect(await inflight).toEqual([200, { ok: true }])
    expect(await child.exited).toBe(0)
    await reader
    expect(lines.slice(lines.indexOf('slow:begin'))).toEqual([
      'slow:begin',
      'slow:end',
      'queue:stop',
      'db:stop',
      'app:stop',
    ])
  }, 15_000)
})

describe('a plugin that cannot start', () => {
  it('stops the plugins that started and exits 1 with the plugin named, instead of serving 500s', async () => {
    const child = Bun.spawn(['bun', 'test/fixtures/failing-plugin-app/main.ts'], {
      cwd: `${import.meta.dir}/..`,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const code = await Promise.race([child.exited, Bun.sleep(10_000).then(() => 'still running')])
    if (code === 'still running') child.kill('SIGKILL')
    expect(code).toBe(1)
    const out = await new Response(child.stdout).text()
    expect(out).toContain("plugin 'loan-cache' failed to start; stopping the app")
    expect(out).toContain('LOAN_CACHE_URL')
    expect(out).toContain('shelves:stop')
  }, 15_000)
})

describe('errors nobody caught', () => {
  const tracked = () => {
    const captured: unknown[] = []
    const tracker = definePlugin({
      name: 'tracker',
      provides: ErrorTracker,
      setup: ({ provide }) => provide(ErrorTracker, { capture: (e) => void captured.push(e) }),
    })
    const app = createApp(quiet)
      .use(tracker())
      .use(routes('/x', { public: true }).get('/ping', () => 'pong'))
      .listen(0)
    return { app, captured }
  }

  it('an unhandled rejection is sent to the error tracker and the app keeps running', async () => {
    const { app, captured } = tracked()
    await fetch(url(app as never, '/x/ping'))
    const before = process.listenerCount('unhandledRejection')
    // a real unhandled rejection also reaches the listener; emitting keeps the test runner calm
    process.emit('unhandledRejection', new Error('nobody awaited me'), Promise.resolve())
    expect(captured).toHaveLength(1)
    expect((captured[0] as Error).message).toBe('nobody awaited me')
    expect((await fetch(url(app as never, '/x/ping'))).status).toBe(200)
    await app.stop()
    expect(process.listenerCount('unhandledRejection')).toBe(before - 1)
  })

  it('an uncaught exception is sent to the error tracker, then the app stops and exits 1', async () => {
    const { app, captured } = tracked()
    await fetch(url(app as never, '/x/ping'))
    const exit = spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    try {
      ;(process as NodeJS.EventEmitter).emit(
        'uncaughtException',
        new Error('boom'),
        'uncaughtException',
      )
      await Bun.sleep(150)
      expect(captured).toHaveLength(1)
      expect(exit).toHaveBeenCalledWith(1)
      expect(registryOf(app)?.stopping).toBe(true)
    } finally {
      exit.mockRestore()
    }
  })
})
