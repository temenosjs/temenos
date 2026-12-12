// Closed-loop load: N connections, each sends the next request when the last answer arrived.
// usage: bun bench/app-load.ts <kind> <seconds> <connections>   (kind: get | list | post)
const [kind, secs, conns] = [
  process.argv[2] as string,
  Number(process.argv[3]),
  Number(process.argv[4]),
]
const base = `http://localhost:${process.env.PORT ?? 3114}`
const request = (i: number): [string, RequestInit] =>
  kind === 'post'
    ? [
        `${base}/books`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: `T${i}`, year: 2000 }),
        },
      ]
    : kind === 'list'
      ? [`${base}/books?page=${(i % 50) + 1}`, {}]
      : [`${base}/books/${(i % 1000) + 1}`, {}]
let n = 0
let bad = 0
const lat: number[] = []
const end = Date.now() + secs * 1000
await Promise.all(
  Array.from({ length: conns }, async (_, c) => {
    for (let i = c; Date.now() < end; i += conns) {
      const [url, init] = request(i)
      const t0 = performance.now()
      const r = await fetch(url, init)
      await r.arrayBuffer()
      lat.push(performance.now() - t0)
      if (!r.ok) bad++
      n++
    }
  }),
)
lat.sort((a, b) => a - b)
const pct = (p: number) => (lat[Math.floor(lat.length * p)] ?? 0).toFixed(2)
console.log(`${Math.round(n / secs)} rps  p50 ${pct(0.5)} ms  p99 ${pct(0.99)} ms  non-2xx ${bad}`)
