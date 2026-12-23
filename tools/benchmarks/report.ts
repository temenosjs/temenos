// Turns results/*.json into the tables of docs/guides/benchmarks.md, between the
// `<!-- results:... -->` markers. `bun report.ts` rewrites the page; run.ts --write calls it.
import type { Results, Round } from './run'

const PAGE = new URL('../../docs/guides/benchmarks.md', import.meta.url).pathname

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

export interface AllResults {
  basics: Results
  parts: Results
  production: Results
}

function comparison(
  results: Results,
): Record<'throughput' | 'cpu' | 'latency' | 'process', string> {
  const { scenarios, variants } = results
  const head = ['', ...variants.map((v) => v.title)]
  const grid = (cell: (rounds: Round[]) => string) =>
    table(
      head,
      scenarios.map((s) => [
        s.title,
        ...variants.map((v) => cell(results.rounds[s.name]?.[v.name] ?? [])),
      ]),
    )
  const perProcess = (values: Record<string, number[]>, unit: string) =>
    variants.map((v) => `${count(median(values[v.name] ?? []))} ${unit}`)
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
    process: table(head, [
      ['Start to first answer', ...perProcess(results.startMs, 'ms')],
      ['Memory after the load', ...perProcess(results.memoryMb, 'MB')],
    ]),
  }
}

/** The parts measured on one route, each with what it adds to the one before it. */
function steps(results: Results, scenario: string): string {
  let before: number | undefined
  const rows = results.variants.flatMap((v) => {
    const rounds = results.rounds[scenario]?.[v.name]
    if (!rounds) return []
    const cpu = median(rounds.map((r) => r.cpuUs))
    const added = before === undefined ? '' : `${(cpu - before).toFixed(1)} µs`
    before = cpu
    return [[v.title, added, `${cpu.toFixed(1)} µs`]]
  })
  return table(['', 'Adds', 'Total so far'], rows)
}

function machine({ date, machine, versions, load }: Results): string {
  return [
    `- Date: ${date}`,
    `- Machine: ${machine.cpu}, ${machine.cores} cores, ${machine.memoryGb} GB, ${machine.os}`,
    `- Versions: ${Object.entries(versions)
      .map(([name, version]) => `${name} ${version}`)
      .join(', ')}`,
    `- Load: ${load.connections} connections, ${load.rounds} rounds of ${load.seconds} seconds each`,
  ].join('\n')
}

/** The generated blocks, by marker name. */
export function blocks({ basics, parts, production }: AllResults): Record<string, string> {
  const real = comparison(production)
  const small = comparison(basics)
  return {
    'production-throughput': real.throughput,
    'production-cpu': real.cpu,
    'production-latency': real.latency,
    'production-process': real.process,
    'basics-throughput': small.throughput,
    'basics-cpu': small.cpu,
    parts: steps(parts, 'hello'),
    'parts-query': steps(parts, 'book'),
    machine: machine(production),
  }
}

export function render(page: string, results: AllResults): string {
  let out = page
  for (const [name, content] of Object.entries(blocks(results))) {
    const marked = new RegExp(`(<!-- results:${name} -->\\n)[\\s\\S]*?(<!-- /results -->)`)
    if (!marked.test(out)) throw new Error(`benchmarks.md has no results:${name} block`)
    out = out.replace(marked, (_, open, close) => `${open}\n${content}\n\n${close}`)
  }
  return out
}

export async function savedResults(): Promise<AllResults> {
  const read = (name: string): Promise<Results> =>
    Bun.file(new URL(`./results/${name}.json`, import.meta.url)).json()
  const [basics, parts, production] = await Promise.all(['basics', 'parts', 'production'].map(read))
  return { basics, parts, production } as AllResults
}

export async function writeReport(): Promise<void> {
  await Bun.write(PAGE, render(await Bun.file(PAGE).text(), await savedResults()))
}

if (import.meta.main) await writeReport()
