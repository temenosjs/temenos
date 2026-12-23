import { expect, it } from 'bun:test'
import { median, render } from './report'
import type { Results } from './run'

it('the docs page shows the saved results (bun tools/benchmarks/report.ts rewrites it)', async () => {
  const results = (await Bun.file(
    new URL('./results/latest.json', import.meta.url),
  ).json()) as Results
  const page = await Bun.file(new URL('../../docs/guides/benchmarks.md', import.meta.url)).text()
  expect(render(page, results)).toBe(page)
})

it('median of odd and even counts', () => {
  expect(median([3, 1, 2])).toBe(2)
  expect(median([4, 1, 2, 3])).toBe(2.5)
})
