import { expect, test } from 'bun:test'
import { join, resolve } from 'node:path'

// `bunx` downloads the package it is given. Ours is `temenos`; `tmn` is only the name of its
// command, so `bunx tmn new` outside a project would run whatever is published as `tmn`.
const root = resolve(import.meta.dirname, '../..')

test('nothing a reader can copy creates an app with `bunx tmn`', async () => {
  const unsafe: string[] = []
  for (const pattern of ['docs/*.md', 'docs/guides/*.md', 'packages/temenos/ai/**/*.md']) {
    for await (const file of new Bun.Glob(pattern).scan({ cwd: root, dot: true })) {
      if (/bunx\s+tmn(@\S+)?\s+new\b/.test(await Bun.file(join(root, file)).text()))
        unsafe.push(file)
    }
  }
  expect(unsafe.sort()).toEqual([])
})

// the `@temenos` scope on npm is somebody else's: a reader who installs from it gets their packages
test('nothing names a package in the old `@temenos` scope', async () => {
  const stale: string[] = []
  for (const pattern of ['docs/*.md', 'docs/guides/*.md', 'packages/temenos/ai/**/*.md']) {
    for await (const file of new Bun.Glob(pattern).scan({ cwd: root, dot: true })) {
      if (/@temenos(?![a-z0-9-])/.test(await Bun.file(join(root, file)).text())) stale.push(file)
    }
  }
  expect(stale.sort()).toEqual([])
})
