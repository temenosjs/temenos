import { describe, expect, test } from 'bun:test'
import { blocks, layoutApiPage } from './api-layout'
import { plain, sections, slugify } from './search-index'

const FUNCTION_PAGE = `<p class="api-kind">Function</p>

# cron()

\`\`\`ts
function cron(name, options?): CronDefinition;
\`\`\`

<p class="api-source"><a href="x">temenos/src/jobs/cron.ts:203</a></p>

Runs \`handler\` on a schedule.

## Parameters

### name

\`string\`

### options?

[\`CronOptions\`](../interfaces/CronOptions.md) = \`{}\`

When and how to run.

## Returns

\`CronDefinition\`

## Example

\`\`\`ts
cron('daily', '0 6 * * *', async () => {})
\`\`\`
`

describe('api layout', () => {
  test('a code fence with blank lines is one block', () => {
    const list = blocks('# A\n\n```ts\na\n\nb\n```\n\ntext')
    expect(list.map((b) => b.kind)).toEqual(['heading', 'fence', 'other'])
  })

  test('a function page: signature and example in the code column, fields as rows', () => {
    const { body, split } = layoutApiPage(FUNCTION_PAGE)
    expect(split).toBe(true)
    const [main, code] = body.split('<div class="api-code">') as [string, string]
    expect(code).toContain('function cron(')
    expect(code).toContain("cron('daily'")
    expect(main).not.toContain('## Example')
    // the source line stays under the title, outside the columns
    expect(body.indexOf('api-source')).toBeLessThan(body.indexOf('api-split'))
    // "options?" is the heading "options" marked optional, its description on the right
    expect(main).toContain('### options\n')
    expect(main).toContain('api-field-optional')
    expect(main).toMatch(/api-field-body">\n\n<div class="api-field-type">\n\n`string`/)
    expect(main).toMatch(/api-field-body">\n\nWhen and how to run\./)
  })

  test('a property with a short declaration shows its type under its name', () => {
    const page = `<p class="api-kind">Interface</p>\n\n# Opts\n\n## Properties\n\n### bodyLimit?\n\n\`\`\`ts\nbodyLimit?: Size;\n\`\`\`\n\nThe largest body.\n`
    const { body, split } = layoutApiPage(page)
    expect(split).toBe(false)
    expect(body).toContain('<span class="api-field-type"><code>Size</code></span>')
    expect(body).not.toContain('bodyLimit?: Size;')
  })

  test('"Inherited from" is a line, not a heading', () => {
    const { body } = layoutApiPage(
      '# A\n\n## Properties\n\n### code\n\n```ts\ncode: string;\n```\n\n#### Inherited from\n\n[`B`](B.md)\n',
    )
    expect(body).not.toContain('#### Inherited from')
    expect(body).toContain('<span class="api-note">Inherited from</span>')
  })
})

describe('search index', () => {
  test('slugs match the headings VitePress renders', () => {
    expect(slugify('tmn gen')).toBe('tmn-gen')
    expect(slugify('Login is required by default')).toBe('login-is-required-by-default')
    expect(slugify('bodyLimit')).toBe('bodylimit')
  })

  test('sections number repeated headings like VitePress', () => {
    const page = sections(
      '# T\n\nLead.\n\n## Usage\n\na\n\n## Usage\n\nb\n\n```ts\n## not a heading\n```\n',
    )
    expect(page.title).toBe('T')
    expect(page.lead).toBe('Lead.')
    expect(page.sections.map((s) => s.slug)).toEqual(['usage', 'usage-1'])
  })

  test('plain text drops code, tags, links and source lines', () => {
    expect(
      plain(
        'See [the guide](/x) and `code`.\n\n```ts\nhidden\n```\n<p class="api-source"><a>src/a.ts:1</a></p>',
      ),
    ).toBe('See the guide and code .')
  })
})
