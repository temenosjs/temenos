import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (name: string) =>
  readFileSync(join(import.meta.dir, '../../../.github/workflows', name), 'utf8')
const release = read('release.yml')
const ci = read('ci.yml')

describe('publishing to npm', () => {
  test('happens only when someone starts it by hand', () => {
    expect(release).toContain('\non:\n  workflow_dispatch:\n\n')
    expect(release).not.toMatch(/^ {2}(push|pull_request|schedule|release):/m)
  })

  test('goes to the next tag, with provenance', () => {
    expect(release).toContain('bunx changeset publish --tag next')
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
