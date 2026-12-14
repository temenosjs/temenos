/**
 * The public API gate (ADR-095). For every published package and every entry point in its
 * `exports`, API Extractor reads the built `.d.ts` and writes what a user can import to
 * `api/<package>[-<subpath>].api.md`. Those reports are committed.
 *
 *   bun run api:check    fails when the built API differs from the committed reports
 *   bun run api:update   rewrites the reports; commit them with the change that caused them
 *
 * A change to a report is the acknowledgement: it shows up in the pull request's diff for review.
 * Needs `bun run build` first (it reads `dist/`).
 */
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import {
  Extractor,
  ExtractorConfig,
  ExtractorLogLevel,
  type IConfigFile,
} from '@microsoft/api-extractor'

const root = resolve(import.meta.dir, '../..')
const reportFolder = join(root, 'api')
const tempFolder = join(root, 'node_modules/.cache/api-report')
const update = process.argv.includes('--update')
const only = process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length)

interface Entry {
  pkg: string
  folder: string
  subpath: string
  types: string
}

function entries(): Entry[] {
  const out: Entry[] = []
  for (const group of ['packages', 'plugins']) {
    for (const name of readdirSync(join(root, group)).sort()) {
      const folder = join(root, group, name)
      let manifest: {
        name: string
        private?: boolean
        exports?: Record<string, { types?: string } | string>
      }
      try {
        manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
      } catch {
        continue
      }
      if (manifest.private || !manifest.exports) continue
      for (const [subpath, target] of Object.entries(manifest.exports)) {
        const types = typeof target === 'string' ? undefined : target.types
        if (!types) continue
        out.push({ pkg: manifest.name, folder, subpath, types: join(folder, types) })
      }
    }
  }
  return out
}

/** `temenos` + `./testing/contracts` -> `temenos-testing-contracts`; `@temenosjs/drizzle` -> `temenosjs-drizzle`. */
function reportName(entry: Entry): string {
  const base = entry.pkg.replace(/^@/, '').replace(/\//g, '-')
  const sub = entry.subpath === '.' ? '' : `-${entry.subpath.slice(2).replace(/\//g, '-')}`
  return `${base}${sub}`
}

function config(entry: Entry, name: string): IConfigFile {
  return {
    projectFolder: entry.folder,
    mainEntryPointFilePath: entry.types,
    compiler: {
      overrideTsconfig: {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          skipLibCheck: true,
          jsx: 'react-jsx',
          types: ['bun'],
        },
        include: [relative(entry.folder, dirname(entry.types))],
      },
    },
    apiReport: {
      enabled: true,
      reportFileName: name,
      reportFolder,
      reportTempFolder: tempFolder,
      includeForgottenExports: false,
    },
    docModel: { enabled: false },
    dtsRollup: { enabled: false },
    tsdocMetadata: { enabled: false },
    messages: {
      compilerMessageReporting: { default: { logLevel: ExtractorLogLevel.Warning } },
      extractorMessageReporting: {
        default: { logLevel: ExtractorLogLevel.Warning },
        // release tags (@public/@beta) are not used; @experimental in TSDoc marks unstable API
        'ae-missing-release-tag': { logLevel: ExtractorLogLevel.None },
        // a type reachable from the API but not exported is listed in the report instead
        'ae-forgotten-export': { logLevel: ExtractorLogLevel.None, addToApiReportFile: true },
        'ae-internal-missing-underscore': { logLevel: ExtractorLogLevel.None },
        'ae-unresolved-link': { logLevel: ExtractorLogLevel.None },
      },
      tsdocMessageReporting: { default: { logLevel: ExtractorLogLevel.None } },
    },
  }
}

mkdirSync(reportFolder, { recursive: true })
mkdirSync(tempFolder, { recursive: true })

const all = entries().filter((e) => !only || e.pkg === only)
const expected = new Set(all.map((e) => `${reportName(e)}.api.md`))
const changed: string[] = []
const failed: string[] = []

for (const entry of all) {
  const name = reportName(entry)
  const extractorConfig = ExtractorConfig.prepare({
    configObject: config(entry, name),
    configObjectFullPath: join(entry.folder, 'api-extractor.json'),
    packageJsonFullPath: join(entry.folder, 'package.json'),
  })
  const result = Extractor.invoke(extractorConfig, {
    localBuild: update,
    showVerboseMessages: false,
    messageCallback: (message) => {
      // keep the output to what matters: errors, and the report-changed notice we print ourselves
      if (message.logLevel !== ExtractorLogLevel.Error) message.handled = true
    },
  })
  if (result.errorCount > 0) failed.push(name)
  else if (result.apiReportChanged) changed.push(name)
}

// a report whose package or entry point is gone is a removed API too
const stale = readdirSync(reportFolder).filter(
  (f) => f.endsWith('.api.md') && !expected.has(f) && !only,
)
if (update) for (const f of stale) rmSync(join(reportFolder, f))

if (failed.length) {
  console.error(`API Extractor failed for: ${failed.join(', ')}`)
  process.exit(1)
}
if (update) {
  console.log(
    `${all.length} API reports written to api/.` +
      (changed.length ? ` Changed: ${changed.join(', ')}.` : ' No changes.') +
      (stale.length ? ` Removed: ${stale.join(', ')}.` : ''),
  )
} else if (changed.length || stale.length) {
  console.error(
    [
      'The public API changed:',
      ...changed.map((n) => `  changed  api/${n}.api.md`),
      ...stale.map((f) => `  removed  api/${f}`),
      '',
      'If this is intended, run `bun run build && bun run api:update` and commit api/ with the change.',
      'A breaking change to the public or plugin API also needs an ADR (design/DESIGN.md §3) and a',
      'major changeset once 1.0 is out. Changed temp reports are in node_modules/.cache/api-report.',
    ].join('\n'),
  )
  process.exit(1)
} else {
  console.log(`Public API unchanged (${all.length} entry points).`)
}
