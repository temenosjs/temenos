import { expect, test } from 'bun:test'
import { join, resolve } from 'node:path'

// `bunx <name>` takes the name of a package. Ours is `temenos`, which is also a name of its
// command, so it is `bunx temenos <command>` everywhere, and `tmn` once that is installed.
const root = resolve(import.meta.dirname, '../..')
const OTHER_NAME =
  /\b(bunx|npx|bun x)(\s+-\S+)*\s+tmn\b|"bunx",\s*"args":\s*\["tmn"|\bcreate[- ]temenos\b/

test('`bunx` is always followed by the name of the package', async () => {
  const wrong: string[] = []
  for (const pattern of [
    '*.md',
    'docs/*.md',
    'docs/guides/*.md',
    'docs/scripts/generate.ts',
    'docs/.vitepress/*.{ts,mts}',
    'docs/.vitepress/theme/*.{ts,vue}',
    'plugins/*/README.md',
    'plugins/*/{src,skills}/**/*.{ts,js,md}',
    'packages/temenos/README.md',
    'packages/temenos/{ai,src,templates,scripts}/**/*',
    'tools/*/src/**/*',
  ]) {
    for await (const file of new Bun.Glob(pattern).scan({ cwd: root, dot: true })) {
      if (file.includes('node_modules')) continue
      if (OTHER_NAME.test(await Bun.file(join(root, file)).text())) wrong.push(file)
    }
  }
  expect(wrong.sort()).toEqual([])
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

// ADR-193: names in code (`TemenosConfigError`, the `Temenos-Webhooks/1` user agent) stay as they are
test('the framework is called "Temenos JS" in prose', async () => {
  const stale: string[] = []
  for (const pattern of [
    '*.md',
    'docs/*.md',
    'docs/guides/*.md',
    'plugins/*/README.md',
    'packages/temenos/README.md',
    'packages/temenos/ai/**/*.md',
  ]) {
    for await (const file of new Bun.Glob(pattern).scan({ cwd: root, dot: true })) {
      if (/\bTemenos\b(?! JS|-\w)/.test(await Bun.file(join(root, file)).text())) stale.push(file)
    }
  }
  expect(stale.sort()).toEqual([])
})
