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
import { EXAMPLES } from '../../packages/temenos/src/cli/examples'
import { TOOLS } from '../../packages/temenos/src/cli/mcp/tools'
import { TOOLS as DEV_TOOLS, PLUGINS } from '../../packages/temenos/src/cli/plugins'
import { defaultCode } from '../../packages/temenos/src/errors/http-exception'
import { REASON_PHRASES } from '../../packages/temenos/src/errors/http-status'
import { CONTRACTS, monogram } from '../.vitepress/theme/contracts'
import { tileHtml } from '../.vitepress/theme/logos'
import { layoutApiPage } from './api-layout'
import { changelogMarkdown, type Pending } from './changelog'
import { writeSearchIndex } from './search-index'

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
  const page = text.startsWith('---')
    ? text
    : `---\npageClass: reference-page\neditLink: false\n---\n\n${text}`
  await writeFile(join(out, name), `${page.trim()}\n`)
}

// ------------------------------------------------------------------ API reference (TypeDoc)

/** One re-export file per documented entry point, so modules are named `temenos/schemas`, `@temenosjs/stripe`. */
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
      await add(sub === '' ? `@temenosjs/${name}/index` : `@temenosjs/${name}/${sub}`, target)
    }
  }
  await rm(join(out, 'api'), { recursive: true, force: true })
  const child = Bun.spawn(['bunx', 'typedoc', '--basePath', entries, '--entryPoints', ...files], {
    cwd: tool,
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if ((await child.exited) !== 0) throw new Error('typedoc failed')
  await finishApiPages(join(out, 'api'))
  await apiIndex(
    files.map((f) =>
      relative(entries, f)
        .replace(/\.ts$/, '')
        .replace(/\/index$/, ''),
    ),
  )
}

/** What each entry point of `temenos` is for, on the API index. */
const CORE_MODULES: Record<string, string> = {
  temenos: '`createApp()`, `routes()`, errors, auth, transactions, events and jobs',
  'temenos/schemas':
    '`Email`, `Phone`, `Money`, `Pagination`, `listQuery()` and other ready schemas',
  'temenos/crypto':
    '`encrypt()` and `decrypt()` with rotating keys, `hash()` and `verify()` for passwords',
  'temenos/time': "Dates and times in the app's timezone",
  'temenos/frontend':
    '`apiClient()`, `apiProxy()` and `unwrap()`: a site in Next.js, Astro and others on your API',
  'temenos/services': '`service()`: typed calls to the other services of a system',
  'temenos/workspace': '`defineWorkspace()`: the services of a system and their ports',
  'temenos/testing':
    '`testApp()`, `testModule()` and fakes for mail, SMS, storage, cache and queues',
  'temenos/testing/contracts': 'Shared test suites a provider runs for each contract it implements',
  'temenos/cli': '`defineCommand()` and `defineProjectConfig()` for your own `tmn` commands',
}

/** The API index: the core entry points, then each plugin's, grouped by the contract it provides. */
async function apiIndex(modules: string[]) {
  const link = (m: string) => `./${m}/`
  const inline = (text: string) =>
    text.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/'/g, '&#39;')
  const core = modules
    .filter((m) => m.startsWith('temenos'))
    .sort((a, b) => Object.keys(CORE_MODULES).indexOf(a) - Object.keys(CORE_MODULES).indexOf(b))
    .map(
      (m) =>
        `<a class="api-module core" href="${link(m)}"><span class="api-module-name">${m}</span><span class="api-module-note">${inline(CORE_MODULES[m] ?? '')}</span></a>`,
    )
  const groups = CONTRACTS.map((c) => {
    const cards = PLUGINS.filter((p) => p.provides === c.id).flatMap((p) =>
      modules
        .filter((m) => m === p.package || m.startsWith(`${p.package}/`))
        .map((m) => {
          const short = m.replace('@temenosjs/', '')
          const note = m === p.package ? p.summary : `Subpath export of ${p.package}`
          return `<a class="api-module" href="${link(m)}" style="--h:${c.hue}">${tileHtml(p.name, c.hue, monogram(p.name))}<span><span class="api-module-name">${short}</span><span class="api-module-note">${inline(note)}</span></span></a>`
        }),
    )
    return cards.length
      ? `<h3 class="api-group" style="--h:${c.hue}">${c.label}</h3>\n<div class="api-modules">\n${cards.join('\n')}\n</div>`
      : ''
  }).filter(Boolean)
  await writeFile(
    join(out, 'api', 'index.md'),
    [
      '---',
      'pageClass: api-page api-index-page',
      'editLink: false',
      'outline: [2, 3]',
      '---',
      '',
      '# API reference',
      '',
      'Every export of `temenos` and the official plugins, generated from the code and its TSDoc comments. Each page shows the signature, the parameters and an example where there is one.',
      '',
      '## Core',
      '',
      `<div class="api-modules core">\n${core.join('\n')}\n</div>`,
      '',
      '## Plugins',
      '',
      ...groups,
      '',
    ].join('\n'),
  )
}

/** "# Function: createApp()" reads better as a small "Function" over the name. */
const KIND = /^# (Function|Interface|Class|Type Alias|Variable): (.+)$/m

/**
 * "Defined in" links go to the repository, but TypeDoc shows their text relative to the folder of
 * entry files (`../../../packages/...`). Show the path in the repository.
 */
async function finishApiPages(api: string) {
  for await (const file of new Bun.Glob('**/*.md').scan(api)) {
    const path = join(api, file)
    const text = (await readFile(path, 'utf8'))
      .replaceAll('[../../../', '[')
      .replace(KIND, '<p class="api-kind">$1</p>\n\n# $2')
      // TypeDoc prints an empty object type over two lines: `{` then `}`
      .replace(/\{\n\s*\}/g, '{}')
      .replace(/\\\{\n\\\}/g, '\\{\\}')
      // the source line: a quiet link with the file and line, not a sentence
      .replace(
        /^Defined in: \[(?:packages\/|plugins\/)?([^\]]+)\]\(([^)]+)\)$/gm,
        '<p class="api-source"><a href="$2" target="_blank" rel="noreferrer">$1</a></p>',
      )
      // members are separated by their headings; drop TypeDoc's rules between them
      .replace(/^\*\*\*\n\n/gm, '')
    // field rows, and the signature and examples in a code column beside the text
    const { body, split } = layoutApiPage(text)
    const front = split ? 'pageClass: api-page api-split-page\naside: false' : 'pageClass: api-page'
    await writeFile(path, `---\n${front}\neditLink: false\n---\n\n${body}`)
  }
}

