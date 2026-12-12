import { describe, expect, it } from 'bun:test'
import { runWithContext } from '../src/context'
import { database } from '../src/database'
import { withTransaction } from '../src/database/database'

/** A stand-in client that says which one served the call. */
const fake = (name: string) => ({
  name,
  select: () => `${name}:select`,
  selectFrom: () => `${name}:selectFrom`,
  selectDistinct: () => `${name}:selectDistinct`,
  $count: () => `${name}:count`,
  query: { books: { findMany: () => `${name}:query` } },
  insert: () => `${name}:insert`,
  update: () => `${name}:update`,
  delete: () => `${name}:delete`,
  execute: () => `${name}:execute`,
  $client: { name },
})

const setup = () => {
  const primary = fake('primary')
  const replica = fake('replica')
  return { primary, replica, db: database(primary, { replica }) }
}
const request = <T>(fn: () => T) => runWithContext({ requestId: 'r1' }, fn)

describe('database() with a replica', () => {
  it('sends reads outside a transaction to the replica, writes and raw SQL to the primary', () => {
    const { db } = setup()
    request(() => {
      expect(db.select()).toBe('replica:select')
      expect(db.selectDistinct()).toBe('replica:selectDistinct')
      expect(db.selectFrom()).toBe('replica:selectFrom')
      expect(db.$count()).toBe('replica:count')
      expect(db.query.books.findMany()).toBe('replica:query')
    })
    request(() => {
      expect(db.insert()).toBe('primary:insert')
      expect(db.update()).toBe('primary:update')
      expect(db.delete()).toBe('primary:delete')
    })
    request(() => expect(db.execute()).toBe('primary:execute'))
  })

  it('reads the primary for the rest of a request once it has written', () => {
    const { db } = setup()
    request(() => {
      expect(db.select()).toBe('replica:select')
      db.insert()
      expect(db.select()).toBe('primary:select')
      expect(db.query.books.findMany()).toBe('primary:query')
    })
    // another request starts on the replica again
    request(() => expect(db.select()).toBe('replica:select'))
  })

  it('a raw execute counts as a write too (it may be one)', () => {
    const { db } = setup()
    request(() => {
      db.execute()
      expect(db.select()).toBe('primary:select')
    })
  })

  it('inside a transaction everything uses the transaction handle, and the primary after it', () => {
    const { db, primary } = setup()
    const tx = fake('tx')
    request(() => {
      withTransaction(primary, tx, () => {
        expect(db.select()).toBe('tx:select')
        expect(db.insert()).toBe('tx:insert')
      })
      // the transaction wrote (or may have): this request now reads the primary
      expect(db.select()).toBe('primary:select')
    })
  })

  it('a nested request context shares the write mark with its parent', () => {
    const { db, primary } = setup()
    request(() => {
      withTransaction(primary, fake('tx'), () => db.insert())
      expect(db.select()).toBe('primary:select')
    })
  })

  it('outside any request nothing can be tracked, so everything uses the primary', () => {
    const { db } = setup()
    expect(db.select()).toBe('primary:select')
    expect(db.insert()).toBe('primary:insert')
  })

  it('without a replica nothing changes', () => {
    const primary = fake('primary')
    const db = database(primary)
    request(() => expect(db.select()).toBe('primary:select'))
  })

  it('other properties come from the primary, and the wrapper still has the client type', () => {
    const { db } = setup()
    expect(db.$client).toEqual({ name: 'primary' })
    const same: ReturnType<typeof fake> = db
    expect(same).toBeDefined()
  })
})
