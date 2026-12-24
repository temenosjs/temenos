// src/modules/books/books.service.ts
import { ConflictException, NotFoundException } from 'temenos'
import type { Book, NewBook } from './books.schema'

type BookRow = typeof Book.static

// #region service
// The logic of the module. Nothing in here knows about HTTP. This tutorial keeps the books in
// memory; the database guide shows the same service over a table.
const rows = new Map<number, BookRow>()
let nextId = 1

export const booksService = {
  list(): BookRow[] {
    return [...rows.values()]
  },

  add(input: typeof NewBook.static): BookRow {
    const book = { id: nextId++, ...input, available: true }
    rows.set(book.id, book)
    return book
  },

  borrow(id: number): BookRow {
    const book = rows.get(id)
    if (!book) throw new NotFoundException(`Book ${id} not found`)
    if (!book.available) throw new ConflictException('This book is already on loan')
    book.available = false
    return book
  },

  reset(): void {
    rows.clear()
    nextId = 1
  },
}
// #endregion service
