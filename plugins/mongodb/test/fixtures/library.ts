// A small library app on MongoDB, written the way a user would: db.ts, services, routes.
import { MongoClient } from 'mongodb'
import { createApp, emit, event, on, routes, t, transaction } from 'temenos'
import { mongoDatabase, mongodb } from '../../src'

export const URL =
  process.env.TEST_MONGODB_URL ?? 'mongodb://localhost:27019/?directConnection=true'

export interface Member {
  email: string
  name: string
}
export interface Loan {
  memberId: string
  bookId: string
}

export const client = new MongoClient(URL, { serverSelectionTimeoutMS: 1500 })
export const db = mongoDatabase(client.db('temenos_mongo_test'))
// made once at the top of a file, as users do: it must still join transactions
export const members = db.collection<Member>('members')
export const loans = db.collection<Loan>('loans')

export const reachable = await client
  .connect()
  .then(() => client.db('admin').command({ ping: 1 }))
  .then(
    () => true,
    () => false,
  )

export const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))

export const memberRoutes = routes('/members').post(
  '/',
  async ({ body }) => {
    const { insertedId } = await members.insertOne(body)
    return { id: String(insertedId) }
  },
  { body: t.Object({ email: t.String(), name: t.String() }), public: true },
)

export const loanRoutes = routes('/loans').post(
  '/',
  ({ body }) =>
    transaction(async () => {
      const { insertedId } = await loans.insertOne(body)
      emit(LoanCreated, { loanId: String(insertedId) })
      return { id: String(insertedId) }
    }),
  { body: t.Object({ memberId: t.String(), bookId: t.String() }), public: true },
)

export const setup = async () => {
  await client.db('temenos_mongo_test').dropDatabase()
  const raw = client.db('temenos_mongo_test')
  // collections must exist before a transaction touches them
  for (const name of ['members', 'loans', 'outbox', 'files', 'audit'])
    await raw.createCollection(name)
  await raw.collection('members').createIndex({ email: 1 }, { unique: true })
}
export const teardown = async () => {
  if (reachable) await client.db('temenos_mongo_test').dropDatabase()
  await client.close()
}
export const resetCollections = async () => {
  const raw = client.db('temenos_mongo_test')
  for (const name of ['members', 'loans', 'outbox', 'files', 'audit', 'temenos_locks'])
    await raw.collection(name).deleteMany({})
}

export const app = () =>
  createApp()
    .use(mongodb(db, { outbox: 'outbox', files: 'files', audit: 'audit' }))
    .use(on(LoanCreated, () => {}))
    .use(memberRoutes)
    .use(loanRoutes)
