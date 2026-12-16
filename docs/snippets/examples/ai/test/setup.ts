// Test setup, not shown in the docs: the app's own database, and the variables it reads.
import { BOOKS, exampleDatabase } from '../../test-database'

const url = await exampleDatabase('examples_ai', `drop table if exists books; ${BOOKS}`)

export const reachable = url !== null
if (url) process.env.DATABASE_URL = url
process.env.JWT_SECRET ??= 'test-secret-that-is-at-least-32-characters'
// never used: every test replaces the call to the API
process.env.ANTHROPIC_API_KEY ??= 'sk-ant-test'
