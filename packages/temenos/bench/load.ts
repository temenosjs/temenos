const [url, secs, conns, kind] = [
  process.argv[2] as string,
  Number(process.argv[3]),
  Number(process.argv[4]),
  process.argv[5] as string,
]
let n = 0
const end = Date.now() + secs * 1000
const init: RequestInit =
  kind === 'post'
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"x"}' }
    : {}
await Promise.all(
  Array.from({ length: conns }, async () => {
    while (Date.now() < end) {
      const r = await fetch(url, init)
      await r.arrayBuffer()
      n++
    }
  }),
)
console.log(Math.round(n / secs))

export {}
