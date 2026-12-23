import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@prisma/orm-postgres/config'
import { definePrismaConfig } from 'prisma/config'

export default definePrismaConfig({
  orm: defineConfig({
    contract: './schema.prisma',
    output: process.env.PRISMA8_TEST_OUTPUT ?? './src/database/generated',
    // a throwaway database is brought up to date without migrations
    migrations: { dir: join(tmpdir(), 'temenos-docs-prisma8') },
    db: { connection: process.env.PRISMA8_TEST_URL ?? '' },
  }),
})
