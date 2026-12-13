import { readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import type { MarkdownRenderer } from 'vitepress'
import { region } from '../../packages/temenos/scripts/llms'

/**
 * Lets a page show a tested snippet instead of a copy: a fenced block written as
 * `ts include=snippets/<topic>/<file>.ts#<region>` and left empty is filled with that code. The same
 * syntax is read by the `llms.txt` generator, so both show the same text. A `[label]` before
 * `include=` names the tab in a `::: code-group` (site pages only, not the guides `llms.txt` reads).
 */
export function includeSnippets(md: MarkdownRenderer, docsDir: string) {
  const root = resolve(docsDir)
  md.core.ruler.push('temenos-include', (state) => {
    for (const token of state.tokens) {
      if (token.type !== 'fence') continue
      const m = /^(\S*(?:\s+\[[^\]]*\])?)\s+include=(\S+?)(?:#(\S+))?\s*$/.exec(token.info.trim())
      if (!m) continue
      const [, lang, path, name] = m as unknown as [string, string, string, string | undefined]
      const file = resolve(root, path)
      if (relative(root, file).split(sep)[0] === '..')
        throw new Error(`${path}: include points outside the docs folder`)
      token.info = lang
      token.content = `${region(path, readFileSync(file, 'utf8'), name)}\n`
    }
  })

  // a JSON answer with `statusCode` and `error` gets a header: "Response · 409 Conflict"
  const fence = md.renderer.rules.fence
  md.renderer.rules.fence = (tokens, index, options, env, self) => {
    const token = tokens[index]
    const html = fence
      ? fence(tokens, index, options, env, self)
      : self.renderToken(tokens, index, options)
    if (!token || token.info.trim().split(/\s/)[0] !== 'json') return html
    const status = /"statusCode"\s*:\s*(\d{3})/.exec(token.content)?.[1]
    const reason = /"error"\s*:\s*"([^"]+)"/.exec(token.content)?.[1]
    if (!status || !reason) return html
    return `<div class="response-block"><div class="response-head">Response · <b>${status} ${md.utils.escapeHtml(reason)}</b></div>${html}</div>`
  }
}
