import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '../../..')
const DIRS = ['packages/temenos', ...readdirSync(join(REPO, 'plugins')).map((d) => `plugins/${d}`)]
const GITHUB = 'https://github.com/temenosjs/temenos'
const SITE = 'https://temenosjs.github.io/temenos/'

describe('what npm shows and needs for every published package', () => {
  for (const directory of DIRS) {
    test(directory, () => {
      const pkg = JSON.parse(readFileSync(join(REPO, directory, 'package.json'), 'utf8'))
      // the `@temenos` scope on npm belongs to someone else (ADR-089)
      const name = directory.startsWith('plugins/') ? `@temenosjs/${directory.slice(8)}` : 'temenos'
      expect(pkg.name).toBe(name)
      // a scoped package is private on npm unless it says otherwise
      expect(pkg.publishConfig).toEqual({ access: 'public' })
      expect(pkg.repository).toEqual({ type: 'git', url: `git+${GITHUB}.git`, directory })
      // npm's Homepage link: the docs site, or the plugin's own page on it
      expect(pkg.homepage).toBe(
        directory.startsWith('plugins/') ? `${SITE}reference/plugins/${directory.slice(8)}` : SITE,
      )
      expect(pkg.bugs).toEqual({ url: `${GITHUB}/issues` })
      expect(pkg.keywords).toEqual(
        expect.arrayContaining(
          // a development tool (ADR-094) is not an Elysia plugin
          pkg.keywords?.includes('temenos-tool')
            ? ['temenos', 'temenos-tool', 'bun']
            : directory.startsWith('plugins/')
              ? ['temenos', 'temenos-plugin', 'bun', 'elysia']
              : ['temenos', 'framework', 'bun', 'elysia'],
        ),
      )
      expect(pkg.license).toBe('MIT')
      // npm does not add the changelog by itself, and upgrade notes live there
      expect(pkg.files).toContain('CHANGELOG.md')
    })
  }
})

describe('the README npm shows for every published package', () => {
  for (const directory of DIRS) {
    test(directory, () => {
      const readme = readFileSync(join(REPO, directory, 'README.md'), 'utf8')
      // npm has no repo around the file, so a relative link or image breaks there
      expect(readme.match(/\]\((?!https?:\/\/|#)[^)]*\)/g) ?? []).toEqual([])
      expect(readme.match(/(?:src|srcset|href)="(?!https?:\/\/)[^"]*"/g) ?? []).toEqual([])
      // every package points readers at the docs site
      expect(readme).toContain(SITE)
    })
  }

  test('the core README is the full one, not a stub', () => {
    const readme = readFileSync(join(REPO, 'packages/temenos/README.md'), 'utf8')
    expect(readme).toContain('## Quick start')
    expect(readme).not.toContain('Work in progress')
  })
})
