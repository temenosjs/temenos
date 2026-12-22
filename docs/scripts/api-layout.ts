/**
 * The layout of a generated API page, applied to TypeDoc's markdown:
 *
 * - Parameters and properties become field rows: the name, its type and "optional" on the left,
 *   what it does on the right.
 * - A page with a signature or an example gets two columns on a wide screen: the text on the left,
 *   the signature and the examples in a code column on the right that stays in view.
 *
 * Pure text in, text out, so `api-layout.test.ts` can check it without TypeDoc.
 */

type Block =
  | { kind: 'heading'; level: number; text: string; raw: string }
  | { kind: 'fence'; raw: string }
  | { kind: 'other'; raw: string }

/** Markdown → blocks: headings, fenced code (blank lines and all) and everything else, by blank lines. */
export function blocks(markdown: string): Block[] {
  const out: Block[] = []
  const lines = markdown.split('\n')
  let i = 0
  while (i < lines.length) {
    const line = lines[i] as string
    if (line.trim() === '') {
      i++
      continue
    }
    const heading = /^(#{1,6}) (.+)$/.exec(line)
    if (heading) {
      out.push({
        kind: 'heading',
        level: (heading[1] as string).length,
        text: heading[2] as string,
        raw: line,
      })
      i++
      continue
    }
    if (line.startsWith('```')) {
      const start = i
      i++
      while (i < lines.length && !(lines[i] as string).startsWith('```')) i++
      i++
      out.push({ kind: 'fence', raw: lines.slice(start, i).join('\n') })
      continue
    }
    const start = i
    while (
      i < lines.length &&
      (lines[i] as string).trim() !== '' &&
      !/^#{1,6} /.test(lines[i] as string) &&
      !(lines[i] as string).startsWith('```')
    )
      i++
    out.push({ kind: 'other', raw: lines.slice(start, i).join('\n') })
  }
  return out
}

const join = (list: Block[]) => list.map((b) => b.raw).join('\n\n')
const isSource = (b: Block | undefined) =>
  b?.kind === 'other' && b.raw.startsWith('<p class="api-source">')
const FIELD_GROUPS = new Set(['Parameters', 'Type Parameters', 'Properties', 'Type Declaration'])

/** A declaration short enough to sit under the name: `bodyLimit?: Size;` → `Size`. */
function shortType(block: Block): string | undefined {
  const body = block.raw.split('\n').slice(1, -1)
  if (body.length !== 1) return undefined
  const type = /^(?:readonly\s+)?[\w$]+\??:\s*(.+?);?$/.exec((body[0] as string).trim())?.[1]
  return type && type.length <= 48 ? `<code>${html(type)}</code>` : undefined
}

const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** One field: heading, then its type, its source line, then what it does (deeper headings included). */
function field(list: Block[]): string {
  const [head, ...rest] = list as [Extract<Block, { kind: 'heading' }>, ...Block[]]
  const optional = head.text.endsWith('?')
  const name = optional ? head.text.slice(0, -1) : head.text
  let type: string | undefined
  let typeBlock: Block | undefined
  const first = rest[0]
  if (first && (first.kind === 'fence' || (first.kind === 'other' && !first.raw.startsWith('<')))) {
    typeBlock = first
    rest.shift()
    type = first.kind === 'fence' ? shortType(first) : undefined
  }
  const source = isSource(rest[0]) ? rest.shift() : undefined
  // a parameter's type is markdown (links to other pages), so it goes under the name as markdown
  const markdownType = typeBlock?.kind === 'other' ? typeBlock.raw : undefined
  const longType = typeBlock?.kind === 'fence' && !type ? typeBlock.raw : undefined
  const meta = [
    type ? `<span class="api-field-type">${type}</span>` : '',
    optional ? '<span class="api-field-optional">optional</span>' : '',
  ].join('')
  // with nothing to say about it, the type itself fills the right side of the row
  const described = rest.length > 0
  const typeHtml = markdownType ? `<div class="api-field-type">\n\n${markdownType}\n\n</div>` : ''
  return [
    `<div class="api-field${described ? '' : ' api-field-plain'}">`,
    '<div class="api-field-head">',
    '',
    `${'#'.repeat(head.level)} ${name}`,
    '',
    ...(meta ? [`<p class="api-field-meta">${meta}</p>`, ''] : []),
    ...(described && typeHtml ? [typeHtml, ''] : []),
    '</div>',
    '<div class="api-field-body">',
    '',
    ...(!described && typeHtml ? [typeHtml, ''] : []),
    ...(longType ? [longType, ''] : []),
    ...(described ? [join(rest), ''] : []),
    ...(source ? [source.raw, ''] : []),
    '</div>',
    '</div>',
  ].join('\n')
}

/** Rows for every field under a Parameters / Properties heading, at any depth. */
export function fieldRows(list: Block[]): string {
  const out: string[] = []
  let i = 0
  while (i < list.length) {
    const b = list[i] as Block
    out.push(b.raw)
    i++
    if (b.kind !== 'heading' || !FIELD_GROUPS.has(b.text)) continue
    const level = b.level + 1
    while (i < list.length) {
      const h = list[i] as Block
      if (h.kind !== 'heading' || h.level !== level) break
      let end = i + 1
      while (end < list.length) {
        const next = list[end] as Block
        if (next.kind === 'heading' && next.level <= level) break
        end++
      }
      out.push(field(list.slice(i, end)))
      i = end
    }
  }
  return out.join('\n\n')
}

/** The whole page body (after the front matter). Returns the new body and whether it has two columns. */
export function layoutApiPage(body: string): { body: string; split: boolean } {
  const list = blocks(
    body
      // "Inherited from" and "Overrides" are one line each, not a heading of their own
      .replace(
        /^#{4,6} (Inherited from|Overrides|Implementation of)\n\n(.+)$/gm,
        '<span class="api-note">$1</span> $2',
      ),
  )
  const h1 = list.findIndex((b) => b.kind === 'heading' && b.level === 1)
  if (h1 < 0) return { body, split: false }
  const head = list.slice(0, h1 + 1)
  const rest = list.slice(h1 + 1)

  // the code column: the signature right under the title, and every Example section
  const code: string[] = []
  if (rest[0]?.kind === 'fence') code.push((rest.shift() as Block).raw)
  // the source line belongs to the whole page: it stays under the title
  if (isSource(rest[0])) head.push(rest.shift() as Block)
  for (let i = 0; i < rest.length; ) {
    const b = rest[i] as Block
    if (b.kind === 'heading' && b.level === 2 && /^Examples?$/.test(b.text)) {
      let end = i + 1
      while (
        end < rest.length &&
        !(
          (rest[end] as Block).kind === 'heading' &&
          (rest[end] as Extract<Block, { kind: 'heading' }>).level <= 2
        )
      )
        end++
      const examples = rest.splice(i, end - i).slice(1)
      code.push('<p class="api-code-label">Example</p>', join(examples))
      continue
    }
    i++
  }
  // a page whose code is only the signature, with nothing beside it, stays one column
  const text = fieldRows(rest)
  if (!code.length || rest.length === 0) {
    return { body: [join(head), ...code, text].filter(Boolean).join('\n\n'), split: false }
  }
  return {
    body: [
      join(head),
      '<div class="api-split">',
      '<div class="api-main">',
      '',
      text,
      '',
      '</div>',
      '<div class="api-code">',
      '',
      code.join('\n\n'),
      '',
      '</div>',
      '</div>',
    ].join('\n\n'),
    split: true,
  }
}
