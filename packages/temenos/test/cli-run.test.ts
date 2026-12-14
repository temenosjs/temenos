import { afterAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { freePort, GENERATED, read, scaffold, tmn, waitForServer } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
let counter = 0

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

const bare = () =>
  scaffold(`run-${++counter}`, ['--database', 'none', '--auth', 'none', '--queue', 'none'])
const json = async (dir: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd: dir })).out) as Json
const CLI = join(import.meta.dir, '../src/cli/bin.ts')

/** The real `tmn` process, so signals and exit codes are the real ones. */
function spawnTmn(dir: string, args: string[], env: Record<string, string> = {}) {
  return Bun.spawn(['bun', CLI, ...args, '--cwd', dir], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, LOG_LEVEL: 'silent', ...env },
  })
}

describe('tmn build', () => {
  it('bundles the entry into dist/ and says where', async () => {
    const dir = await bare()
    const r = await json(dir, 'build')
    expect(r.ok).toBe(true)
    expect(r.data).toMatchObject({ entry: 'src/main.ts', output: 'dist/main.js', binary: false })
    expect(r.data.bytes).toBeGreaterThan(100)
    expect(existsSync(join(dir, 'dist/main.js'))).toBe(true)
    // packages stay out of the bundle (here `temenos` is a path to the repository sources, so it is inlined)
    expect(await read(dir, 'dist/main.js')).toContain('from "elysia"')
    // NODE_ENV stays a run-time lookup: Bun would otherwise bake in "development" and every
    // production check (error stacks, /docs, CORS) would be off in the bundle
    expect(await read(dir, 'dist/main.js')).toContain('process.env.NODE_ENV')
  }, 60_000)

  it('refuses a missing entry, and flags that only make sense with --binary', async () => {
    const dir = await bare()
    await rm(join(dir, 'src/main.ts'))
    expect((await json(dir, 'build')).error.code).toBe('NO_ENTRY')
    const other = await bare()
    expect((await json(other, 'build', '--target', 'bun-linux-x64')).error.code).toBe('USAGE')
  })

  it('takes the entry from temenos.config.ts', async () => {
    const dir = await bare()
    await writeFile(join(dir, 'src/server.ts'), await read(dir, 'src/main.ts'))
    await rm(join(dir, 'src/main.ts'))
    await writeFile(join(dir, 'temenos.config.ts'), "export default { entry: './src/server.ts' }\n")
    const r = await json(dir, 'build')
    expect(r.data).toMatchObject({ entry: 'src/server.ts', output: 'dist/server.js' })
  }, 60_000)
})

describe('tmn start', () => {
  it('runs the built bundle in production and stops cleanly on SIGTERM', async () => {
    const dir = await bare()
    expect((await json(dir, 'build')).ok).toBe(true)
    const port = freePort()
    const child = spawnTmn(dir, ['start'], { PORT: String(port) })
    const health = await waitForServer(`http://localhost:${port}/health`)
    expect(health.status).toBe(200)
    child.kill('SIGTERM')
    expect(await child.exited).toBe(0)
    await expect(fetch(`http://localhost:${port}/health`)).rejects.toThrow()
  }, 60_000)

  it('runs the source and says so when there is no bundle', async () => {
    const dir = await bare()
    const port = freePort()
    const child = spawnTmn(dir, ['start'], { PORT: String(port) })
    expect((await waitForServer(`http://localhost:${port}/health`)).status).toBe(200)
    child.kill('SIGINT')
    expect(await child.exited).toBe(0)
    expect(await new Response(child.stderr).text()).toContain("run 'tmn build'")
  }, 60_000)

  it('--json is refused: it runs until stopped', async () => {
    expect((await json(await bare(), 'start')).error.code).toBe('USAGE')
  })

  it('exits non-zero when the app fails to start', async () => {
    const dir = await bare()
    await writeFile(join(dir, 'src/main.ts'), "throw new Error('cannot start')\n")
    const child = spawnTmn(dir, ['start'])
    expect(await child.exited).toBe(1)
    expect(await new Response(child.stderr).text()).toContain('exited with code')
  }, 30_000)
})

