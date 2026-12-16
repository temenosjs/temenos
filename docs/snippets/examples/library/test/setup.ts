// Test setup, not shown in the docs: the app's own database, and the variables it reads.
import { BOOKS, exampleDatabase, LOANS } from '../../test-database'

const url = await exampleDatabase(
  'examples_library',
  `drop table if exists loans; drop table if exists books; ${BOOKS} ${LOANS}`,
)

export const reachable = url !== null
if (url) process.env.DATABASE_URL = url
process.env.JWT_SECRET ??= 'test-secret-that-is-at-least-32-characters'
