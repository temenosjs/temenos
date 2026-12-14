import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '../../..')
const DIRS = ['packages/temenos', ...readdirSync(join(REPO, 'plugins')).map((d) => `plugins/${d}`)]
const GITHUB = 'https://github.com/temenosjs/temenos'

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
