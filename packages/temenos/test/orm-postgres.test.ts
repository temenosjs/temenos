// The ORM plugins on Postgres share one file of SQL, copied into each so that none depends on another
// package (ADR-182). A fix in one belongs in all.
import { expect, it } from 'bun:test'
import { join } from 'node:path'

const read = (plugin: string) =>
  Bun.file(join(import.meta.dir, `../../../plugins/${plugin}/src/postgres.ts`)).text()

it.each(['mikro-orm', 'sequelize'])('@temenosjs/%s has the same postgres.ts', async (plugin) => {
  expect(await read(plugin)).toBe(await read('typeorm'))
})
