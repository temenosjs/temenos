import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { app, SRC } from './helpers'

describe('tmn dev with devtools (end to end)', () => {
  it('an edit in the dashboard reaches the restarted app', async () => {
    const port = (() => {
      const s = Bun.serve({ port: 0, fetch: () => new Response('') })
      const p = s.port as number
      s.stop(true)
      return p
    })()
    const dir = await app({
      'temenos.config.ts': `export default { tools: [['${join(import.meta.dir, '../src/index.ts')}', { port: 0 }]] }\n`,
      'src/main.ts': `import { env } from './config/env'\nBun.serve({ port: ${port}, fetch: () => new Response(String(env.FINE_PER_DAY)) })\n`,
    })
    // a developer's machine: not CI (this suite may run in CI), allowed in this test container
    const quiet = Object.fromEntries(
      ['CI', 'GITHUB_ACTIONS', 'CONTINUOUS_INTEGRATION'].map((k) => [k, '']),
    )
    const child = Bun.spawn(['bun', join(SRC, 'cli/bin.ts'), 'dev'], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, ...quiet, NODE_ENV: 'development', TMN_DEVTOOLS_ALLOW_CONTAINER: '1' },
    })
    const stderr: string[] = []
    const reader = (async () => {
      const decoder = new TextDecoder()
      for await (const chunk of child.stderr) stderr.push(decoder.decode(chunk))
    })()
    const value = () =>
      fetch(`http://127.0.0.1:${port}/`).then(
        (r) => r.text(),
        () => '',
      )
    const waitFor = async (check: () => Promise<boolean> | boolean) => {
      for (let i = 0; i < 300; i++) {
        if (await check()) return true
        await Bun.sleep(50)
      }
      return false
    }
    try {
      expect(await waitFor(async () => (await value()) === '5')).toBe(true)
      expect(await waitFor(() => stderr.join('').includes('env editor: '))).toBe(true)
      const url = /env editor: (\S+)/.exec(stderr.join(''))?.[1] as string
      const port2 = new URL(url).port
      const saved = await fetch(`${url}api/env`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port2}` },
        body: JSON.stringify({ name: 'FINE_PER_DAY', value: '42' }),
      })
      expect(saved.status).toBe(200)
      expect(await waitFor(async () => (await value()) === '42')).toBe(true)
      expect(stderr.join('')).toContain('Restarting the app: .env.local changed')
    } finally {
      child.kill('SIGTERM')
      await child.exited
      await reader
    }
  }, 60_000)
})