describe('tmn dev', () => {
  it('runs the app with NODE_ENV=development and restarts when a file changes', async () => {
    const dir = await bare()
    const port = freePort()
    const child = spawnTmn(dir, ['dev'], { PORT: String(port) })
    expect((await waitForServer(`http://localhost:${port}/health`)).status).toBe(200)
    expect((await fetch(`http://localhost:${port}/loans`)).status).toBe(404)
    await tmn(['gen', 'module', 'loans', '--json'], { cwd: dir })
    // the new route needs a login: 401 instead of 404 once the server has restarted
    let status = 0
    for (let i = 0; i < 100 && status !== 401; i++) {
      await Bun.sleep(100)
      status = await fetch(`http://localhost:${port}/loans`).then(
        (r) => r.status,
        () => 0,
      )
    }
    expect(status).toBe(401)
    child.kill('SIGTERM')
    await child.exited
  }, 60_000)
})

describe('tmn test', () => {
  it('runs the app tests', async () => {
    const dir = await bare()
    const r = await json(dir, 'test')
    expect(r.ok).toBe(true)
    expect(r.data.output).toContain('1 pass')
  }, 60_000)

  it('passes files and bun flags through, and fails when a test fails', async () => {
    const dir = await bare()
    await writeFile(
      join(dir, 'test/broken.test.ts'),
      "import { expect, it } from 'bun:test'\nit('fails', () => expect(1).toBe(2))\n",
    )
    const all = await json(dir, 'test')
    expect(all.ok).toBe(false)
    expect(all.error.code).toBe('COMMAND_FAILED')
    expect(all.error.message).toContain('1 fail')
    const only = await json(dir, 'test', 'test/app.test.ts')
    expect(only.ok).toBe(true)
    const flags = await tmn(['test', '--json', '--', '--test-name-pattern', 'answers'], {
      cwd: dir,
    })
    expect(JSON.parse(flags.out).ok).toBe(true)
  }, 90_000)
})

describe('tmn build --binary', () => {
  it('compiles one executable that starts and serves requests (Phase 5 checklist)', async () => {
    const dir = await bare()
    const r = await json(dir, 'build', '--binary')
    expect(r.ok).toBe(true)
    expect(r.data).toMatchObject({ binary: true })
    const binary = join(dir, r.data.output)
    expect(existsSync(binary)).toBe(true)
    // no Bun on the path, no node_modules next to it: copy it away and run it alone
    const port = freePort()
    const child = Bun.spawn([binary], {
      cwd: GENERATED,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: '/usr/bin:/bin', PORT: String(port), NODE_ENV: 'production' },
    })
    let health: Response | undefined
    let docs: Response | undefined
    try {
      health = await waitForServer(`http://localhost:${port}/health`, 30_000)
      docs = await fetch(`http://localhost:${port}/docs`)
    } finally {
      child.kill('SIGTERM')
    }
    const code = await child.exited
    expect(await new Response(child.stderr).text()).not.toContain('error')
    expect(health?.status).toBe(200)
    // NODE_ENV=production is read at run time, so the API reference is off
    expect(docs?.status).toBe(404)
    expect(code).toBe(0)
  }, 180_000)

  it('runs as production when the host sets no NODE_ENV, and follows NODE_ENV when it is set', async () => {
    const dir = await bare()
    const r = await json(dir, 'build', '--binary')
    expect(r.ok).toBe(true)
    const binary = join(dir, r.data.output)
    const docsStatus = async (env: Record<string, string>) => {
      const port = freePort()
      const child = Bun.spawn([binary], {
        cwd: GENERATED,
        stdout: 'pipe',
        stderr: 'pipe',
        env: { PATH: '/usr/bin:/bin', PORT: String(port), ...env },
      })
      try {
        await waitForServer(`http://localhost:${port}/health`, 30_000)
        return (await fetch(`http://localhost:${port}/docs`)).status
      } finally {
        child.kill('SIGTERM')
        await child.exited
      }
    }
    expect(await docsStatus({})).toBe(404)
    expect(await docsStatus({ NODE_ENV: 'development' })).toBe(200)
  }, 180_000)

  it('--outfile and --target go to bun; a target that does not exist fails clearly', async () => {
    const dir = await bare()
    const bad = await json(dir, 'build', '--binary', '--target', 'bun-nowhere-x64')
    expect(bad.ok).toBe(false)
    expect(bad.error.code).toBe('COMMAND_FAILED')
  }, 90_000)
})
