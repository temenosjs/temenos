// Run by `tmn` in the project folder (so `.env` is read), never imported: it loads the app and
// prints one line, `\u0001tmn<json>`, for the command that started it.
import { pathToFileURL } from 'node:url'
import { describeRoutes, specPathOf } from '../elysia/inspect'

const [mode, file] = process.argv.slice(2)
const MARK = '\u0001tmn'

function emit(data: unknown): never {
  process.stdout.write(`\n${MARK}${JSON.stringify(data)}\n`)
  process.exit(0)
}

let app: { handle(request: Request): Promise<Response> | Response } | undefined
try {
  const loaded = (await import(pathToFileURL(file as string).href)) as Record<string, unknown>
  app = (loaded.app ?? loaded.default) as typeof app
  if (!app || typeof app.handle !== 'function')
    emit({
      error: 'NO_APP',
      message: `${file} does not export \`app\` (an app made by createApp()).`,
    })
} catch (error) {
  emit({ error: 'APP_FAILED', message: error instanceof Error ? error.message : String(error) })
}

const target = app as NonNullable<typeof app>
if (mode === 'routes') {
  emit({ routes: describeRoutes(target as never) })
} else if (mode === 'openapi') {
  const path = specPathOf(target as never)
  if (!path) emit({ error: 'DOCS_DISABLED', message: 'The API reference is switched off.' })
  const response = await target.handle(new Request(`http://localhost${path}`))
  emit({ spec: await response.json() })
} else if (mode === 'ready') {
  const response = await target.handle(new Request('http://localhost/ready'))
  emit({ status: response.status, body: await response.text() })
}
emit({ error: 'USAGE', message: `unknown mode ${mode}` })
