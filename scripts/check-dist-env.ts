// Every package must read NODE_ENV when it runs, not when it was built. `bun build` replaces
// `process.env.NODE_ENV` with "development" unless told otherwise, which turns every production check
// (error stacks, /docs, CORS, the devtools guard) off in what we publish while the tests, which run
// the sources, stay green. Run after `bun run build`.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Glob } from 'bun'

const root = join(import.meta.dir, '..')
const packages = [...new Glob('{packages,plugins}/*/package.json').scanSync(root)].map((p) =>
  join(root, p, '..'),
)
const READ = /process\.env\.NODE_ENV/
const failures: string[] = []
let checked = 0

for (const dir of packages) {
  const src = join(dir, 'src')
  const dist = join(dir, 'dist')
  const build: string = (await Bun.file(join(dir, 'package.json')).json()).scripts?.build ?? ''
  if (
    build.includes('bun build') &&
    !build.includes('--define process.env.NODE_ENV=process.env.NODE_ENV')
  )
    failures.push(`${dir.slice(root.length + 1)} (build script)`)
  if (!existsSync(src) || !existsSync(dist)) continue
  let reads = 0
  for (const file of new Glob('**/*.ts').scanSync(src)) {
    if (file.endsWith('.d.ts') || file.includes('test')) continue
    const code = (await Bun.file(join(src, file)).text())
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    if (READ.test(code)) reads++
  }
  if (reads === 0) continue
  checked++
  let kept = false
  for (const file of new Glob('**/*.js').scanSync(dist)) {
    if (READ.test(await Bun.file(join(dist, file)).text())) kept = true
  }
  if (!kept) failures.push(`${dir.slice(root.length + 1)} (dist)`)
}

if (failures.length) {
  console.error(
    `NODE_ENV was baked into the build of: ${failures.join(', ')}.\n` +
      'Add `--define process.env.NODE_ENV=process.env.NODE_ENV` to its `bun build` script.',
  )
  process.exit(1)
}
console.log(`  ok: ${checked} packages read NODE_ENV at run time`)
