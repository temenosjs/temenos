import { defineConfig } from 'prisma7/config'

export default defineConfig({
  schema: './schema.prisma',
  datasource: { url: process.env.DOCS_PRISMA_URL ?? '' },
})
