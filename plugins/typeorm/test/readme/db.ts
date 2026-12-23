// What `tmn add typeorm` writes to src/database/db.ts, on a schema of its own.
import { DataSource } from 'typeorm'
import { entities } from './entities'

export const db = new DataSource({
  type: 'postgres',
  url: process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test',
  entities,
  extra: { options: '-c search_path=typeorm_readme' },
})
