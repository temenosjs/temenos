/** One line of a diff: kept (` `), removed (`-`) or added (`+`). */
type Op = [' ' | '-' | '+', string]

function lines(text: string): string[] {
  const parts = text.split('\n')
  if (parts.at(-1) === '') parts.pop()
  return parts
}

/** The shortest edit between two lists of lines (longest common subsequence). */
function edit(a: string[], b: string[]): Op[] {
  // trim what both ends share, so the table below only covers the part that changed
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const x = a.slice(start, endA)
  const y = b.slice(start, endB)
  const table: number[][] = Array.from({ length: x.length + 1 }, () =>
    new Array(y.length + 1).fill(0),
  )
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      (table[i] as number[])[j] =
        x[i] === y[j]
          ? ((table[i + 1] as number[])[j + 1] as number) + 1
          : Math.max(
              (table[i + 1] as number[])[j] as number,
              (table[i] as number[])[j + 1] as number,
            )
  const ops: Op[] = a.slice(0, start).map((l) => [' ', l])
  let i = 0
  let j = 0
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      ops.push([' ', x[i] as string])
      i++
      j++
    } else if (
      i < x.length &&
      (j === y.length ||
        ((table[i + 1] as number[])[j] as number) >= ((table[i] as number[])[j + 1] as number))
    ) {
      ops.push(['-', x[i] as string])
      i++
    } else {
      ops.push(['+', y[j] as string])
      j++
    }
  }
  for (const l of a.slice(endA)) ops.push([' ', l])
  return ops
}

/** A unified diff of one file (3 lines of context), or an empty string when nothing changed. */
export function unifiedDiff(path: string, before: string, after: string, context = 3): string {
  if (before === after) return ''
  const ops = edit(lines(before), lines(after))
  const out = [`--- a/${path}`, `+++ b/${path}`]
  const changed = ops.flatMap((op, i) => (op[0] === ' ' ? [] : [i]))
  let index = 0
  while (index < changed.length) {
    // one hunk covers the changes that are close enough for their context to meet
    let last = changed[index] as number
    let next = index + 1
    while (next < changed.length && (changed[next] as number) - last <= context * 2 + 1) {
      last = changed[next] as number
      next++
    }
    const from = Math.max(0, (changed[index] as number) - context)
    const to = Math.min(ops.length, last + context + 1)
    const slice = ops.slice(from, to)
    const oldBefore = ops.slice(0, from).filter((o) => o[0] !== '+').length
    const newBefore = ops.slice(0, from).filter((o) => o[0] !== '-').length
    const oldCount = slice.filter((o) => o[0] !== '+').length
    const newCount = slice.filter((o) => o[0] !== '-').length
    out.push(
      `@@ -${oldCount ? oldBefore + 1 : oldBefore},${oldCount} +${newCount ? newBefore + 1 : newBefore},${newCount} @@`,
    )
    for (const [kind, text] of slice) out.push(`${kind}${text}`)
    index = next
  }
  return `${out.join('\n')}\n`
}
