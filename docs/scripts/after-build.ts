/**
 * After `vitepress build`: puts `llms.txt` and `llms-full.txt` next to the pages, so an AI agent can
 * read the docs of this version at `<site>/llms.txt`. The same files ship in the npm package.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeLlms } from '../../packages/temenos/scripts/llms'

const docs = join(import.meta.dir, '..')
const pkg = JSON.parse(
  await readFile(join(docs, '..', 'packages', 'temenos', 'package.json'), 'utf8'),
) as { version: string }
// an include that was not resolved would show as raw text in the page
const dist = join(docs, '.vitepress', 'dist')
for (const name of await readdir(join(dist, 'guides'))) {
  if (
    name.endsWith('.html') &&
    (await readFile(join(dist, 'guides', name), 'utf8')).includes('include=snippets')
  )
    throw new Error(`guides/${name}: a snippet include was not resolved`)
}
await writeLlms(docs, join(docs, '.vitepress', 'dist'), pkg.version)
console.log('llms.txt and llms-full.txt written to docs/.vitepress/dist')
