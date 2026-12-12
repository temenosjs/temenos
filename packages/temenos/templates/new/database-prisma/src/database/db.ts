import { PrismaPg } from '@prisma/adapter-pg'
import { database } from 'temenos'
import { env } from '../config/env'
import { PrismaClient } from './generated/client'

// `database()` makes every query join the open `transaction()` automatically.
export const db = database(
  new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) }),
)
