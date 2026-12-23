import { defineConfig } from '@prisma/orm-postgres/config'
import { definePrismaConfig } from 'prisma/config'

export default definePrismaConfig({
  orm: defineConfig({
    contract: './prisma/schema.prisma',
    // contract.json and contract.d.ts: what the client reads at run time, so commit them
    output: './src/database',
    migrations: { dir: './prisma/migrations' },
    db: { connection: process.env.DATABASE_URL ?? '' },
  }),
})
