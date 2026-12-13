import type { MarkdownRenderer } from 'vitepress'

// Rules of the site's markdown that the default theme does not cover.

/**
 * Puts `<PageMeta />` ("Since x.y", "Copy page for AI") under a page's lead paragraph. The default
 * theme has no slot there, so the tag is added to the page's markdown while it is rendered.
 */
export function placePageMeta(md: MarkdownRenderer) {
  md.core.ruler.push('temenos-page-meta', (state) => {
    const env = state.env as { relativePath?: string; frontmatter?: { since?: unknown } }
    if (!env.relativePath?.startsWith('guides/') && !env.frontmatter?.since) return
    const { tokens } = state
    const title = tokens.findIndex((t) => t.type === 'heading_close' && t.tag === 'h1')
    if (title === -1) return
    let at = title + 1
    if (tokens[at]?.type === 'paragraph_open')
      at = tokens.findIndex((t, i) => i > at && t.type === 'paragraph_close') + 1
    const tag = new state.Token('html_block', '', 0)
    tag.content = '<PageMeta />\n'
    tokens.splice(at, 0, tag)
  })
}

/** Vue reads `{{ x }}` in a page as an expression, also inside inline code, and shows nothing. */
export function literalInlineCode(md: MarkdownRenderer) {
  const inline = md.renderer.rules.code_inline
  md.renderer.rules.code_inline = (tokens, index, options, env, self) => {
    tokens[index]?.attrSet('v-pre', '')
    return inline
      ? inline(tokens, index, options, env, self)
      : self.renderToken(tokens, index, options)
  }
}

/** A table keeps its columns and scrolls inside a box when it is wider than the page. */
export function wrapTables(md: MarkdownRenderer) {
  for (const [rule, before, after] of [
    ['table_open', '<div class="table-wrap">', ''],
    ['table_close', '', '</div>\n'],
  ] as const) {
    const render = md.renderer.rules[rule]
    md.renderer.rules[rule] = (tokens, index, options, env, self) =>
      before +
      (render
        ? render(tokens, index, options, env, self)
        : self.renderToken(tokens, index, options)) +
      after
  }
}
