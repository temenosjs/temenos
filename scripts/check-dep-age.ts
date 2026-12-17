// Fails when a published package asks for a dependency whose oldest allowed version is younger than
// 14 days. Apps that refuse fresh releases (Bun's `install.minimumReleaseAge`, npm's `min-release-age`)
// could not install Temenos then: every version the range allows would be too new for them.
// Run before a release: `bun scripts/check-dep-age.ts` (needs the npm registry).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DAYS = Number(process.argv.find((a) => a.startsWith('--days='))?.slice(7) ?? 14)
const cutoff = Date.now() - DAYS * 24 * 60 * 60 * 1000
const root = join(import.meta.dir, '..')

interface Manifest {
  name: string
  private?: boolean
  dependencies?: Record<string, string>
}

const manifests: Manifest[] = []
for (const dir of ['packages', 'plugins']) {
  for (const name of readdirSync(join(root, dir))) {
    try {
      manifests.push(JSON.parse(readFileSync(join(root, dir, name, 'package.json'), 'utf8')))
    } catch {}
  }
}

const ours = (name: string) => name === 'temenos' || name.startsWith('@temenosjs/')
const packuments = new Map<string, Promise<{ time: Record<string, string> }>>()
const packument = (name: string) => {
  let found = packuments.get(name)
  if (!found) {
    found = fetch(`https://registry.npmjs.org/${name.replace('/', '%2F')}`).then((r) => {
      if (!r.ok) throw new Error(`${name}: registry answered ${r.status}`)
      return r.json() as Promise<{ time: Record<string, string> }>
    })
    packuments.set(name, found)
  }
  return found
}

const problems: string[] = []
await Promise.all(
  manifests
    .filter((m) => !m.private)
    .flatMap((m) =>
      Object.entries(m.dependencies ?? {})
        .filter(([dep, range]) => !ours(dep) && !range.startsWith('workspace:'))
        .map(async ([dep, range]) => {
          const { time } = await packument(dep)
          const allowed = Object.keys(time)
            .filter((v) => v !== 'created' && v !== 'modified' && Bun.semver.satisfies(v, range))
            .sort(Bun.semver.order)
          const oldest = allowed[0]
          if (!oldest) problems.push(`${m.name}: ${dep}@${range} matches no published version`)
          else if (Date.parse(time[oldest] as string) > cutoff)
            problems.push(
              `${m.name}: ${dep}@${range}: its oldest allowed version ${oldest} is from ${time[oldest]?.slice(0, 10)}, under ${DAYS} days old. Lower the minimum.`,
            )
        }),
    ),
)

if (problems.length > 0) {
  console.error(problems.sort().join('\n'))
  process.exit(1)
}
console.log(`Every dependency range allows a version at least ${DAYS} days old.`)
