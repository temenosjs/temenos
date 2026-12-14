/**
 * After `vitepress build`: puts `llms.txt` and `llms-full.txt` next to the pages, so an AI agent can
 * read the docs of this version at `<site>/llms.txt`. The same files ship in the npm package.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inlineIncludes, writeLlms } from '../../packages/temenos/scripts/llms'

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
// the markdown of every guide, snippets filled in, for the "Copy page for AI" button
for (const name of await readdir(join(docs, 'guides'))) {
  if (!name.endsWith('.md')) continue
  const page = await readFile(join(docs, 'guides', name), 'utf8')
  await writeFile(join(dist, 'guides', name), await inlineIncludes(page, docs))
}
await writeLlms(docs, join(docs, '.vitepress', 'dist'), pkg.version)
// on a site served under a path (GitHub Pages: /temenos/), the links in llms.txt need that path too
const base = process.env.DOCS_BASE ?? '/'
if (base !== '/')
  for (const name of ['llms.txt', 'llms-full.txt']) {
    const file = join(dist, name)
    await writeFile(file, (await readFile(file, 'utf8')).replaceAll('](/', `](${base}`))
  }
console.log('llms.txt and llms-full.txt written to docs/.vitepress/dist')
