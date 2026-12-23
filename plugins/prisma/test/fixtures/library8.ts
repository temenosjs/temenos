// The same small library on Prisma 8. The contract is made from prisma8/schema.prisma with
// `prisma contract emit` and committed, as Prisma asks its users to; test/tables8.test.ts checks it is fresh.
import postgres from '@prisma/orm-postgres/runtime'
import { contractFromJson } from '@prisma/orm-postgres/static'
import { Pool } from 'pg'
import { database } from 'temenos'
import { URL } from '../../../../packages/temenos/test/helpers/orm-suite'
import type { Contract } from './prisma8/generated/contract.d'
import contractJson from './prisma8/generated/contract.json' with { type: 'json' }

export const contract = contractFromJson<Contract>(contractJson)

/** A client as `db.ts` of an app makes it, on the database at `url`. */
export function connect(
  url: string,
  {
    signed = false,
    ...options
  }: { signed?: boolean; max?: number; statement_timeout?: number } = {},
) {
  const pool = new Pool({ connectionString: url, max: 10, ...options })
  // Prisma signs a database it made the tables of; the suite makes its tables itself
  const client = postgres({
    contract,
    pg: pool,
    ...(!signed && { verifyContractSignature: false }),
  })
  return { pool, client, db: database(client) }
}

export const { pool, client, db } = connect(URL)
export const reachable = await pool.query('select 1').then(
  () => true,
  () => false,
)
