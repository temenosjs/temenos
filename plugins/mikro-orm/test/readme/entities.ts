// #region entities
// src/database/entities.ts
import { defineEntity, p } from '@mikro-orm/postgresql'

export const Book = defineEntity({
  name: 'Book',
  tableName: 'books',
  properties: {
    id: p.integer().primary(),
    title: p.string(),
    isbn: p.string().unique(),
    available: p.boolean().default(true),
  },
})

export const Loan = defineEntity({
  name: 'Loan',
  tableName: 'loans',
  properties: {
    id: p.integer().primary(),
    memberId: p.string(),
    book: () => p.manyToOne(Book),
  },
})

export const entities = [Book, Loan]
// #endregion entities
