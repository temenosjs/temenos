import { type AllResults, median, savedResults } from '../../../tools/benchmarks/report'

const VARIANTS = [
  { name: 'temenos', title: 'Temenos JS' },
  { name: 'elysia', title: 'Plain Elysia' },
  { name: 'bun', title: 'Plain Bun' },
]

/** Every route of a suite with the medians the guide "Benchmarks" shows. */
function routes({ scenarios, rounds }: AllResults['basics']) {
  return scenarios.map((s) => ({
    name: s.name,
    title: s.title,
    results: VARIANTS.map((v) => {
      const measured = rounds[s.name]?.[v.name] ?? []
      return {
        ...v,
        rps: Math.round(median(measured.map((r) => r.rps))),
        cpuUs: median(measured.map((r) => r.cpuUs)),
        p99Ms: median(measured.map((r) => r.p99Ms)),
      }
    }),
  }))
}

/** createApp() one part at a time: where each part starts and how much it adds, in microseconds. */
function parts({ variants, rounds }: AllResults['parts']) {
  let before = 0
  return variants.flatMap((v) => {
    const measured = rounds.hello?.[v.name]
    if (!measured) return []
    const total = median(measured.map((r) => r.cpuUs))
    const part = { title: v.title, from: before, adds: total - before }
    before = total
    return [part]
  })
}

/** The saved benchmark results (tools/benchmarks/results), read when the site is built. */
export default {
  watch: ['../../../tools/benchmarks/results/*.json'],
  async load() {
    const results = await savedResults()
    const { machine, versions } = results.production
    return {
      version: (versions['Temenos JS'] ?? '').split(' ')[0],
      // "Intel(R) Xeon(R) Processor @ 2.10GHz" says more than a home page needs
      processor: machine.cpu.replace(/^.*@ ([\d.]+)GHz$/, (_, ghz) => `${Number(ghz)} GHz`),
      production: routes(results.production),
      basics: routes(results.basics),
      parts: parts(results.parts),
    }
  },
}

export declare const data: Awaited<
  ReturnType<typeof import('./benchmarks.data')['default']['load']>
>
