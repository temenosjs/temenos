import { defineProjectConfig } from 'temenos/cli'

// #region config
export default defineProjectConfig({
  app: './src/app.ts', // the file that exports the app
  srcDir: './src', // modules/, db.ts, ...
  validation: 'typebox', // or 'zod'
})
// #endregion config
