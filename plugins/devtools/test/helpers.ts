import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Surroundings } from '../src/guard'

export const REPO = join(import.meta.dir, '../../..')
export const SRC = join(REPO, 'packages/temenos/src')
export const SECRET = 'fines-signing-secret-0123456789abcdef'

/** A developer's laptop: no CI, no container, not production. */
export const laptop: Surroundings = {
  env: { NODE_ENV: 'development' },
  exists: () => false,
  read: () => undefined,
}

export async function write(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true })
    await writeFile(join(dir, path), text)
  }
}

/** A small library app in its own git repository, importing the repository sources. */
export async function app(extra: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'devtools-'))
  await write(dir, {
    'package.json': '{ "name": "loans-app", "private": true }',
    'temenos.config.ts': 'export default {}\n',
    '.gitignore': 'node_modules\n.env\n.env.*\n',
    'src/config/env.ts': `import { defineEnv, t } from '${SRC}/index'
export const env = defineEnv({
  LIBRARY_NAME: t.String({ default: 'City Library' }),
  FINE_PER_DAY: t.Numeric({ default: 5, minimum: 0 }),
  LOAN_MODE: t.Union([t.Literal('strict'), t.Literal('relaxed')], { default: 'strict' }),
  FINES_SECRET: t.String({ minLength: 32, secret: true }),
})
`,
    'src/app.ts': `import { createApp } from '${SRC}/index'
import { env } from './config/env'
void env
export const app = createApp()
`,
    '.env': `FINES_SECRET=${SECRET}\n`,
    ...extra,
  })
  Bun.spawnSync(['git', 'init', '-q'], { cwd: dir })
  return dir
}
