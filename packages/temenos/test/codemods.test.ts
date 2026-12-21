import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import currentRequest from '../codemods/current-request'
import envBooleanNumber from '../codemods/env-boolean-number'
import jobOnFailure from '../codemods/job-on-failure'
import cm from '../codemods/mongodb-database-rename'
import openapiFile from '../codemods/openapi-file'
import statusWins from '../codemods/status-wins'
import { loadCodemods } from '../src/cli/codemods'

it('mongodb-database-rename: rewrites the import only, and only once', () => {
  expect(
    cm.transform(
      'a.ts',
      "import { database } from '@temenosjs/mongodb'\nexport const db = database(x)",
    ),
  ).toBe(
    "import { mongoDatabase as database } from '@temenosjs/mongodb'\nexport const db = database(x)",
  )
  expect(cm.transform('a.ts', "import { database, mongodb } from '@temenosjs/mongodb'")).toBe(
    "import { mongoDatabase as database, mongodb } from '@temenosjs/mongodb'",
  )
  expect(
    cm.transform('a.ts', "import { mongodb, database as wrap } from '@temenosjs/mongodb'"),
  ).toBe("import { mongodb, mongoDatabase as wrap } from '@temenosjs/mongodb'")
  expect(
    cm.transform('a.ts', "import { mongoDatabase as database } from '@temenosjs/mongodb'"),
  ).toBeUndefined()
  expect(cm.transform('a.ts', "import { database } from 'temenos'")).toBeUndefined()
})

describe('hint codemods: point out new APIs and changed behaviour, change nothing', () => {
  const lines = (hints: { line: number }[] | undefined) => hints?.map((h) => h.line)

  it('every shipped codemod loads, and the hint-only ones have no transform', async () => {
    const all = await loadCodemods(join(import.meta.dir, '../codemods'))
    const ids = all.map((c) => c.id)
    expect(ids).toEqual(
      expect.arrayContaining([
        'current-request',
        'env-boolean-number',
        'job-on-failure',
        'openapi-file',
        'status-wins',
      ]),
    )
    expect(ids).not.toContain('_hints')
    for (const id of [
      'current-request',
      'env-boolean-number',
      'job-on-failure',
      'openapi-file',
      'status-wins',
    ])
      expect(all.find((c) => c.id === id)?.transform).toBeUndefined()
  })

  it('current-request: headers read by hand, not tests or code that already uses it', () => {
    const source = `export const audit = (request: Request) => ({\n  ip: request.headers.get('x-forwarded-for'),\n  id: headers['x-request-id'],\n  direct: server.requestIP(request),\n})\n`
    expect(lines(currentRequest.hints('src/audit.ts', source))).toEqual([2, 3, 4])
    expect(currentRequest.hints('src/audit.test.ts', source)).toBeUndefined()
    expect(currentRequest.hints('src/a.ts', `${source}currentRequest()\n`)).toBeUndefined()
    expect(currentRequest.hints('src/a.ts', "headers.get('content-type')")).toBeUndefined()
  })

  it('env-boolean-number: strings compared and numbers parsed by hand', () => {
    const source = `const debug = process.env.DEBUG === 'true'\nconst port = Number(process.env.PORT)\nconst n = parseInt(Bun.env['WORKERS'])\nconst name = process.env.NAME === 'books'\n`
    expect(lines(envBooleanNumber.hints('src/env.ts', source))).toEqual([1, 2, 3])
  })

  it('job-on-failure: a job that catches its errors, and a cron for stuck jobs', () => {
    const job = `export const render = job('render-loan-slip', async (p) => {\n  try { await draw(p) } catch (e) { await markFailed(p, e) }\n})\n`
    expect(lines(jobOnFailure.hints('src/loans/loans.jobs.ts', job))).toEqual([1])
    expect(
      jobOnFailure.hints('src/a.ts', job.replace('})\n', '}, { onFailure: () => {} })\n')),
    ).toBeUndefined()
    const crons = `cron('daily-fines', '0 1 * * *', () => fines())\ncron('requeue-stuck-renders', '*/5 * * * *', () => requeue())\n`
    expect(lines(jobOnFailure.hints('src/a.ts', crons))).toEqual([2])
    expect(jobOnFailure.hints('src/a.ts', "job('x', (p) => p)")).toBeUndefined()
  })

  it('openapi-file: a script that fetches and writes the document', () => {
    const script = `const res = await app.handle(new Request('http://localhost/openapi/json'))\nawait Bun.write('openapi.json', await res.text())\n`
    expect(lines(openapiFile.hints('scripts/openapi.ts', script))).toEqual([1])
    expect(openapiFile.hints('scripts/a.ts', "fetch('/openapi/json')")).toBeUndefined()
  })

  it('status-wins: a POST or DELETE handler that chooses 200', () => {
    const routes = `export default routes('/loans', (r) => r\n  .post('/', ({ set }) => {\n    set.status = 200\n    return {}\n  })\n  .delete('/:id', () => status(200, { ok: true })))\n`
    expect(lines(statusWins.hints('src/loans/loans.routes.ts', routes))).toEqual([3, 6])
    expect(
      statusWins.hints('src/a.ts', "get('/', ({ set }) => { set.status = 200 })"),
    ).toBeUndefined()
  })
})

it('job-on-failure: leaves a job alone whose handler is elsewhere or does not catch', () => {
  const source = `export const deliver = job('deliver-webhook', send, { retry: { attempts: 1 } })\nasync function other() { try { a() } catch { b() } }\nexport const fine = job('fine', async (p) => {\n  await go(p)\n})\nexport const x = () => y().catch(z)\n`
  expect(jobOnFailure.hints('src/a.ts', source)).toBeUndefined()
})
