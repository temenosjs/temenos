// #region entities
// src/database/entities.ts
import { EntitySchema } from 'typeorm'

export interface Book {
  id: number
  title: string
  isbn: string
  available: boolean
}
export const BookEntity = new EntitySchema<Book>({
  name: 'Book',
  tableName: 'books',
  columns: {
    id: { type: Number, primary: true, generated: true },
    title: { type: String },
    isbn: { type: String, unique: true },
    available: { type: Boolean, default: true },
  },
})

export interface Loan {
  id: number
  memberId: string
  bookId: number
}
export const LoanEntity = new EntitySchema<Loan>({
  name: 'Loan',
  tableName: 'loans',
  columns: {
    id: { type: Number, primary: true, generated: true },
    memberId: { type: String, name: 'member_id' },
    bookId: { type: Number, name: 'book_id' },
  },
})

export const entities = [BookEntity, LoanEntity]
// #endregion entities
