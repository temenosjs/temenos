// What `tmn add mikro-orm` writes to src/database/db.ts, on a schema of its own.
import { MikroORM } from '@mikro-orm/postgresql'
import { entities } from './entities'

export const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
export const orm = new MikroORM({
  clientUrl: url,
  entities,
  driverOptions: { options: '-c search_path=mikro_readme' },
})
