import type { EntitySchema } from 'typeorm'

// The tables of your database. List each entity here: an EntitySchema, or a class with decorators
// (those need "experimentalDecorators" and "emitDecoratorMetadata" in tsconfig.json).
//
// export interface Book {
//   id: number
//   title: string
// }
// export const BookEntity = new EntitySchema<Book>({
//   name: 'Book',
//   tableName: 'books',
//   columns: {
//     id: { type: Number, primary: true, generated: true },
//     title: { type: String },
//   },
// })
export const entities: EntitySchema[] = []
