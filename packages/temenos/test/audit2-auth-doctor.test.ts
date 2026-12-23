import { afterEach, describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authUrlCheck } from '../src/cli/commands/inspect'

const made: string[] = []
const saved = { NODE_ENV: process.env.NODE_ENV, BETTER_AUTH_URL: process.env.BETTER_AUTH_URL }
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true })
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

/** A project folder with the files given, as `tmn doctor` would find it. */
async function project(files: Record<string, string>, plugin = true) {
  const root = await mkdtemp(join(tmpdir(), 'audit2-doctor-'))
  made.push(root)
  const all = {
    'package.json': JSON.stringify({
      dependencies: { temenos: '^1', ...(plugin && { '@temenosjs/better-auth': '^1' }) },
    }),
    'src/auth/auth.ts': 'export const auth = createAuth({ baseURL: env.BETTER_AUTH_URL })\n',
    ...files,
  }
  for (const [name, text] of Object.entries(all)) {
    await mkdir(join(root, name, '..'), { recursive: true })
    await writeFile(join(root, name), text)
  }
  return authUrlCheck(root, join(root, 'src'))
}

describe('tmn doctor: the address Better Auth is given', () => {
  it('is not checked for an app without Better Auth, or one that does not read the variable', async () => {
    delete process.env.NODE_ENV
    expect(await project({}, false)).toBeUndefined()
    expect(await project({ 'src/auth/auth.ts': 'export const auth = 1\n' })).toBeUndefined()
  })

  it('is fine while there is no deployment', async () => {
    process.env.NODE_ENV = 'test'
    expect(await project({})).toMatchObject({ id: 'auth-url', status: 'ok' })
  })

  it('warns when the deployment leaves it out or gives a local or plain http address', async () => {
    process.env.NODE_ENV = 'test'
    const missing = await project({ '.env.production': 'DATABASE_URL=postgres://db/library\n' })
    expect(missing).toMatchObject({ id: 'auth-url', status: 'warn' })
    expect(missing?.message).toContain('without Secure')
    expect(missing?.message).toContain('reset')
    for (const text of [
      'BETTER_AUTH_URL=http://localhost:3000\n',
      'BETTER_AUTH_URL="http://127.0.0.1:3000"\n',
      'BETTER_AUTH_URL=http://library.example\n',
    ])
      expect([text, (await project({ '.env.production': text }))?.status]).toEqual([text, 'warn'])
    const manifest = await project({
      'infra/k8s/app.yaml':
        '        - name: BETTER_AUTH_URL\n          value: "http://localhost:3000"\n',
    })
    expect(manifest?.status).toBe('warn')
  })

  it('is content with a public https address', async () => {
    process.env.NODE_ENV = 'test'
    const check = await project({ '.env.production': 'BETTER_AUTH_URL=https://library.example\n' })
    expect(check).toMatchObject({ id: 'auth-url', status: 'ok' })
  })

  it('warns when doctor itself runs in production with the default', async () => {
    process.env.NODE_ENV = 'production'
    delete process.env.BETTER_AUTH_URL
    expect((await project({}))?.status).toBe('warn')
    process.env.BETTER_AUTH_URL = 'https://library.example'
    expect((await project({}))?.status).toBe('ok')
  })
})
