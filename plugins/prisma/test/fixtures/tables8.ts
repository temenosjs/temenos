// The tables of prisma8/schema.prisma as Prisma itself makes them, in a database of their own.
// Two test files use it in one process, so neither closes it.
import { prisma8Database, urlOf } from '../../../../packages/temenos/test/helpers/prisma8'
import { connect } from './library8'

const DATABASE = 'temenos_prisma8_tables'

export const reachable = await prisma8Database(DATABASE, `${import.meta.dir}/prisma8`)
export const { pool, client, db } = connect(urlOf(DATABASE), { signed: true })
