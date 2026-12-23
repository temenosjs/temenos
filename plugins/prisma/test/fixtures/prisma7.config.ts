import { defineConfig } from 'prisma7/config'

export default defineConfig({
  schema: './schema.prisma',
  datasource: { url: process.env.PRISMA_TEST_URL ?? '' },
})
