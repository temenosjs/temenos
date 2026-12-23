import { expect, it } from 'bun:test'
import { median, render, savedResults } from './report'

it('the docs page shows the saved results (bun tools/benchmarks/report.ts rewrites it)', async () => {
  const page = await Bun.file(new URL('../../docs/guides/benchmarks.md', import.meta.url)).text()
  expect(render(page, await savedResults())).toBe(page)
})

it('median of odd and even counts', () => {
  expect(median([3, 1, 2])).toBe(2)
  expect(median([4, 1, 2, 3])).toBe(2.5)
})
