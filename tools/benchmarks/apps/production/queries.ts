// The queries of the two plain variants. Temenos's variant has the same ones on its own client.
import { asc, eq } from 'drizzle-orm'
import { books, db } from '../db'
import { HttpError } from './by-hand'
import { loans } from './settings'

export async function book(id: number) {
  const [found] = await db.select().from(books).where(eq(books.id, id))
  if (!found) throw new HttpError(404, 'Not found')
  return found
}
export async function bookPage(page: number) {
  const data = await db
    .select()
    .from(books)
    .orderBy(asc(books.id))
    .limit(20)
    .offset((page - 1) * 20)
  return { data, page }
}
export const borrow = (memberId: string, loan: { title: string; days: number }) =>
  db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(loans)
      .values({ memberId, ...loan })
      .returning()
    return { title: saved?.title, days: saved?.days }
  })
