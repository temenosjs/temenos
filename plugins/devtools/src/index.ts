import { defineTool, type ToolFactory } from 'temenos/cli'
import { type DevtoolsOptions, makeTool } from './tool'

export type { DevtoolsOptions } from './tool'

/**
 * Development-only env editor for Temenos JS: `tmn env` (a table of every variable of the app and its
 * plugins, secrets masked; `set`, `unset`) and a dashboard served by `tmn dev` on 127.0.0.1 behind a
 * random URL token. Edits are checked by the app's own schemas and written only to a gitignored
 * `.env.local` (mode 0600); the app restarts. Refuses to run in production, CI and containers.
 *
 * Add it with `tmn add devtools`, which names it in `tools` of `temenos.config.ts`. The app never
 * imports it, so it never reaches a production build.
 *
 * @example
 * // temenos.config.ts
 * export default defineProjectConfig({ tools: [['@temenosjs/devtools', { port: 4400 }]] })
 */
const devtools: ToolFactory<DevtoolsOptions> = defineTool((options: DevtoolsOptions) =>
  makeTool(options),
)

export default devtools
