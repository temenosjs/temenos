import type { EntitySchema } from '@mikro-orm/postgresql'

// The tables of your database. List each entity here.
//
// import { defineEntity, p } from '@mikro-orm/postgresql'
//
// export const Book = defineEntity({
//   name: 'Book',
//   tableName: 'books',
//   properties: {
//     id: p.integer().primary(),
//     title: p.string(),
//   },
// })
export const entities: EntitySchema[] = []
