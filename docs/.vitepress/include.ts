import { readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import type MarkdownIt from 'markdown-it'
import { region } from '../../packages/temenos/scripts/llms'

/**
 * Lets a page show a tested snippet instead of a copy: a fenced block written as
 * `ts include=snippets/<topic>/<file>.ts#<region>` and left empty is filled with that code. The same
 * syntax is read by the `llms.txt` generator, so both show the same text.
 */
export function includeSnippets(md: MarkdownIt, docsDir: string) {
  const root = resolve(docsDir)
  md.core.ruler.push('temenos-include', (state) => {
    for (const token of state.tokens) {
      if (token.type !== 'fence') continue
      const m = /^(\S*)\s+include=(\S+?)(?:#(\S+))?\s*$/.exec(token.info.trim())
      if (!m) continue
      const [, lang, path, name] = m as unknown as [string, string, string, string | undefined]
      const file = resolve(root, path)
      if (relative(root, file).split(sep)[0] === '..')
        throw new Error(`${path}: include points outside the docs folder`)
      token.info = lang
      token.content = `${region(path, readFileSync(file, 'utf8'), name)}\n`
    }
  })
}
