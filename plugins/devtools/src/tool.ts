import { watch } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineTool, type Tool, type ToolFactory } from 'temenos/cli'
import { startDashboard } from './dashboard'
import { envCommand } from './env-command'
import { realSurroundings, refusal, type Surroundings } from './guard'

/** Options in `temenos.config.ts`: `tools: [['@temenosjs/devtools', { port: 4400 }]]`. */
export interface DevtoolsOptions {
  /** The dashboard's port. Default `TMN_DEVTOOLS_PORT`, else 4400; another free port when taken. */
  port?: number
  /** Set to false to keep `tmn env` without the dashboard. Default true. */
  dashboard?: boolean
}

/** Dotenv files whose change restarts the app (`.env.example` is documentation, not config). */
const watched = (name: string | null) =>
  name !== null && /^\.env(\.[A-Za-z0-9_-]+)?$/.test(name) && name !== '.env.example'

/**
 * The tool (the package's default export wraps it). Internal: tests pass their own surroundings.
 *
 * Development-only env editor: `tmn env` and a dashboard served by `tmn dev` on 127.0.0.1. Add it with
 * `tmn add devtools`, which names it in `tools` of `temenos.config.ts`; it is never imported by the app.
 */
export function makeTool(
  options: DevtoolsOptions = {},
  surroundings: Surroundings = realSurroundings,
): Tool {
  return {
    name: 'devtools',
    commands: [envCommand(surroundings)],
    async dev(ctx) {
      const refused = refusal(surroundings)
      if (refused) {
        ctx.log(`not started: ${refused}`)
        return
      }
      const stops: (() => void)[] = []

      // a dotenv change (from the dashboard, `tmn env set` or an editor) restarts the app once
      const contents = new Map<string, string>()
      const snapshot = async (name: string) =>
        readFile(join(ctx.root, name), 'utf8').catch(() => '')
      let timer: ReturnType<typeof setTimeout> | undefined
      const changed = new Set<string>()
      const watcher = watch(ctx.root, (_event, name) => {
        if (!watched(name)) return
        changed.add(name as string)
        clearTimeout(timer)
        timer = setTimeout(async () => {
          const names = [...changed]
          changed.clear()
          const really: string[] = []
          for (const n of names) {
            const now = await snapshot(n)
            if (contents.get(n) !== now) really.push(n)
            contents.set(n, now)
          }
          if (really.length) void ctx.restart(`${really.join(', ')} changed`)
        }, 150)
      })
      for (const name of ['.env', '.env.local', '.env.development'])
        contents.set(name, await snapshot(name))
      stops.push(() => {
        clearTimeout(timer)
        watcher.close()
      })

      if (options.dashboard !== false) {
        const fromEnv = Number(process.env.TMN_DEVTOOLS_PORT)
        const dashboard = await startDashboard({
          root: ctx.root,
          port: options.port ?? (Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : 4400),
          log: ctx.log,
        })
        ctx.log(`env editor: ${dashboard.url}`)
        stops.push(() => dashboard.stop())
      }
      return () => {
        for (const stop of stops.reverse()) stop()
      }
    },
  }
}
