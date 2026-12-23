// A small library on Mongoose, written the way a user would: db.ts, models, services, routes.
import { createConnection, Schema } from 'mongoose'
import { createApp, emit, event, on, routes, t, transaction } from 'temenos'
import { mongoose } from '../../src'

export const URL =
  process.env.TEST_MONGODB_URL ?? 'mongodb://localhost:27019/?directConnection=true'

export const db = createConnection(URL, {
  dbName: 'temenos_mongoose_test',
  serverSelectionTimeoutMS: 1500,
})
export const reachable = await db.asPromise().then(
  () => true,
  () => false,
)
/** The driver's database: what another client sees. */
export const raw = () => {
  if (!db.db) throw new Error('not connected')
  return db.db
}

export const Member = db.model(
  'Member',
  new Schema({
    email: { type: String, required: true, unique: true },
    name: { type: String, required: true, maxlength: 100 },
  }),
)
export const Loan = db.model(
  'Loan',
  new Schema({
    memberId: { type: String, required: true },
    bookId: { type: String, required: true },
    member: { type: Schema.Types.ObjectId, ref: 'Member' },
  }),
)

export const LoanCreated = event('loan.created', t.Object({ loanId: t.String() }))

export const memberRoutes = routes('/members').post(
  '/',
  async ({ body }) => ({ id: (await Member.create(body)).id as string }),
  { body: t.Object({ email: t.String(), name: t.String() }), public: true },
)

export const loanRoutes = routes('/loans').post(
  '/',
  ({ body }) =>
    transaction(async () => {
      const loan = await Loan.create(body)
      emit(LoanCreated, { loanId: loan.id })
      return { id: loan.id as string }
    }),
  { body: t.Object({ memberId: t.String(), bookId: t.String() }), public: true },
)

const plain = ['outbox', 'files', 'audit', 'temenos_locks']
export const setup = async () => {
  for (const name of plain) await raw().createCollection(name)
  await Promise.all([Member.init(), Loan.init()])
}
export const teardown = async () => {
  if (reachable) await db.dropDatabase()
  await db.close()
}
export const resetCollections = async () => {
  for (const name of ['members', 'loans', ...plain]) await raw().collection(name).deleteMany({})
}

export const app = () =>
  createApp({ logger: { level: 'silent' }, security: { rateLimit: false } })
    .use(mongoose(db, { outbox: 'outbox', files: 'files', audit: 'audit' }))
    .use(on(LoanCreated, () => {}))
    .use(memberRoutes)
    .use(loanRoutes)