// ------------------------------------------------------------------ CLI

/** The jobs people come to the CLI for, in the order they meet them. Each names an example below. */
const CLI_TASKS: [task: string, line: string][] = [
  ['Create an app', 'new library-api'],
  ['Add a feature with a table and CRUD routes', 'gen resource books'],
  ['Add an empty module', 'gen module loans'],
  ['Add a background job, an event, an error or a guard', 'gen job send-reminder --module loans'],
  ['Add a provider (mail, cache, payments, storage...)', 'add resend'],
  ['Run the app while you work', 'dev'],
  ['Run the tests', 'test'],
  ['Write and apply a migration', 'db generate'],
  ['See every route and who may call it', 'routes'],
  ['Find setup and structure problems', 'doctor'],
  ['Build for production', 'build'],
  ['Upgrade Temenos JS', 'upgrade'],
  ['Connect an AI agent', 'mcp'],
]

/** How a reader types a command line, with the CLI installed (`bun add -g temenos`). */
const typed = (line: string) => `tmn ${line}`

/** The heading id VitePress gives a heading (its default slugify). */
const slug = (heading: string) =>
  heading
    .normalize('NFKD')
    .replace(/[\s~`!@#$%^&*()\-_+=[\]{}|;:"'“”‘’<>,.?/]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^(\d)/, '_$1')
    .toLowerCase()

async function cliPage() {
  // each command links to the section of the CLI guide that explains it
  const guide = await readFile(join(docs, 'guides', 'cli.md'), 'utf8')
  const headings = [...guide.matchAll(/^##+ (.+)$/gm)].map((m) => m[1] as string)
  const guideLink = (name: string) => {
    const heading = headings.find((h) => new RegExp(`\`tmn ${name}\\b`).test(h))
    if (!heading) throw new Error(`docs/guides/cli.md: no heading names \`tmn ${name}\``)
    return `/guides/cli#${slug(heading)}`
  }
  const sections = commands.map((c) => {
    const flags = Object.entries(c.flags ?? {})
    const examples = EXAMPLES[c.name] ?? []
    return [
      `## tmn ${c.name}`,
      '',
      `${c.summary}. [How it works](${guideLink(c.name)})`,
      '',
      '```bash',
      examples.map(([line, does]) => `# ${does}\n${typed(line)}`).join('\n\n'),
      '```',
      '',
      '<p class="cli-label">Usage</p>',
      '',
      '```',
      // a second form of the command is indented: start it with `tmn` too, flush left
      `tmn ${c.usage ?? c.name}`.replace(new RegExp(`\\n\\s+(?=${c.name}\\b)`, 'g'), '\ntmn '),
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
  const tasks = CLI_TASKS.map(([task, line]) => {
    const name = line.split(' ')[0] as string
    if (!EXAMPLES[name]?.some(([l]) => l === line))
      throw new Error(`CLI_TASKS: '${line}' is not an example of tmn ${name}`)
    return [`[${task}](#tmn-${name})`, `\`${typed(line)}\``]
  })
  await write(
    'cli.md',
    [
      '# CLI reference',
      '',
      '`tmn` writes the code that is the same in every app, so you write only your rules: it creates the app, generates modules in the right places, wires plugins in, runs migrations and checks the project. Every example below is also printed by `tmn <command> --help`.',
      'Install it once with `bun add -g temenos` ([other ways to run it](/guides/installation#without-installing)). Every command also takes `--json` (one JSON answer, no questions), `--yes` (no questions) and `--cwd <dir>`: see [the CLI guide](/guides/cli) for how commands behave.',
      '## Common tasks',
      table(['I want to', 'Run'], tasks),
      '## Commands',
      `<nav class="command-index" aria-label="Commands">\n${commands.map((c) => `<a href="#tmn-${c.name}"><code>${c.name}</code><span>${c.summary.replace(/</g, '&lt;')}</span></a>`).join('\n')}\n</nav>`,
      '',
      ...sections,
    ].join('\n\n'),
  )
}

// ------------------------------------------------------------------ plugins and environment

/** TypeBox schema → the type a reader writes: `string`, `number`, `'a' \| 'b'`, `Record<string, string>`. */
function typeOf(schema: Record<string, unknown>): string {
  if ('const' in schema) return JSON.stringify(schema.const).replace(/"/g, "'")
  const union = (schema.anyOf ?? schema.oneOf) as Record<string, unknown>[] | undefined
  if (union) return union.map(typeOf).join(' | ')
  if (schema.type === 'array') return `${typeOf((schema.items ?? {}) as Record<string, unknown>)}[]`
  if (schema.type === 'object')
    return schema.patternProperties || schema.additionalProperties ? 'Record<string, …>' : 'object'
  if (typeof schema.type === 'string') return schema.type === 'integer' ? 'number' : schema.type
  return 'unknown'
}

type OptionsSchema = { properties?: Record<string, Record<string, unknown>>; required?: string[] }

/**
 * The options table of a plugin, read from the schema its `definePlugin` declares, for the plugins whose
 * README has no "## Options" section of its own. A plugin built some other way (a factory that takes a
 * client) has no schema here and gets no table: its README describes its arguments.
 */
async function optionsSection(dir: string): Promise<string | undefined> {
  const SYMBOL = Symbol.for('temenos.plugin')
  let module: Record<string, unknown>
  try {
    module = await import(join(root, 'plugins', dir, 'src', 'index.ts'))
  } catch {
    return undefined
  }
  const factory = Object.values(module).find(
    (v) => typeof v === 'function' && SYMBOL in (v as object),
  ) as Record<symbol, { options?: OptionsSchema }> | undefined
  const schema = factory?.[SYMBOL]?.options
  const props = Object.entries(schema?.properties ?? {})
  if (!props.length) return undefined
  const required = new Set(schema?.required ?? [])
  const rows = props.map(([name, s]) => [
    `\`${name}\``,
    `\`${typeOf(s)}\``,
    'default' in s
      ? `\`${JSON.stringify(s.default)}\``
      : required.has(name)
        ? 'required'
        : 'optional',
    String(s.description ?? ''),
  ])
  const anyNotes = rows.some((r) => r[3])
  return [
    '## Options',
    "Passed to the plugin function. A missing required option, a wrong type or a misspelled name stops startup with the option's name.",
    table(
      anyNotes ? ['Option', 'Type', 'Default', ''] : ['Option', 'Type', 'Default'],
      rows.map((r) => (anyNotes ? r : r.slice(0, 3))),
    ),
  ].join('\n\n')
}

/** One page per official plugin: its README, with links made site-relative, and what `tmn add` writes. */
async function pluginDetailPages() {
  // development tools (devDependencies, ADR-094) get the same kind of page, with their own header
  const pages = [
    ...PLUGINS.map((p) => ({ ...p, header: 'PluginHeader' })),
    ...DEV_TOOLS.map((t) => ({ ...t, header: 'ToolHeader' })),
  ]
  // a package under plugins/ that is in neither list would get no page, no catalog card and no
  // sidebar entry, and nothing would say so: stop the build instead
  const listed = new Set(pages.map((p) => p.package.replace('@temenosjs/', '')))
  const unlisted = (await readdir(join(root, 'plugins'))).filter((d) => !listed.has(d))
  if (unlisted.length)
    throw new Error(
      `plugins/${unlisted.join(', plugins/')} is not in PLUGINS or TOOLS (packages/temenos/src/cli/plugins.ts), so the docs would leave it out`,
    )
  for (const p of pages) {
    const dir = p.package.replace('@temenosjs/', '')
    const readme = await readFile(join(root, 'plugins', dir, 'README.md'), 'utf8')
    if (!readme.startsWith(`# ${p.package}`))
      throw new Error(`plugins/${dir}/README.md must start with '# ${p.package}'`)
    const body = readme
      .replace(/\]\((?:\.\.\/)+docs\/guides\/([a-z-]+)\.md(#[^)]*)?\)/g, '](/guides/$1$2)')
      // the README links to the live site for npm; on the site itself those are internal links
      .replace(/\]\(https:\/\/temenosjs\.github\.io\/temenos\//g, '](/')
      // npm readers may not have the CLI, so the README says `bunx`; the site installs it on page one
      .replace(/\bbunx (?:temenos|tmn) /g, 'tmn ')
      .replace(/<(?![/a-zA-Z!])/g, '&lt;')
    // the facts `tmn add` knows sit under the lead, drawn by a component
    const [title, lead, ...rest] = body.trim().split('\n\n')
    // a short README opens straight with its code: give it the headings the longer ones have, so
    // every plugin page reads Install, Usage, Options in the same order
    let install = rest.findIndex((part) => part.startsWith('```bash'))
    if (install >= 0 && !rest.slice(0, install).some((part) => part.startsWith('## '))) {
      rest.splice(install, 0, '## Install')
      install++
    }
    // the first code after the install command is the usage, unless a heading already comes between
    const usage = rest.findIndex((part, i) => i > install && part.startsWith('```ts'))
    if (
      install >= 0 &&
      usage >= 0 &&
      rest.slice(install + 1, usage).every((p) => !p.startsWith('#'))
    )
      rest.splice(usage, 0, '## Usage')
    // every plugin page lists its options; most READMEs only name them in a sentence
    const options = /^## Options\b/m.test(readme) ? undefined : await optionsSection(dir)
    if (options) {
      // before a closing "See the … guide" line, if the README ends with one
      const at = /^See /.test(rest.at(-1) ?? '') ? rest.length - 1 : rest.length
      rest.splice(at, 0, options)
    }
    await mkdir(join(out, 'plugins'), { recursive: true })
    await writeFile(
      join(out, 'plugins', `${p.name}.md`),
      `${['---\npageClass: plugin-page\neditLink: false\n---', title, lead, `<${p.header} name="${p.name}" />`, ...rest].join('\n\n')}\n`,
    )
  }
}

async function pluginPages() {
  // the catalog itself is a component that reads the same list `tmn add` does
  await write(
    'plugins.md',
    [
      '---',
      'title: Official plugins',
      'pageClass: plugin-catalog-page',
      'eyebrow: false',
      'aside: false',
      'outline: false',
      'editLink: false',
      'prev: false',
      'next: false',
      '---',
      '',
      '<PluginCatalog />',
      '',
      '<ToolCatalog />',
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
      '<TableFilter label="Filter variables: redis, stripe, S3…" />',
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

async function changelogPage() {
  const dir = join(root, '.changeset')
  const entries: Pending[] = []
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
  const released = await readFile(join(root, 'packages/temenos/CHANGELOG.md'), 'utf8').catch(
    () => '',
  )
  await write('changelog.md', changelogMarkdown(entries, released))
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
      '<TableFilter label="Filter settings: rate, cors, timeout…" />',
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
      '<TableFilter label="Filter codes: 409, webhook, tenant…" />',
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

// ------------------------------------------------------------------ the reference hub

async function hubPage() {
  const cards: [string, string, string, string][] = [
    [
      './cli',
      'CLI',
      `${commands.length} commands`,
      'Every `tmn` command with its flags and usage.',
    ],
    [
      './api/',
      'API',
      'core + plugins',
      'Every export, with its signature, parameters and examples.',
    ],
    [
      './plugins',
      'Plugins',
      `${PLUGINS.length} packages`,
      'The official plugins, grouped by the contract they provide.',
    ],
    ['./defaults', 'Defaults', 'createApp()', 'What an app does before you configure anything.'],
    ['./environment', 'Environment', 'variables', 'Every variable the app and the plugins read.'],
    ['./error-codes', 'Error codes', 'HTTP + app', 'The `code` of every error answer, by status.'],
    [
      './mcp-tools',
      'MCP tools',
      `${TOOLS.length} tools`,
      'What `tmn mcp` lets an AI agent do in your project.',
    ],
    [
      './changelog',
      'Changelog',
      'releases',
      'What changed in each version, and what is coming next.',
    ],
  ]
  const code = (t: string) => t.replace(/`([^`]+)`/g, '<code>$1</code>')
  await write(
    'index.md',
    [
      '---',
      'pageClass: reference-page reference-hub',
      'aside: false',
      'outline: false',
      'prev: false',
      'next: false',
      'editLink: false',
      '---',
      '',
      '# Reference',
      '',
      '<p class="hub-lead">Generated from the code on every build, so it always matches the version you install.</p>',
      '',
      `<nav class="hub-cards" aria-label="Reference">\n${cards
        .map(
          ([link, title, meta, text]) =>
            `<a class="hub-card" href="${link}"><span class="hub-card-meta">${code(meta)}</span><span class="hub-card-title">${title}</span><span class="hub-card-text">${code(text)}</span></a>`,
        )
        .join('\n')}\n</nav>`,
    ].join('\n'),
  )
}

await apiReference()
await Promise.all([
  hubPage(),
  cliPage(),
  pluginPages(),
  defaultsPage(),
  errorCodesPage(),
  changelogPage(),
  mcpPage(),
])
// the ⌘K search reads every page above, so it is written last
const searchEntries = await writeSearchIndex(docs)
console.log(`reference pages written to docs/reference, ${searchEntries} search entries`)
