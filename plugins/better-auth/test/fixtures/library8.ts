// Better Auth's tables on Prisma 8. The contract is made from prisma8/schema.prisma with
// `prisma contract emit` and committed, as Prisma asks its users to.
import postgres from '@prisma/orm-postgres/runtime'
import { contractFromJson } from '@prisma/orm-postgres/static'
import { Pool } from 'pg'
import { database } from 'temenos'
import { prisma8Database, urlOf } from '../../../../packages/temenos/test/helpers/prisma8'
import type { Contract } from './prisma8/generated/contract.d'
import contractJson from './prisma8/generated/contract.json' with { type: 'json' }

const DATABASE = 'temenos_better_auth_prisma8'

export const reachable = await prisma8Database(DATABASE, `${import.meta.dir}/prisma8`)
export const pool = new Pool({ connectionString: urlOf(DATABASE), max: 10 })
export const db = database(
  postgres({ contract: contractFromJson<Contract>(contractJson), pg: pool }),
)
