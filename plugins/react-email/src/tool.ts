import type { Tool } from 'temenos/cli'
import { mailCommand } from './command'
import { startPreview } from './server'

/** Options in `temenos.config.ts`: `tools: [['@temenosjs/react-email', { port: 4410 }]]`. */
export interface ReactEmailOptions {
  /** The preview's port. Default `TMN_MAIL_PORT`, else 4410; another free port when taken. */
  port?: number
  /** Set to false to keep `tmn mail` without the preview in `tmn dev`. Default true. */
  preview?: boolean
  /**
   * Where templates are, as globs relative to the project folder.
   * Default `['src/**\/*.mail.{ts,tsx,js,jsx}']`.
   */
  files?: string[]
}

/**
 * The tool (the package's default export wraps it). `tmn mail` lists and renders templates; under
 * `tmn dev` a preview page shows every template, refreshed when a source file changes.
 */
export function makeTool(options: ReactEmailOptions = {}): Tool {
  return {
    name: 'react-email',
    commands: [mailCommand(options.files)],
    async dev(ctx) {
      if (options.preview === false) return
      if (process.env.NODE_ENV === 'production') {
        ctx.log('mail preview not started: NODE_ENV is production.')
        return
      }
      const fromEnv = Number(process.env.TMN_MAIL_PORT)
      const preview = await startPreview({
        root: ctx.root,
        watch: [ctx.config.srcDir],
        ...(options.files && { files: options.files }),
        port: options.port ?? (Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : 4410),
        log: ctx.log,
      })
      ctx.log(`mail preview: ${preview.url}`)
      return () => preview.stop()
    },
  }
}
