// ADR-191: slow and repeated operations.
import { afterAll, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createConnection, Schema } from 'mongoose'
import { transaction } from 'temenos'
import { times, watchQueries } from '../../../packages/temenos/test/helpers/query-watch'
import { mongoose } from '../src'
import { reachable, URL } from './fixtures/library'

// a connection of its own: the fixture's is closed by whichever file ends first
const db = createConnection(URL, {
  dbName: 'temenos_mongoose_queries',
  serverSelectionTimeoutMS: 1500,
})
db.asPromise().catch(() => {}) // not reachable: the test is skipped
const Member = db.model('Member', new Schema({ email: String, name: String }))
afterAll(async () => {
  if (reachable) await db.dropDatabase()
  await db.close()
})

it.skipIf(!reachable)('counts each operation of a model once', async () => {
  await db.asPromise()
  await db.dropDatabase()
  await Member.createCollection()
  const seen = await watchQueries(mongoose(db), async () => {
    await Member.create({ email: 'ann@example.com', name: 'Ann' })
    await times(6, (i) => Member.findOne({ email: `${i}@example.com` }))
    await Member.updateOne({ email: 'ann@example.com' }, { name: 'Anna' })
    await transaction(() => Member.find({ name: 'Anna' }))
  })
  expect(seen.count).toBe(9)
  expect(seen.repeated).toMatchObject([{ times: 6, query: 'members.find({ email: ? })' }])
})

it('src/watch.ts is the same file as in @temenosjs/mongodb', () => {
  const read = (plugin: string) =>
    readFileSync(join(import.meta.dir, '../../..', plugin, 'src/watch.ts'), 'utf8')
  expect(read('plugins/mongoose')).toBe(read('plugins/mongodb'))
})
