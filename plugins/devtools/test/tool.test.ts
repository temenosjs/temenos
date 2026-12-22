import { afterAll, describe, expect, it } from 'bun:test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildCommand } from '../../../packages/temenos/src/cli/commands/run'
import { loadProjectConfig } from '../../../packages/temenos/src/cli/config'
import { runCli } from '../../../packages/temenos/src/cli/runner'
import type { DevContext } from '../../../packages/temenos/src/cli/tools'
import * as entry from '../src/index'
import { makeTool } from '../src/tool'
import { app, laptop } from './helpers'

const nodeEnv = process.env.NODE_ENV ?? 'test'
process.env.NODE_ENV = 'development'
// every test file runs in one process, so the next one must not inherit this
afterAll(() => {
  process.env.NODE_ENV = nodeEnv
})

const context = async (dir: string, restarts: string[], logs: string[]): Promise<DevContext> => ({
  root: dir,
  config: await loadProjectConfig(dir),
  restart: async (reason) => void restarts.push(reason),
  log: (text) => void logs.push(text),
})

describe('the package', () => {
  it('exports only the tool (nothing an app could mount)', () => {
    expect(Object.keys(entry)).toEqual(['default'])
    const tool = entry.default({})
    expect(tool.name).toBe('devtools')
    expect(tool.commands?.map((c) => c.name)).toEqual(['env'])
  })

  it('is not part of a production build of an app that lists it', async () => {
    const dir = await app({
      'temenos.config.ts': `export default { tools: ['${join(import.meta.dir, '../src/index.ts')}'] }\n`,
      'src/main.ts': "import { app } from './app'\napp.listen(Number(process.env.PORT ?? 3000))\n",
    })
    const out: string[] = []
    const code = await runCli(['build', '--json'], {
      commands: [buildCommand],
      version: '0.0.0',
      cwd: dir,
      tty: false,
      stdout: (s) => void out.push(s),
      stderr: () => {},
    })
    expect(code).toBe(0)
    const bundle = await readFile(join(dir, 'dist/main.js'), 'utf8')
    for (const marker of ['devtools', 'env editor', '.env.local', 'TMN_DEVTOOLS'])
      expect(bundle).not.toContain(marker)
  }, 60_000)
})

describe('the dev hook', () => {
  it('refuses to start in production, CI or a container', async () => {
    const dir = await app()
    for (const env of [{ NODE_ENV: 'production' }, { CI: 'true' }]) {
      const logs: string[] = []
      const tool = makeTool({}, { ...laptop, env })
      const stop = await tool.dev?.(await context(dir, [], logs))
      expect(stop).toBeUndefined()
      expect(logs.join('\n')).toContain('not started')
    }
  })

  it('starts the dashboard, and restarts the app once when .env.local really changes', async () => {
    const dir = await app()
    const restarts: string[] = []
    const logs: string[] = []
    const tool = makeTool({ port: 0 }, laptop)
    const stop = (await tool.dev?.(await context(dir, restarts, logs))) as () => void
    try {
      const url = logs.find((l) => l.startsWith('env editor: '))?.slice('env editor: '.length)
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//)
      expect((await fetch(url as string)).status).toBe(200)
      await writeFile(join(dir, '.env.local'), "FINE_PER_DAY='3'\n")
      for (let i = 0; i < 40 && restarts.length === 0; i++) await Bun.sleep(50)
      expect(restarts).toEqual(['.env.local changed'])
      // the same content again is not a change
      await writeFile(join(dir, '.env.local'), "FINE_PER_DAY='3'\n")
      await writeFile(join(dir, '.env.example'), 'FINE_PER_DAY=\n')
      await Bun.sleep(400)
      expect(restarts).toEqual(['.env.local changed'])
    } finally {
      stop()
    }
  }, 30_000)
})
