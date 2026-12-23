import { defineTool, type ToolFactory } from 'temenos/cli'
import { makeTool, type ReactEmailOptions } from './tool'

export type { ReactEmailOptions } from './tool'

/**
 * React Email for Temenos JS, for development: a browser preview of every `mailTemplate()` served by
 * `tmn dev` (desktop, mobile, plain text and HTML, with editable props), and `tmn mail` to list
 * templates or print one rendered. Templates are found in `src/**\/*.mail.tsx` and rendered exactly as
 * `mail.send` renders them (`renderMail`), each time in a fresh process so the preview is never stale.
 *
 * Add it with `tmn add react-email`: it installs React Email for your templates, turns on JSX in
 * `tsconfig.json` and names this tool in `tools` of `temenos.config.ts`. The app never imports it.
 *
 * @example
 * // temenos.config.ts
 * export default defineProjectConfig({ tools: [['@temenosjs/react-email', { port: 4410 }]] })
 */
const reactEmail: ToolFactory<ReactEmailOptions> = defineTool((options: ReactEmailOptions) =>
  makeTool(options ?? {}),
)

export default reactEmail
