// Test helper, not shown in the docs: makes a throwaway database with the tables of schema.prisma, as
// `tmn db migrate` does in an app.
import { join } from 'node:path'
import postgres from '@prisma/orm-postgres/runtime'
import { contractFromJson } from '@prisma/orm-postgres/static'
import { Pool } from 'pg'
import { database } from 'temenos'
import { prisma8Database, urlOf } from '../../../../../packages/temenos/test/helpers/prisma8'
import type { Contract } from './generated/contract.d'
import contractJson from './generated/contract.json' with { type: 'json' }

const DATABASE = 'temenos_docs_better_auth_prisma8'

export const reachable = await prisma8Database(DATABASE, join(import.meta.dir, '../..'))
export const pool = new Pool({ connectionString: urlOf(DATABASE), max: 10 })
export const db = database(
  postgres({ contract: contractFromJson<Contract>(contractJson), pg: pool }),
)
