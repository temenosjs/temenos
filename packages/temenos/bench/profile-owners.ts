// Reads a Bun .cpuprofile and prints CPU share per owner (native frames charged to their scripted caller).
// usage: bun --cpu-prof --cpu-prof-dir=/tmp/p bench/app-server.ts (under load, stop with SIGINT); bun bench/profile-owners.ts /tmp/p/*.cpuprofile
// CPU time per request-path owner: native frames are charged to their nearest scripted caller.
interface ProfileNode {
  id: number
  children?: number[]
  callFrame: { url: string }
}
const p = JSON.parse(await Bun.file(process.argv[2] as string).text())
const nodes = new Map<number, ProfileNode>((p.nodes as ProfileNode[]).map((n) => [n.id, n]))
const parent = new Map<number, number>()
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
const self = new Map<number, number>()
for (const [i, id] of (p.samples as number[]).entries()) {
  self.set(id, (self.get(id) ?? 0) + p.timeDeltas[i])
}
const total = [...self.values()].reduce((a, b) => a + b, 0)
const owner = new Map<string, number>()
for (const [id, t] of self) {
  let cur: number | undefined = id
  let n = nodes.get(cur)
  while (cur !== undefined && !nodes.get(cur).callFrame.url) cur = parent.get(cur)
  n = cur === undefined ? undefined : nodes.get(cur)
  const u: string = n?.callFrame.url ?? ''
  const k = !n
    ? '(runtime)'
    : u.includes('packages/temenos/src')
      ? `temenos/${u.split('src/').pop()}`
      : u.includes('node_modules')
        ? (u.split('node_modules/').pop() as string)
            .replace(/@[\d.]+\+\w+\/node_modules\//, '/')
            .split('/')
            .slice(0, 3)
            .join('/')
        : u.split('/').slice(-2).join('/')
  owner.set(k, (owner.get(k) ?? 0) + t)
}
for (const [k, t] of [...owner].sort((a, b) => b[1] - a[1]).slice(0, 26))
  console.log(`${((100 * t) / total).toFixed(1).padStart(5)}%`, k)
