/**
 * Writes the parts of the docs site that come from the code, so they cannot drift from it:
 * the API reference (TypeDoc, from TSDoc), the CLI, environment variable, defaults, error code and
 * official plugin pages. Everything lands in `docs/reference/` (git-ignored). Run by `bun run build`.
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { resolveConfig } from '../../packages/temenos/src/app/config'
import { commands } from '../../packages/temenos/src/cli/commands'
import { TOOLS } from '../../packages/temenos/src/cli/mcp/tools'
import { PLUGINS } from '../../packages/temenos/src/cli/plugins'
import { defaultCode } from '../../packages/temenos/src/errors/http-exception'
import { REASON_PHRASES } from '../../packages/temenos/src/errors/http-status'

const root = join(import.meta.dir, '..', '..')
const docs = join(root, 'docs')
const out = join(docs, 'reference')

/** A table cell: `|` and `<` outside code spans are escaped (a page is also Vue, which reads `<name>` as a tag). */
const cell = (text: unknown) =>
  String(text ?? '')
    .split(/(`[^`]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/</g, '&lt;')))
    .join('')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ')
const table = (head: string[], rows: unknown[][]) =>
  [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
  ].join('\n')

async function write(name: string, text: string) {
  await mkdir(out, { recursive: true })
  await writeFile(join(out, name), `${text.trim()}\n`)
}

// ------------------------------------------------------------------ API reference (TypeDoc)

