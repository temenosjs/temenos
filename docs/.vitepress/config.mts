import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { type DefaultTheme, defineConfig } from 'vitepress'
import { codeTheme } from './code-theme'
import { GROUPS } from './guides'
import { includeSnippets } from './include'
import { literalInlineCode, placePageMeta, wrapTables } from './markdown'

const docs = resolve(import.meta.dirname, '..')
const REPO = 'https://github.com/temenosjs/temenos'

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
    items: g.pages.map((slug) => ({ text: titleOf(slug), link: `/guides/${slug}` })),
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
  return (JSON.parse(readFileSync(file, 'utf8')) as DefaultTheme.SidebarItem[]).map(fix)
}

const reference: DefaultTheme.SidebarItem[] = [
  {
    text: 'Reference',
    items: [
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
  const dir = join(docs, 'reference', 'plugins')
  if (!existsSync(dir)) return []
  const byContract = new Map<string, DefaultTheme.SidebarItem[]>()
  for (const file of readdirSync(dir).sort()) {
    const text = readFileSync(join(dir, file), 'utf8')
    const title = /^# (.+)$/m.exec(text)?.[1] ?? file
    const contract = /It provides the \*\*(\w+)\*\* contract/.exec(text)?.[1] ?? 'Other'
    const list = byContract.get(contract) ?? []
    list.push({ text: title, link: `/reference/plugins/${file.slice(0, -3)}` })
    byContract.set(contract, list)
  }
  return [
    { text: 'Official plugins', items: [{ text: 'All plugins', link: '/reference/plugins' }] },
    ...[...byContract].map(([text, items]) => ({ text, items })),
  ]
}

export default defineConfig({
  title: 'Temenos',
  description:
    'An opinionated backend framework for Bun and Elysia: a fixed module structure, typed errors, validation, a database layer, background jobs and an AI kit, with less code.',
  lang: 'en',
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
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }],
    ['meta', { name: 'theme-color', content: '#1B4DDB' }],
  ],
  vite: { build: { chunkSizeWarningLimit: 1500 } },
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
    logo: { light: '/logo.svg', dark: '/logo-dark.svg', alt: 'Temenos' },
    nav: [
      { text: 'Docs', link: '/guides/installation', activeMatch: '^/guides/' },
      { text: 'Reference', link: '/reference/cli', activeMatch: '^/reference/(?!plugins)' },
      { text: 'Plugins', link: '/reference/plugins' },
    ],
    sidebar: {
      '/guides/': guides(),
      '/reference/api/': [...reference, ...apiSidebar()],
      '/reference/plugins': pluginSidebar(),
      '/reference/': reference,
    },
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: REPO }],
    editLink: { pattern: `${REPO}/edit/main/docs/:path`, text: 'Edit this page on GitHub' },
    outline: { level: [2, 3], label: 'On this page' },
    footer: { message: 'Released under the MIT license.' },
  },
})
