import { SequelizeStorage, Umzug } from 'umzug'
import { db } from './db'

// `bun src/database/migrate.ts up` runs the files in src/database/migrations that did not run yet, by
// name. `create --name books.ts` makes a new one, `down` undoes the last, `pending` lists what is left.
const migrator = new Umzug({
  migrations: { glob: ['migrations/*.ts', { cwd: import.meta.dir }] },
  create: { folder: `${import.meta.dir}/migrations`, template: (path) => [[path, TEMPLATE]] },
  context: db.getQueryInterface(),
  storage: new SequelizeStorage({ sequelize: db }),
  logger: console,
})

/** The type of `up` and `down` in a migration. */
export type Migration = typeof migrator._types.migration

const TEMPLATE = `import { DataTypes } from 'sequelize'
import type { Migration } from '../migrate'

export const up: Migration = async ({ context }) => {
  await context.createTable('books', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  })
}

export const down: Migration = async ({ context }) => {
  await context.dropTable('books')
}
`

if (import.meta.main) {
  const done = await migrator.runAsCLI()
  await db.close()
  process.exit(done ? 0 : 1)
}
