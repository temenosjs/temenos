import { defineConfig } from 'drizzle-kit'

// Used by `tmn db generate` and `tmn db studio`. `tmn db migrate` reads the same folder.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/database/schema.ts',
  out: './src/database/migrations',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
})
