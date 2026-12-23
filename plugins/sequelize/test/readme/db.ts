// What `tmn add sequelize` writes to src/database/db.ts, on a schema of its own.
import { Sequelize } from 'sequelize'

export const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
export const db = new Sequelize(url, {
  logging: false,
  define: { underscored: true, timestamps: false },
  dialectOptions: { options: '-c search_path=sequelize_readme' },
})
