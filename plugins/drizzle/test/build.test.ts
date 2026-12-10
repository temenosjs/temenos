import { expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')

// The tsconfig `paths` that let tests share core's source made `bun build` bundle a second copy of
// temenos into the plugin (two registries: the provider would never be found in a user's app).
it('every entry point imports temenos instead of bundling it', () => {
  const script = (
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: { build: string }
    }
  ).scripts.build
  const bunBuild = script.split('&&').find((part) => part.trim().startsWith('bun build')) as string
  const out = mkdtempSync(join(tmpdir(), 'temenos-drizzle-build-'))
  try {
    const args = bunBuild.trim().split(/\s+/).slice(1)
    args[args.indexOf('--outdir') + 1] = out
    const result = Bun.spawnSync(['bun', ...args], { cwd: root })
    expect(result.exitCode).toBe(0)
    for (const entry of ['index.js', 'columns/index.js']) {
      const code = readFileSync(join(out, entry), 'utf8')
      expect(code).toContain('from "temenos"')
      expect(code).not.toContain('function definePlugin')
      expect(code).not.toContain('function database(')
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
