/**
 * The index behind the ⌘K search: one entry per page and per section of every guide, plugin, API
 * symbol (and its parameters and properties), CLI command, error code and environment variable.
 * Read from the markdown the site is built from, so it holds exactly what the pages say.
 * Written to docs/public/search-index.json (git-ignored); SearchBox.vue loads it on first open.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

export type Kind = 'Guide' | 'Example' | 'Plugin' | 'API' | 'CLI' | 'Error' | 'Env' | 'Reference'

export interface Entry {
  /** unique: the url */
  id: string
  kind: Kind
  title: string
  /** where it sits: the page for a section, the module for an API symbol */
  parent?: string
  /** the first words of its text */
  text: string
  url: string
}

/** VitePress's heading slugs (vitepress/dist/node, `slugify`), so a result opens at its heading. */
export function slugify(text: string): string {
  return (
    text
      .normalize('NFKD')
      .replace(/[\u0300-\u036F]/g, '')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: VitePress drops control characters too
      .replace(/[\u0000-\u001f]/g, '')
      .replace(/[\s~`!@#$%^&*()\-_+=[\]{}|\\;:"'“”‘’<>,.?/]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/^(\d)/, '_$1')
      .toLowerCase()
  )
}

/** Markdown and HTML → the words a reader sees. */
export function plain(markdown: string): string {
  return (
    markdown
      .replace(/^---\n[\s\S]*?\n---\n/, '')
      // TypeDoc escapes generics and underscores (`Env\<T\>`, `NOT\_FOUND`): keep them as text
      .replace(/\\</g, '&lt;')
      .replace(/\\>/g, '&gt;')
      .replace(/\\([^a-zA-Z0-9\s])/g, '$1')
      .replace(/```[\s\S]*?```/g, ' ')
      // the source line of an API page is a file path, not words
      .replace(/<p class="api-source">[\s\S]*?<\/p>/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[`*>#|]/g, ' ')
      .replace(/(?:^|\s)-{3,}(?=\s|$)/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

const clip = (text: string, n = 220) =>
  text.length > n ? `${text.slice(0, n).replace(/\s\S*$/, '')}…` : text

interface Section {
  level: number
  title: string
  slug: string
  body: string
}

/** A page's title, its lead and its sections (h2 and deeper), with the slugs VitePress gives them. */
export function sections(markdown: string): { title: string; lead: string; sections: Section[] } {
  const text = markdown.replace(/^---\n[\s\S]*?\n---\n/, '')
  // headings inside code are not headings
  const lines = text.split('\n')
  const found: { level: number; title: string; line: number }[] = []
  let fence = false
  lines.forEach((line, i) => {
    if (line.startsWith('```')) fence = !fence
    const m = !fence && /^(#{1,4}) (.+?)\s*$/.exec(line)
    if (m) found.push({ level: (m[1] as string).length, title: plain(m[2] as string), line: i })
  })
  const h1 = found.find((h) => h.level === 1)
  const seen = new Map<string, number>()
  const out: Section[] = []
  const rest = found.filter((h) => h.level > 1)
  rest.forEach((h, i) => {
    const end = rest[i + 1]?.line ?? lines.length
    let slug = slugify(h.title)
    const n = seen.get(slug) ?? 0
    seen.set(slug, n + 1)
    if (n) slug = `${slug}-${n}`
    out.push({
      level: h.level,
      title: h.title,
      slug,
      body: plain(lines.slice(h.line + 1, end).join('\n')),
    })
  })
  const leadEnd = rest[0]?.line ?? lines.length
  return {
    title: h1?.title ?? '',
    lead: plain(lines.slice((h1?.line ?? -1) + 1, leadEnd).join('\n')),
    sections: out,
  }
}

async function files(dir: string, into: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await files(path, into)
    else if (entry.name.endsWith('.md')) into.push(path)
  }
  return into
}

const urlOf = (docs: string, file: string) =>
  `/${relative(docs, file)
    .replace(/\.md$/, '')
    .replace(/(^|\/)index$/, '$1')}`

/** Rows of a markdown table whose first cell is `CODE`: the code and the rest of the row. */
function tableRows(markdown: string): [string, string][] {
  return [...markdown.matchAll(/^\| `([^`]+)` \|(.+)\|$/gm)].map((m) => [
    m[1] as string,
    plain(m[2] as string),
  ])
}

export async function buildSearchIndex(docs: string): Promise<Entry[]> {
  const entries = new Map<string, Entry>()
  const add = (e: Omit<Entry, 'id'>) => {
    if (!entries.has(e.url)) entries.set(e.url, { id: e.url, ...e })
  }

  // guides and examples: the page, then each section
  for (const file of await files(join(docs, 'guides'))) {
    const page = sections(await readFile(file, 'utf8'))
    const url = urlOf(docs, file)
    const kind: Kind = /\/example/.test(url) ? 'Example' : 'Guide'
    add({ kind, title: page.title, text: clip(page.lead), url })
    for (const s of page.sections.filter((s) => s.level <= 3))
      add({ kind, title: s.title, parent: page.title, text: clip(s.body), url: `${url}#${s.slug}` })
  }

  const reference = join(docs, 'reference')

  // plugins: the page and its sections
  for (const file of await files(join(reference, 'plugins'))) {
    const page = sections(await readFile(file, 'utf8'))
    const url = urlOf(docs, file)
    add({ kind: 'Plugin', title: page.title, text: clip(page.lead), url })
    for (const s of page.sections.filter((s) => s.level === 2))
      add({
        kind: 'Plugin',
        title: s.title,
        parent: page.title,
        text: clip(s.body),
        url: `${url}#${s.slug}`,
      })
  }

  // API: each symbol, and its members (parameters, properties, methods)
  for (const file of await files(join(reference, 'api'))) {
    const markdown = await readFile(file, 'utf8')
    const page = sections(markdown)
    const url = urlOf(docs, file)
    if (url.endsWith('/api/')) continue
    const parts = url.replace(/^\/reference\/api\//, '').split('/')
    const KINDS = [
      'functions',
      'classes',
      'interfaces',
      'type-aliases',
      'variables',
      'enumerations',
    ]
    // …/temenos/functions/cron → temenos; …/@temenosjs/redis/ (a module's own page) → @temenosjs/redis
    const at = parts.findIndex((p) => KINDS.includes(p))
    const module =
      at > 0
        ? parts.slice(0, at).join('/')
        : parts.filter(Boolean).slice(0, -1).join('/') || 'temenos'
    const kindLabel = /<p class="api-kind">([^<]+)<\/p>/.exec(markdown)?.[1]
    add({
      kind: 'API',
      title: page.title,
      parent: url.endsWith('/') ? 'Module' : [kindLabel, module].filter(Boolean).join(' · '),
      text: clip(page.lead),
      url,
    })
    for (const s of page.sections.filter((s) => s.level === 3))
      add({
        kind: 'API',
        title: `${page.title.replace(/\(\)$/, '')}.${s.title}`,
        parent: module,
        text: clip(s.body, 120),
        url: `${url}#${s.slug}`,
      })
  }

  // the CLI: one entry per command section
  const cli = sections(await readFile(join(reference, 'cli.md'), 'utf8'))
  for (const s of cli.sections.filter((s) => /^tmn /.test(s.title)))
    add({ kind: 'CLI', title: s.title, text: clip(s.body), url: `/reference/cli#${s.slug}` })

  // error codes and environment variables: one entry per row, opening the page
  for (const [code, rest] of tableRows(await readFile(join(reference, 'error-codes.md'), 'utf8')))
    add({ kind: 'Error', title: code, text: rest, url: `/reference/error-codes?q=${code}` })
  const envUrls = new Set<string>()
  for (const [name, rest] of tableRows(await readFile(join(reference, 'environment.md'), 'utf8'))) {
    // one variable read by several plugins is one entry
    const url = `/reference/environment?q=${name}`
    if (envUrls.has(url)) {
      const e = entries.get(url) as Entry
      e.text = clip(`${e.text} · ${rest}`)
      continue
    }
    envUrls.add(url)
    add({ kind: 'Env', title: name, text: clip(rest), url })
  }

  // the other reference pages, as pages
  for (const name of ['defaults', 'mcp-tools', 'changelog', 'environment', 'error-codes']) {
    const page = sections(await readFile(join(reference, `${name}.md`), 'utf8'))
    add({ kind: 'Reference', title: page.title, text: clip(page.lead), url: `/reference/${name}` })
  }
  add({ kind: 'CLI', title: cli.title, text: clip(cli.lead), url: '/reference/cli' })

  return [...entries.values()]
}

export async function writeSearchIndex(docs: string) {
  const entries = await buildSearchIndex(docs)
  await writeFile(join(docs, 'public', 'search-index.json'), JSON.stringify(entries))
  return entries.length
}
