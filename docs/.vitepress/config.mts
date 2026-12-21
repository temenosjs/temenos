import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { type DefaultTheme, defineConfig } from 'vitepress'
import { PLUGINS, TOOLS } from '../../packages/temenos/src/cli/plugins'
import { codeTheme } from './code-theme'
import { GROUPS, SIDEBAR_LABELS } from './guides'
import { includeSnippets } from './include'
import { literalInlineCode, placePageMeta, wrapTables } from './markdown'
import { CONTRACTS, monogram } from './theme/contracts'
import { tileHtml } from './theme/logos'

const docs = resolve(import.meta.dirname, '..')
const REPO = 'https://github.com/temenosjs/temenos'
/** Where the site is served: `/` locally, `/temenos/` on GitHub Pages (set by docs-pages.yml). */
const base = process.env.DOCS_BASE ?? '/'
const { version } = JSON.parse(
  readFileSync(join(docs, '..', 'packages', 'temenos', 'package.json'), 'utf8'),
) as { version: string }

/** `# Title` of a guide, for the sidebar. */
function titleOf(slug: string): string {
  const text = readFileSync(join(docs, 'guides', `${slug}.md`), 'utf8')
  const title = /^# (.+)$/m.exec(text)?.[1]
  if (!title) throw new Error(`guides/${slug}.md needs a title (a first line starting with '# ')`)
  return title.replace(/`/g, '')
}

function guides(): DefaultTheme.SidebarItem[] {
  const files = readdirSync(join(docs, 'guides'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => f.slice(0, -3))
  const listed = new Set(GROUPS.flatMap((g) => g.pages))
  const missing = files.filter((f) => !listed.has(f))
  const unknown = [...listed].filter((f) => !files.includes(f))
  if (missing.length || unknown.length)
    throw new Error(
      `docs/.vitepress/guides.ts is out of step with docs/guides: add ${missing.join(', ') || '(nothing)'}; remove ${unknown.join(', ') || '(nothing)'}`,
    )
  return GROUPS.map((g) => ({
    text: g.text,
    // the group of the page you are on opens by itself
    collapsed: g.text !== GROUPS[0]?.text,
    items: g.pages.map((slug) => ({
      text: SIDEBAR_LABELS[slug] ?? titleOf(slug),
      link: `/guides/${slug}`,
    })),
  }))
}

/** TypeDoc's sidebar, with its links pointed at the site. */
function apiSidebar(): DefaultTheme.SidebarItem[] {
  const file = join(docs, 'reference', 'api', 'typedoc-sidebar.json')
  if (!existsSync(file)) return []
  const fix = (item: DefaultTheme.SidebarItem): DefaultTheme.SidebarItem => ({
    ...item,
    ...(item.link && {
      link: item.link
        .replace(/^\/\.\.\/\.\.\/docs/, '')
        .replace(/\.md$/, '')
        .replace(/\/$/, '/'),
    }),
    ...(item.items && { items: item.items.map(fix), collapsed: true }),
  })
  const modules = (JSON.parse(readFileSync(file, 'utf8')) as DefaultTheme.SidebarItem[]).map(fix)

  // core: the root module's exports grouped by kind, then each subpath as its own entry
  const KINDS: [string, string][] = [
    ['functions', 'Functions'],
    ['classes', 'Classes'],
    ['interfaces', 'Interfaces'],
    ['type-aliases', 'Types'],
    ['variables', 'Values'],
  ]
  const root = modules.find((m) => m.text === 'temenos')
  const core: DefaultTheme.SidebarItem[] = []
  if (root) {
    const all = root.items ?? []
    const subpaths = all.filter((i) => i.items)
    const byKind = KINDS.map(([dir, text]) => ({
      text,
      collapsed: true,
      items: all.filter((i) => !i.items && i.link?.includes(`/temenos/${dir}/`)),
    })).filter((g) => g.items.length > 0)
    core.push({ text: 'temenos', link: root.link, collapsed: false, items: byKind })
    for (const sub of subpaths) core.push({ ...sub, text: `temenos/${sub.text}` })
  }

  // plugins: in contract order, each wearing its tile and short name
  const tile = (name: string) => {
    const pkg = name.split('/')[0] ?? name
    const hue =
      CONTRACTS.find((c) => c.id === PLUGINS.find((p) => p.name === pkg)?.provides)?.hue ?? 228
    return `${tileHtml(pkg, hue, monogram(pkg))}${name}`
  }
  const order = (name: string) => {
    const pkg = name.split('/')[0]
    const plugin = PLUGINS.find((p) => p.name === pkg)
    const contract = CONTRACTS.findIndex((c) => c.id === plugin?.provides)
    return [contract < 0 ? 99 : contract, plugin ? PLUGINS.indexOf(plugin) : 99, name] as const
  }
  const plugins = modules
    .filter((m) => m.text?.startsWith('@temenosjs/'))
    .map((m) => ({ ...m, text: (m.text ?? '').replace('@temenosjs/', '') }))
    .sort((a, b) => {
      const [x, y] = [order(a.text), order(b.text)]
      return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2])
    })
    .map((m) => ({ ...m, text: tile(m.text) }))

  return [
    { text: 'Core', items: core },
    { text: 'Plugins', items: plugins },
  ]
}

const reference: DefaultTheme.SidebarItem[] = [
  {
    text: 'Reference',
    items: [
      { text: 'Overview', link: '/reference/' },
      { text: 'CLI', link: '/reference/cli' },
      { text: 'Defaults', link: '/reference/defaults' },
      { text: 'Environment variables', link: '/reference/environment' },
      { text: 'MCP tools', link: '/reference/mcp-tools' },
      { text: 'Error codes', link: '/reference/error-codes' },
      { text: 'Official plugins', link: '/reference/plugins' },
      { text: 'API index', link: '/reference/api/' },
      { text: 'Changelog', link: '/reference/changelog' },
    ],
  },
]

/** The official plugins, grouped by the contract they provide. */
function pluginSidebar(): DefaultTheme.SidebarItem[] {
  const byContract = new Map<string, DefaultTheme.SidebarItem[]>()
  for (const { id, label, hue } of CONTRACTS) {
    // the sidebar renders text as HTML: a tinted tile, then the plugin's short name
    const items = PLUGINS.filter((p) => p.provides === id).map((p) => ({
      text: `${tileHtml(p.name, hue, monogram(p.name))}${p.name}`,
      link: `/reference/plugins/${p.name}`,
    }))
    if (items.length) byContract.set(label, items)
  }
  return [
    { text: 'Official plugins', items: [{ text: 'All plugins', link: '/reference/plugins' }] },
    ...[...byContract].map(([text, items]) => ({ text, items })),
    {
      text: 'Development tools',
      items: TOOLS.map((t) => ({
        text: `<span class="plugin-tile" style="--h:290" aria-hidden="true">${monogram(t.name)}</span>${t.name}`,
        link: `/reference/plugins/${t.name}`,
      })),
    },
  ]
}

export default defineConfig({
  title: 'Temenos',
  description:
    'An opinionated backend framework for Bun and Elysia: a fixed module structure, typed errors, validation, a database layer, background jobs and an AI kit, with less code.',
  lang: 'en',
  base,
  // dark first; the toggle still switches
  appearance: 'dark',
  cleanUrls: true,
  lastUpdated: false,
  srcExclude: [
    'README.md',
    'snippets/**',
    'scripts/**',
    'node_modules/**',
    '**/typedoc-sidebar.json',
  ],
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}favicon.svg` }],
    ['meta', { name: 'theme-color', content: '#0A0C10' }],
  ],
  vite: { plugins: [tailwindcss()], build: { chunkSizeWarningLimit: 1500 } },
  markdown: {
    theme: codeTheme,
    config: (md) => {
      includeSnippets(md, docs)
      placePageMeta(md)
      literalInlineCode(md)
      wrapTables(md)
    },
  },
  themeConfig: {
    // the header's version pill
    version: version === '0.0.0' ? 'unreleased' : `v${version}`,
    logo: { light: '/logo.svg', dark: '/logo-dark.svg', alt: 'Temenos' },
    nav: [
      { text: 'Docs', link: '/guides/installation', activeMatch: '^/guides/(?!example)' },
      { text: 'Examples', link: '/guides/examples', activeMatch: '^/guides/example' },
      { text: 'Reference', link: '/reference/', activeMatch: '^/reference/(?!plugins)' },
      { text: 'Plugins', link: '/reference/plugins' },
    ],
    sidebar: {
      '/guides/': guides(),
      '/reference/api/': [{ ...reference[0], collapsed: true }, ...apiSidebar()],
      '/reference/plugins': pluginSidebar(),
      '/reference/': reference,
    },
    search: {
      provider: 'local',
      options: {
        translations: { button: { buttonText: 'Search the docs', buttonAriaLabel: 'Search' } },
        miniSearch: {
          searchOptions: {
            fuzzy: 0.2,
            prefix: true,
            // there are far more generated API pages than guides: guides come first
            boostDocument: (id: string) => (id.startsWith('/guides/') ? 4 : 1),
            // the words people type, mapped to the words the guides use. VitePress sends this
            // function to the browser as text, so everything it needs is inside it
            processTerm: (term: string) => {
              const word = term.toLowerCase()
              const more: Record<string, string[]> = {
                login: ['auth', 'authentication'],
                signin: ['auth', 'login'],
                signup: ['auth', 'register'],
                password: ['auth', 'hash', 'crypto'],
                session: ['auth'],
                token: ['jwt', 'auth'],
                permission: ['authorization', 'role'],
                permissions: ['authorization', 'role'],
                roles: ['role', 'authorization'],
                cron: ['jobs', 'schedule'],
                schedule: ['cron', 'jobs'],
                scheduled: ['cron', 'jobs'],
                background: ['jobs', 'queue'],
                queue: ['jobs'],
                worker: ['jobs', 'queue'],
                email: ['mail'],
                emails: ['mail'],
                upload: ['storage', 'file'],
                uploads: ['storage', 'file'],
                file: ['storage'],
                files: ['storage'],
                s3: ['storage'],
                websocket: ['realtime', 'ws', 'rooms'],
                websockets: ['realtime', 'ws', 'rooms'],
                socket: ['realtime', 'websocket', 'rooms'],
                chat: ['websocket', 'rooms', 'presence'],
                multiplayer: ['websocket', 'rooms'],
                online: ['presence'],
                sse: ['realtime'],
                push: ['realtime'],
                tenant: ['multi-tenancy'],
                tenants: ['multi-tenancy', 'tenant'],
                saas: ['multi-tenancy', 'payments'],
                pagination: ['lists', 'paginate'],
                paging: ['lists', 'paginate'],
                filter: ['lists'],
                env: ['environment'],
                config: ['environment', 'createapp'],
                deploy: ['deployment'],
                docker: ['deployment'],
                kubernetes: ['kubernetes', 'deployment'],
                k8s: ['kubernetes'],
                helm: ['kubernetes'],
                llm: ['ai'],
                claude: ['ai', 'anthropic'],
                gpt: ['ai', 'openai'],
                payment: ['payments'],
                stripe: ['payments', 'webhooks'],
                idempotent: ['idempotency'],
                throttle: ['rate'],
                translate: ['i18n'],
                language: ['i18n'],
                test: ['testing'],
                tests: ['testing'],
                mock: ['testing', 'fake'],
                orm: ['database', 'drizzle'],
                sql: ['database'],
                postgres: ['database'],
                migration: ['database', 'migrate'],
                migrations: ['database', 'migrate'],
                cors: ['security'],
                csrf: ['security'],
                metrics: ['operations'],
                prometheus: ['operations', 'metrics'],
                health: ['operations'],
                logs: ['logging'],
                trace: ['tracing'],
                otel: ['tracing', 'opentelemetry'],
                timing: ['tracing', 'server-timing'],
                csv: ['recipes', 'responses'],
              }
              return more[word] ? [word, ...(more[word] as string[])] : word
            },
          },
        },
      },
    },
    socialLinks: [{ icon: 'github', link: REPO }],
    editLink: { pattern: `${REPO}/edit/main/docs/:path`, text: 'Edit this page on GitHub' },
    outline: { level: [2, 3], label: 'On this page' },
    footer: { message: 'Released under the MIT license.' },
  },
})
