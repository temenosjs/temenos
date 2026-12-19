// The security audit gate (design/AUDIT.md O6), run in CI and before a release: `bun run audit`.
//
// 1. `bun audit --production` must find nothing: no advisory in a runtime dependency of the published
//    packages, with no exceptions.
// 2. The whole tree (docs site, CLIs, dev tools) must find nothing either, except the advisories listed
//    in scripts/audit-allowed.json. Each entry names the advisory, the package and why it cannot reach
//    a user. A new advisory fails the build until it is fixed (an upgrade, or an `overrides` entry in
//    package.json) or listed with a reason. An entry that no longer matches anything is reported so it
//    can be removed.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

interface Allowed {
  id: string
  package: string
  reason: string
}
interface Advisory {
  url: string
  title: string
  severity: string
}

const root = join(import.meta.dir, '..')
const allowed: Allowed[] = JSON.parse(
  readFileSync(join(import.meta.dir, 'audit-allowed.json'), 'utf8'),
)
for (const a of allowed) {
  if (!/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/.test(a.id) || !a.package || !a.reason?.trim())
    throw new Error(
      `scripts/audit-allowed.json: each entry needs a GHSA id, a package and a reason: ${JSON.stringify(a)}`,
    )
}

const run = (args: string[]) => {
  const proc = Bun.spawnSync(['bun', 'audit', ...args], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() }
}

let failed = false

const production = run(['--production'])
process.stdout.write(production.out)
if (production.code !== 0) {
  console.error(
    `${production.err}\nbun audit --production: a runtime dependency has a known advisory (no exceptions here).`,
  )
  failed = true
}

const full = run(['--json'])
let report: Record<string, Advisory[]>
try {
  report = full.out.trim() ? JSON.parse(full.out) : {}
} catch {
  console.error(
    `bun audit --json did not answer with JSON (exit ${full.code}):\n${full.out}${full.err}`,
  )
  process.exit(1)
}

const seen = new Set<string>()
const unlisted: string[] = []
for (const [pkg, advisories] of Object.entries(report)) {
  for (const advisory of advisories) {
    const id = advisory.url.split('/').pop() ?? advisory.url
    if (allowed.some((a) => a.id === id && a.package === pkg)) {
      seen.add(`${pkg} ${id}`)
      continue
    }
    unlisted.push(`  ${pkg}: ${advisory.severity}: ${advisory.title} (${advisory.url})`)
  }
}

const listed = allowed.length
console.log(
  `bun audit (whole tree): ${seen.size} allowed of ${listed} listed, ${unlisted.length} not allowed`,
)
for (const a of allowed) {
  if (!seen.has(`${a.package} ${a.id}`))
    console.warn(
      `  no longer found, remove it from scripts/audit-allowed.json: ${a.package} ${a.id}`,
    )
}
if (unlisted.length > 0) {
  console.error(
    [
      'bun audit found advisories that are not in scripts/audit-allowed.json:',
      ...unlisted,
      'Upgrade the package (or pin a fixed version in the root package.json `overrides`). If it only',
      'runs in development and no fix fits its dependents, list it with the reason it cannot reach a user.',
      'Run `bun audit` for the dependency paths.',
    ].join('\n'),
  )
  failed = true
}

process.exit(failed ? 1 : 0)
