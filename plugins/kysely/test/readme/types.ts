// #region types
// src/database/types.ts
import type { Generated } from 'kysely'

export interface DB {
  books: { id: Generated<number>; title: string; isbn: string; available: Generated<boolean> }
  loans: { id: Generated<number>; member_id: string; book_id: number }
}
// #endregion types