/** One re-export file per documented entry point, so modules are named `temenos/schemas`, `@temenos/stripe`. */
async function apiReference() {
  const tool = join(root, 'tools', 'typedoc')
  const entries = join(tool, 'entries')
  await rm(entries, { recursive: true, force: true })
  const files: string[] = []
  const add = async (module: string, target: string) => {
    const file = join(entries, module === '' ? 'index.ts' : `${module}.ts`)
    await mkdir(dirname(file), { recursive: true })
    const from = relative(dirname(file), target).replace(/\.ts$/, '')
    await writeFile(file, `export * from '${from.startsWith('.') ? from : `./${from}`}'\n`)
    files.push(file)
  }
  const core = join(root, 'packages', 'temenos')
  const pkg = JSON.parse(await readFile(join(core, 'package.json'), 'utf8')) as {
    exports: Record<string, unknown>
  }
  for (const key of Object.keys(pkg.exports)) {
    const sub = key === '.' ? '' : key.slice(2)
    await add(sub === '' ? 'temenos/index' : `temenos/${sub}`, join(core, 'src', sub, 'index.ts'))
  }
  for (const name of (await readdir(join(root, 'plugins'))).sort()) {
    const dir = join(root, 'plugins', name)
    if (!existsSync(join(dir, 'src', 'index.ts'))) continue
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
      exports?: Record<string, unknown>
    }
    for (const key of Object.keys(manifest.exports ?? { '.': 1 })) {
      if (key.endsWith('package.json')) continue
      const sub = key === '.' ? '' : key.slice(2)
      const target = join(dir, 'src', sub, 'index.ts')
      if (!existsSync(target)) continue
      await add(sub === '' ? `@temenos/${name}/index` : `@temenos/${name}/${sub}`, target)
    }
  }
  await rm(join(out, 'api'), { recursive: true, force: true })
  const child = Bun.spawn(['bunx', 'typedoc', '--basePath', entries, '--entryPoints', ...files], {
    cwd: tool,
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if ((await child.exited) !== 0) throw new Error('typedoc failed')
  await repositoryPaths(join(out, 'api'))
}

/**
 * "Defined in" links go to the repository, but TypeDoc shows their text relative to the folder of
 * entry files (`../../../packages/...`). Show the path in the repository.
 */
async function repositoryPaths(api: string) {
  for await (const file of new Bun.Glob('**/*.md').scan(api)) {
    const path = join(api, file)
    const text = await readFile(path, 'utf8')
    if (text.includes('[../../../')) await writeFile(path, text.replaceAll('[../../../', '['))
  }
}

// ------------------------------------------------------------------ CLI

async function cliPage() {
  const sections = commands.map((c) => {
    const flags = Object.entries(c.flags ?? {})
    return [
      `## tmn ${c.name}`,
      '',
      c.summary,
      '',
      '```',
      // a second form in the same usage is indented by two spaces: give it the command name too
      `tmn ${c.usage ?? c.name}`.replace(/\n {2}(?=\S)/g, '\ntmn '),
      '```',
      ...(flags.length
        ? [
            '',
            table(
              ['Flag', 'Value', 'Meaning'],
              flags.map(([name, f]) => [
                `\`--${name}\`${f.short ? ` (\`-${f.short}\`)` : ''}`,
                f.type === 'string' ? 'text' : '',
                f.description,
              ]),
            ),
          ]
        : []),
    ].join('\n')
  })
  await write(
    'cli.md',
    [
      '# CLI reference',
      '',
      'Every `tmn` command with its flags, generated from the commands themselves. Every command also takes `--json`, `--yes` and `--cwd <dir>`; see the [CLI guide](/guides/cli) for how to use them.',
      '',
      ...sections,
    ].join('\n\n'),
  )
}

// ------------------------------------------------------------------ plugins and environment

/** One page per official plugin: its README, with links made site-relative, and what `tmn add` writes. */
async function pluginDetailPages() {
  for (const p of PLUGINS) {
    const dir = p.package.replace('@temenos/', '')
    const readme = await readFile(join(root, 'plugins', dir, 'README.md'), 'utf8')
    if (!readme.startsWith(`# ${p.package}`))
      throw new Error(`plugins/${dir}/README.md must start with '# ${p.package}'`)
    const body = readme
      .replace(/\]\((?:\.\.\/)+docs\/guides\/([a-z-]+)\.md(#[^)]*)?\)/g, '](/guides/$1$2)')
      .replace(/<(?![/a-zA-Z!])/g, '&lt;')
    const vars = [...(p.appEnv ?? []), ...(p.env ?? [])]
    const extra = [
      '## With `tmn add`',
      '',
      `\`tmn add ${p.name}\` installs \`${p.package}\`, adds it to \`src/app.ts\` and writes what it needs to \`.env.example\`. It provides the **${p.provides}** contract: an app has one provider of each contract ([Plugins and contracts](/guides/concepts-plugins)).`,
      '',
      ...(vars.length
        ? [
            table(
              ['Variable', 'Notes'],
              vars.map((e) => [
                `\`${e.name}\``,
                'schema' in e
                  ? 'checked at startup in `src/config/env.ts`'
                  : (e.comment ?? 'read by the plugin'),
              ]),
            ),
            '',
          ]
        : []),
      '[All official plugins](/reference/plugins) · [Environment variables](/reference/environment)',
    ].join('\n')
    await mkdir(join(out, 'plugins'), { recursive: true })
    await writeFile(join(out, 'plugins', `${p.name}.md`), `${body.trim()}\n\n${extra}\n`)
  }
}

async function pluginPages() {
  await write(
    'plugins.md',
    [
      '# Official plugins',
      '',
      'Every plugin `tmn add <name>` can wire into an app. One provider per contract: an app has one database, one auth provider, one queue, one cache and so on.',
      '',
      table(
        ['Plugin', 'Package', 'Provides', 'Summary'],
        PLUGINS.map((p) => [
          `[\`${p.name}\`](/reference/plugins/${p.name})`,
          `\`${p.package}\``,
          p.provides,
          p.summary,
        ]),
      ),
    ].join('\n'),
  )
  await pluginDetailPages()
  const rows = PLUGINS.flatMap((p) => [
    ...(p.appEnv ?? []).map((e) => [
      `\`${e.name}\``,
      p.package,
      'checked at startup in `src/config/env.ts`',
      e.example === '' ? '(no example)' : `\`${e.example}\``,
    ]),
    ...(p.env ?? []).map((e) => [
      `\`${e.name}\``,
      p.package,
      e.comment ?? 'read by the plugin',
      e.example === '' ? '(no example)' : `\`${e.example}\``,
    ]),
  ])
  await write(
    'environment.md',
    [
      '# Environment variables',
      '',
      'The variables the official plugins read, written to `.env.example` by `tmn add`. Your own variables are declared with `defineEnv` (see [environment variables](/guides/environment-variables)): the app refuses to start when one is missing or invalid, and `secret: true` values are never logged.',
      '',
      table(['Variable', 'Package', 'Notes', 'Example'], rows),
    ].join('\n'),
  )
}

// ------------------------------------------------------------------ MCP tools

async function mcpPage() {
  const sections = TOOLS.map((tool) => {
    const props = Object.entries(tool.inputSchema.properties)
    const required = new Set(tool.inputSchema.required ?? [])
    const kind = tool.annotations.readOnlyHint
      ? 'read-only'
      : tool.annotations.destructiveHint
        ? 'changes the project or database (marked destructive)'
        : 'changes the project'
    return [
      `## \`${tool.name}\``,
      '',
      tool.description,
      '',
      `*${kind}.*`,
      '',
      props.length
        ? table(
            ['Input', 'Type', 'Required', 'Meaning'],
            props.map(([name, prop]) => [
              `\`${name}\``,
              'enum' in prop && prop.enum
                ? prop.enum.map((v) => `\`${v}\``).join(' \\| ')
                : prop.type,
              required.has(name) ? 'yes' : 'no',
              prop.description,
            ]),
          )
        : 'No input.',
    ].join('\n')
  })
  await write(
    'mcp-tools.md',
    [
      '# MCP tools',
      '',
      'The tools `tmn mcp` offers to an AI agent, generated from the server itself. Each runs the `tmn` command of the same name with `--json` in your project folder and returns its answer. See [Build with AI](/guides/build-with-ai) and [the CLI guide](/guides/cli) for how to connect it.',
      '',
      ...sections,
    ].join('\n\n'),
  )
}

// ------------------------------------------------------------------ changelog

/** The changes waiting for the first release, from the changesets; a released version's notes come from its CHANGELOG.md. */
async function changelogPage() {
  const dir = join(root, '.changeset')
  const entries: { packages: string[]; bump: string; text: string }[] = []
  for (const file of (await readdir(dir)).sort()) {
    if (!file.endsWith('.md') || file === 'README.md') continue
    const raw = await readFile(join(dir, file), 'utf8')
    const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw)
    if (!match) continue
    const lines = (match[1] ?? '')
      .split('\n')
      .map((l) => /^'?([^':]+)'?:\s*(major|minor|patch)/.exec(l))
    const packages = lines.flatMap((m) => (m?.[1] ? [m[1]] : []))
    const bump = lines.find((m) => m)?.[2] ?? 'patch'
    entries.push({ packages, bump, text: (match[2] ?? '').trim() })
  }
  const body = entries.map(
    (e) =>
      `- ${e.text.replace(/\n+/g, ' ')} (${e.packages.map((p) => `\`${p}\``).join(', ')}, ${e.bump})`,
  )
  await write(
    'changelog.md',
    [
      '# Changelog',
      '',
      'Temenos has not had a release yet. These are the changes ready for the first one, taken from the changesets in the repository. After release each version gets its own section, with breaking changes first.',
      '',
      '## Unreleased',
      '',
      ...body,
    ].join('\n'),
  )
}

// ------------------------------------------------------------------ defaults

function flatten(value: unknown, path: string, rows: [string, string][]) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0) rows.push([path, '`{}`'])
    for (const [k, v] of entries) flatten(v, path ? `${path}.${k}` : k, rows)
    return
  }
  rows.push([path, `\`${value === undefined ? 'undefined (off)' : JSON.stringify(value)}\``])
}

async function defaultsPage() {
  const rows: [string, string][] = []
  flatten(resolveConfig({}), '', rows)
  await write(
    'defaults.md',
    [
      '# Defaults',
      '',
      'What `createApp()` uses when you give no options, read from the code. Change them with the option of the same name (see [create an app](/guides/create-app)). Sizes are in bytes and durations in milliseconds.',
      '',
      table(['Setting', 'Default'], rows),
    ].join('\n'),
  )
}

// ------------------------------------------------------------------ error codes

async function sources(dir: string, into: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'templates')
      continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await sources(path, into)
    else if (/\.ts$/.test(entry.name) && !/\.(test|d)\.ts$/.test(entry.name)) into.push(path)
  }
  return into
}

const CODE = /(?:code: |fail\()['"]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[A-Z]{3,})['"]/g

async function errorCodesPage() {
  const standard = Object.keys(REASON_PHRASES)
    .map(Number)
    .filter((s) => s >= 400)
    .map((s) => [`\`${defaultCode(s)}\``, s, REASON_PHRASES[s]])
  const standardCodes = new Set(standard.map((r) => String(r[0]).replaceAll('`', '')))
  const found = new Map<string, Set<string>>()
  const cli = new Map<string, Set<string>>()
  for (const base of [
    'packages/temenos/src',
    ...(await readdir(join(root, 'plugins'))).map((p) => `plugins/${p}/src`),
  ]) {
    const dir = join(root, base)
    if (!existsSync(dir)) continue
    for (const file of await sources(dir)) {
      const rel = relative(root, file)
      const isCli = rel.startsWith('packages/temenos/src/cli/')
      const text = (await readFile(file, 'utf8'))
        .split('\n')
        .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
        .join('\n')
      for (const m of text.matchAll(CODE)) {
        const code = m[1] as string
        if (standardCodes.has(code) && !isCli) continue
        const map = isCli ? cli : found
        map.set(
          code,
          (map.get(code) ?? new Set()).add(
            rel.replace(/^(packages\/|plugins\/)/, '').split('/')[0] as string,
          ),
        )
      }
      for (const m of text.matchAll(/new CliError\(\s*['"]([A-Z_]+)['"]/g)) {
        cli.set(m[1] as string, (cli.get(m[1] as string) ?? new Set()).add('temenos'))
      }
    }
  }
  const named = (map: Map<string, Set<string>>) =>
    [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, where]) => [`\`${code}\``, [...where].sort().join(', ')])
  await write(
    'error-codes.md',
    [
      '# Error codes',
      '',
      'Every error response has a stable `code` next to its `message` (see [errors](/guides/errors)). Clients should branch on `code`, never on the message.',
      '',
      '## From the status',
      '',
      'Throwing an exception without a `code` uses the code of its status:',
      '',
      table(['Code', 'Status', 'Reason'], standard),
      '',
      '## Raised by the framework and plugins',
      '',
      'Found in the source of each package. Some are sent in the response body, a few only label an error that is logged.',
      '',
      table(['Code', 'Package'], named(found)),
      '',
      '## Command line',
      '',
      'Codes of `tmn --json` errors (`{ "ok": false, "error": { "code": ... } }`):',
      '',
      table(['Code', 'Package'], named(cli)),
      '',
      'Your own codes come from `errors({...})` or the `code` option of an exception.',
    ].join('\n'),
  )
}

await apiReference()
await Promise.all([
  cliPage(),
  pluginPages(),
  defaultsPage(),
  errorCodesPage(),
  changelogPage(),
  mcpPage(),
])
console.log('reference pages written to docs/reference')
