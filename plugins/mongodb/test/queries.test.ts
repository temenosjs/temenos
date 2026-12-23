// ADR-191: slow and repeated operations.
import { afterAll, expect, it } from 'bun:test'
import { MongoClient } from 'mongodb'
import { transaction } from 'temenos'
import { times, watchQueries } from '../../../packages/temenos/test/helpers/query-watch'
import { mongoDatabase, mongodb } from '../src'
import { type Member, reachable, URL } from './fixtures/library'

// a client of its own: the fixture's is closed by whichever file ends first
const client = new MongoClient(URL)
const db = mongoDatabase(client.db('temenos_mongo_queries'))
const members = db.collection<Member>('members')
afterAll(async () => {
  if (reachable) await client.db('temenos_mongo_queries').dropDatabase()
  await client.close()
})

it.skipIf(!reachable)(
  'counts each operation once, and shows its fields without values',
  async () => {
    await client.db('temenos_mongo_queries').dropDatabase()
    await client.db('temenos_mongo_queries').createCollection('members')
    const seen = await watchQueries(mongodb(db), async () => {
      await members.insertOne({ email: 'ann@example.com', name: 'Ann' })
      await times(6, (i) => members.findOne({ email: `${i}@example.com`, name: { $in: ['Ann'] } }))
      await members.countDocuments({ name: 'Ann' })
      await members.insertMany([{ email: 'b@example.com', name: 'Bo' }])
      await members.updateOne({ email: 'b@example.com' }, { $set: { name: 'Bob' } })
      await members
        .find({ $or: [{ name: 'Ann' }, { name: 'Bob' }] })
        .sort({ name: 1 })
        .toArray()
      await members.aggregate([{ $match: { name: 'Ann' } }]).toArray()
      await transaction(() => members.deleteOne({ name: 'Ann' }))
      await members.find({ $where: 'sleep(150) || true' }).toArray()
    })
    expect(seen.count).toBe(14)
    expect(seen.slow).toMatchObject([{ query: 'members.find({ $where: ? })' }])
    expect(seen.repeated).toMatchObject([
      { times: 6, query: 'members.find({ email: ?, name: { $in: ? } })' },
    ])
  },
)
