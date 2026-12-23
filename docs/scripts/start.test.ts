import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
// the real `tmn new` and `tmn add`: the paths and the setup builder must never print a command
// that these refuse
import { resolveAnswers } from '../../packages/temenos/src/cli/commands/new'
import { PLUGINS, TOOLS } from '../../packages/temenos/src/cli/plugins'
import type { CommandContext } from '../../packages/temenos/src/cli/runner'
import {
  type Answers,
  commands,
  defaultFor,
  EXTRAS,
  ONE_OF,
  PATHS,
  QUESTIONS,
  unavailable,
} from '../.vitepress/theme/start'

const root = resolve(import.meta.dirname, '..')

/** What `tmn new` makes of these flags, without a terminal: the answers, or the error it prints. */
async function tmnNew(flags: Record<string, string | boolean>): Promise<Answers | string> {
  const ctx = { flags, interactive: false } as unknown as CommandContext
  try {
    return await resolveAnswers(ctx)
  } catch (error) {
    return (error as Error).message
  }
}

describe('the setup builder', () => {
  test('offers exactly the values tmn new accepts', async () => {
    for (const q of QUESTIONS) {
      const message = String(await tmnNew({ [q.key]: 'not-a-value' }))
      const accepted = message.match(/must be one of (.*), not/)?.[1]?.split(', ') ?? []
      expect([q.key, accepted.sort()]).toEqual([q.key, q.options.map((o) => o.value).sort()])
    }
  })

  test('greys out exactly the choices tmn new refuses, and keeps its defaults', async () => {
    const databases = QUESTIONS[0]?.options.map((o) => o.value) ?? []
    for (const database of databases) {
      const answers = await tmnNew({ database })
      for (const q of QUESTIONS.slice(1)) {
        expect([database, q.key, (answers as Answers)[q.key]]).toEqual([
          database,
          q.key,
          defaultFor(q.key, database),
        ])
        for (const { value } of q.options) {
          const refused = typeof (await tmnNew({ database, [q.key]: value })) === 'string'
          expect([database, q.key, value, refused]).toEqual([
            database,
            q.key,
            value,
            unavailable(q.key, value, database) !== undefined,
          ])
        }
      }
    }
  })

  test('adds only official plugins, one provider per contract', () => {
    const names = new Map(PLUGINS.map((p) => [p.name, p]))
    const addable = new Set([...names.keys(), ...TOOLS.map((t) => t.name)])
    for (const extra of EXTRAS)
      expect([extra.plugin, addable.has(extra.plugin)]).toEqual([extra.plugin, true])
    for (const group of ONE_OF) {
      const provides = new Set(
        EXTRAS.filter((e) => e.group === group).map((e) => names.get(e.plugin)?.provides),
      )
      expect([group, provides.size]).toEqual([group, 1])
    }
  })

  test('prints a tmn new line that tmn new accepts', async () => {
    const answers = await tmnNew({ database: 'sqlite', auth: 'jwt', validation: 'zod' })
    const [install, line] = commands('library-api', answers as Answers, ['stripe'])
    expect(install).toStartWith('bun add -g temenos ')
    expect(line).toBe(
      'tmn new library-api --database sqlite --auth jwt --queue none --cache none --mail none --validation zod --yes --install',
    )
  })
})

/** Every `tmn new` and `tmn add` a reader can copy from a page. */
function copyable(text: string) {
  const news = [
    ...text.matchAll(
      /^tmn new (?!system |plugin )([a-z][a-z0-9-]*)((?: --[a-z-]+(?: [a-z0-9-]+)?)*)/gm,
    ),
  ]
  const adds = [...text.matchAll(/tmn add ([a-z0-9-]+)/g)].map((m) => m[1] as string)
  return {
    news: news.map((m) => {
      const flags: Record<string, string | boolean> = {}
      for (const f of (m[2] ?? '').matchAll(/--([a-z-]+)(?: ([a-z0-9-]+))?/g))
        flags[f[1] as string] = f[2] ?? true
      return flags
    }),
    adds,
  }
}

describe('the start paths', () => {
  test('every path has its page, and the start page links them all', async () => {
    const start = await Bun.file(join(root, 'guides/start.md')).text()
    for (const path of PATHS) {
      expect(existsSync(join(root, `guides/path-${path.id}.md`))).toBe(true)
      expect(start).toContain(`/guides/path-${path.id}`)
    }
  })

  test('every command on the pages runs as written', async () => {
    const plugins = new Set([...PLUGINS, ...TOOLS].map((p) => p.name))
    const pages = [
      ...PATHS.map((p) => `guides/path-${p.id}.md`),
      'guides/start.md',
      'guides/setup.md',
      'guides/tutorial-2.md',
    ]
    for (const page of pages) {
      const { news, adds } = copyable(await Bun.file(join(root, page)).text())
      if (page.startsWith('guides/path-') && page !== 'guides/path-services.md')
        expect([page, news.length]).toEqual([page, 1])
      for (const flags of news) {
        const result = await tmnNew(flags)
        expect([page, typeof result === 'string' ? result : 'ok']).toEqual([page, 'ok'])
      }
      for (const plugin of adds)
        expect([page, plugin, plugins.has(plugin)]).toEqual([page, plugin, true])
    }
  })
})
