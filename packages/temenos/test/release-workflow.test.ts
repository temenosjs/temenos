import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (name: string) =>
  readFileSync(join(import.meta.dir, '../../../.github/workflows', name), 'utf8')
const release = read('release.yml')
const ci = read('ci.yml')

describe('publishing to npm', () => {
  test('happens only when someone starts it by hand', () => {
    expect(release).toContain('\non:\n  workflow_dispatch:\n')
    expect(release).not.toMatch(/^ {2}(push|pull_request|schedule|release):/m)
  })

  test('goes to the dist-tag chosen when started (next by default), with provenance', () => {
    expect(release).toContain('bunx changeset publish --tag "$TAG"')
    expect(release).toContain('TAG: ${{ inputs.tag }}')
    expect(release).toMatch(/tag:\n(?: {8}.+\n)*? {8}default: next\n/)
    expect(release).toContain('options: [next, latest]')
    expect(release).toContain('id-token: write')
    expect(release).toContain('NPM_CONFIG_PROVENANCE: "true"')
  })

  test('runs every gate of CI first', () => {
    const gates = [...ci.split('\n  docs:')[0]!.matchAll(/- run: (.+)/g)].map((m) => m[1]!)
    expect(gates.length).toBeGreaterThan(5)
    const publish = release.indexOf('bunx changeset publish')
    for (const gate of gates) {
      const at = release.indexOf(`- run: ${gate}\n`)
      expect(at, gate).toBeGreaterThan(-1)
      expect(at, gate).toBeLessThan(publish)
    }
  })
})

describe('moving a dist-tag', () => {
  const distTag = read('dist-tag.yml')
  test('happens only by hand, on main, and publishes nothing', () => {
    expect(distTag).toContain('\non:\n  workflow_dispatch:\n')
    expect(distTag).not.toMatch(/^ {2}(push|pull_request|schedule|release):/m)
    expect(distTag).toContain("if: github.ref == 'refs/heads/main'")
    expect(distTag).toContain('npm dist-tag add "$name@$version" "$TAG"')
    expect(distTag).not.toMatch(/npm publish|changeset publish/)
  })
})
