import { describe, expect, test } from 'bun:test'
import { resolve } from 'node:path'
import { createMarkdownRenderer } from 'vitepress'
import { includeSnippets } from '../.vitepress/include'
import { literalInlineCode, placePageMeta, wrapTables } from '../.vitepress/markdown'

const md = await createMarkdownRenderer(resolve(import.meta.dirname, '..'))
includeSnippets(md, resolve(import.meta.dirname, '..'))
placePageMeta(md)
literalInlineCode(md)
wrapTables(md)

const render = (source: string, relativePath: string, frontmatter = {}) =>
  md.render(source, { relativePath, frontmatter, path: relativePath, cleanUrls: true })

describe('page chips', () => {
  test('a guide gets them under its lead paragraph', () => {
    const html = render('# Loans\n\nThe lead.\n\nThe rest.\n', 'guides/loans.md')
    expect(html).toMatch(/<p>The lead\.<\/p>\s*<PageMeta \/>\s*<p>The rest\.<\/p>/)
  })

  test('a guide that opens with something else gets them under the title', () => {
    const html = render('# Loans\n\n- a list\n', 'guides/loans.md')
    expect(html).toMatch(/<\/h1>\s*<PageMeta \/>\s*<ul>/)
  })

  test('other pages get them only when they say since which version', () => {
    const page = '# Books\n\nThe lead.\n'
    expect(render(page, 'reference/cli.md')).not.toContain('PageMeta')
    expect(render(page, 'reference/cli.md', { since: '0.2' })).toContain('<PageMeta />')
  })
})

describe('markdown the theme would otherwise break', () => {
  test('braces in inline code are text, not a template expression', () => {
    expect(render('Use `{{variables}}`.\n', 'guides/sms.md')).toContain(
      '<code v-pre="">{{variables}}</code>',
    )
  })

  test('a table sits in a box that scrolls, so a wide one does not widen the page', () => {
    const html = render('| a |\n|---|\n| 1 |\n', 'reference/cli.md')
    expect(html).toMatch(/^<div class="table-wrap"><table[^>]*>[\s\S]*<\/table>\s*<\/div>/)
  })
})

describe('included snippets', () => {
  test('a tab label stays on the block, so a code group can name the file', () => {
    const tokens = md.parse(
      '```ts [books.schema.ts] include=snippets/tutorial/src/modules/books/books.schema.ts#schema\n```\n',
      { relativePath: 'index.md' },
    )
    const fence = tokens.find((t) => t.type === 'fence')
    expect(fence?.info).toBe('ts [books.schema.ts]')
    expect(fence?.content).toContain('export const Book = t.Object({')
  })
})
