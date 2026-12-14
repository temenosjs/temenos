import { SQL } from 'bun'

/** Postgres of `docker compose up -d postgres` (port 15429); override with TEST_DATABASE_URL. */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'

/** True when the test database accepts connections. DB tests skip (with a reason) when it does not. */
export async function databaseReachable(): Promise<boolean> {
  const sql = new SQL(TEST_DATABASE_URL)
  try {
    await sql`select 1`
    return true
  } catch {
    return false
  } finally {
    await sql.close()
  }
}
