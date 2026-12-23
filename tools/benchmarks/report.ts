// Turns results/latest.json into the tables of docs/guides/benchmarks.md, between the
// `<!-- results:... -->` markers. `bun report.ts` rewrites the page; run.ts --write calls it.
import type { Results } from './run'

const PAGE = new URL('../../docs/guides/benchmarks.md', import.meta.url).pathname
const RESULTS = new URL('./results/latest.json', import.meta.url).pathname

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
}

const count = (value: number) => Math.round(value).toLocaleString('en-US')
const table = (head: string[], rows: string[][]) =>
  [head, head.map((_, i) => (i ? '---:' : '---')), ...rows]
    .map((row) => `| ${row.join(' | ')} |`)
    .join('\n')

/** The generated blocks, by marker name. */
export function blocks(results: Results): Record<string, string> {
  const { machine, scenarios, variants } = results
  const grid = (cell: (rounds: Results['rounds'][string][string]) => string) =>
    table(
      ['', ...variants.map((v) => v.title)],
      scenarios.map((s) => [
        s.title,
        ...variants.map((v) => cell(results.rounds[s.name]?.[v.name] ?? [])),
      ]),
    )
  return {
    throughput: grid((rounds) => {
      const rps = rounds.map((r) => r.rps)
      return `**${count(median(rps))}**<br>${count(Math.min(...rps))} to ${count(Math.max(...rps))}`
    }),
    cpu: grid((rounds) => `${median(rounds.map((r) => r.cpuUs)).toFixed(1)} µs`),
    latency: grid(
      (rounds) =>
        `${median(rounds.map((r) => r.p50Ms)).toFixed(2)} / ${median(rounds.map((r) => r.p99Ms)).toFixed(2)} ms`,
    ),
    process: table(
      ['', ...variants.map((v) => v.title)],
      [
        [
          'Start to first answer',
          ...variants.map((v) => `${count(median(results.startMs[v.name] ?? []))} ms`),
        ],
        [
          'Memory after the load',
          ...variants.map((v) => `${count(median(results.memoryMb[v.name] ?? []))} MB`),
        ],
      ],
    ),
    machine: [
      `- Date: ${results.date}`,
      `- Machine: ${machine.cpu}, ${machine.cores} cores, ${machine.memoryGb} GB, ${machine.os}`,
      `- Versions: ${Object.entries(results.versions)
        .map(([name, version]) => `${name} ${version}`)
        .join(', ')}`,
      `- Load: ${results.load.connections} connections, ${results.load.rounds} rounds of ${results.load.seconds} seconds each`,
    ].join('\n'),
  }
}

export function render(page: string, results: Results): string {
  let out = page
  for (const [name, content] of Object.entries(blocks(results))) {
    const marked = new RegExp(`(<!-- results:${name} -->\\n)[\\s\\S]*?(<!-- /results -->)`)
    if (!marked.test(out)) throw new Error(`benchmarks.md has no results:${name} block`)
    out = out.replace(marked, (_, open, close) => `${open}\n${content}\n\n${close}`)
  }
  return out
}

export async function writeReport(): Promise<void> {
  const results = (await Bun.file(RESULTS).json()) as Results
  await Bun.write(PAGE, render(await Bun.file(PAGE).text(), results))
}

if (import.meta.main) await writeReport()
