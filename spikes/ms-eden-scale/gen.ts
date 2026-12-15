// Writes a catalog-like service with N modules x 5 routes each and a consumer that imports its
// App type, to measure cross-package type-check time. Usage: bun gen.ts <modules> <outDir>
const n = Number(process.argv[2] ?? 10)
const out = process.argv[3] ?? '/tmp/eden-scale'
const mod = (i: number) => `
export const E${i} = errors({ NOT_FOUND: [404, 'nf'], CONFLICT_${i}: [409, 'c'] })
const R${i} = t.Object({ id: t.String(), name: t.String(), n${i}: t.Number(), tags: t.Array(t.String()) })
export const r${i} = routes('/m${i}', { errors: E${i} })
  .get('/', () => [] as { id: string; name: string; n${i}: number; tags: string[] }[], { public: true, response: t.Array(R${i}) })
  .get('/:id', ({ params }) => ({ id: params.id, name: 'x', n${i}: 1, tags: [] }), { public: true, response: R${i} })
  .post('/', ({ body }) => ({ ...body, id: '1' }), { public: true, body: t.Omit(R${i}, ['id']), response: R${i} })
  .patch('/:id', ({ params, body }) => ({ id: params.id, name: body.name ?? 'x', n${i}: 1, tags: [] }), { public: true, body: t.Partial(t.Omit(R${i}, ['id'])), response: R${i} })
  .delete('/:id', () => ({ ok: true }), { public: true })`
let src = `import { createApp, errors, routes, t } from 'temenos'\n`
for (let i = 0; i < n; i++) src += mod(i)
// GROUP=k: chain the modules k at a time into plain Elysia instances, then .use() the groups
const group = Number(process.env.GROUP ?? 0)
if (group > 0) {
  src = `import { Elysia } from 'elysia'\n${src}`
  const groups: string[] = []
  for (let g = 0; g * group < n; g++) {
    const ids = Array.from({ length: Math.min(group, n - g * group) }, (_, k) => g * group + k)
    src += `\nconst g${g} = new Elysia()${ids.map((i) => `.use(r${i})`).join('')}`
    groups.push(`.use(g${g})`)
  }
  src += `\nexport const app = createApp()${groups.join('')}\nexport type App = typeof app\n`
} else {
  src += `\nexport const app = createApp()${Array.from({ length: n }, (_, i) => `.use(r${i})`).join('')}\nexport type App = typeof app\n`
}
const consumer = `import { treaty } from '@elysiajs/eden'
import type { App } from './service'
const api = treaty<App>('localhost:3001')
export async function use() {
${Array.from(
  { length: n },
  (
    _,
    i,
  ) => `  { const r = await api.m${i}({ id: '1' }).get(); if (!r.error) { const v: number = r.data.n${i}; void v
    // @ts-expect-error not a string (fails if the client type were any)
    const w: string = r.data.n${i}; void w } }`,
).join('\n')}
}
`
await Bun.write(`${out}/service.ts`, src)
await Bun.write(`${out}/consumer.ts`, consumer)
console.log(`wrote ${n} modules (${n * 5} routes) to ${out}`)
