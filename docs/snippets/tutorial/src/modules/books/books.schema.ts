// src/modules/books/books.schema.ts
import { t } from 'temenos'

// #region schema
export const Book = t.Object({
  id: t.Number(),
  title: t.String(),
  author: t.String(),
  available: t.Boolean(),
})

export const NewBook = t.Object({
  title: t.String({ minLength: 1, maxLength: 200 }),
  author: t.String({ minLength: 1, maxLength: 120 }),
})
// #endregion schema
