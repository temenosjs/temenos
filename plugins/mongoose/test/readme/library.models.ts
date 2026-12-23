import { Schema } from 'mongoose'
import { db } from './db'

// #region models
// src/database/models.ts
export const Book = db.model(
  'Book',
  new Schema({
    title: { type: String, required: true },
    isbn: { type: String, required: true, unique: true },
    available: { type: Boolean, default: true },
  }),
)

export const Loan = db.model(
  'Loan',
  new Schema({
    memberId: { type: String, required: true, index: true },
    bookId: { type: Schema.Types.ObjectId, ref: 'Book', required: true },
  }),
)
// #endregion models
