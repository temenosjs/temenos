// Runs in a fresh `bun` process for each list or render, in the project folder, so every preview
// shows the code as it is on disk now (no module cache to clear) and a template that crashes or
// hangs cannot take `tmn` down with it. The answer is the last stdout line after MARKER.
import { relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sampleOf } from './samples'

export const MARKER = '@@tmn-mail@@'

/** What the parent asks for. */
export type WorkerRequest =
  | { action: 'list'; files: string[] }
  | { action: 'render'; files: string[]; name: string; props: unknown }

/** A template found in the project. */
export interface FoundTemplate {
  name: string
  /** The file, relative to the project folder. */
  file: string
  /** The export holding it. */
  export: string
  /** Props made from the schema (`examples`, `default`, else placeholders). */
  sample: unknown
  /** The props schema, as JSON Schema. */
  schema: unknown
}

export interface ListAnswer {
  ok: true
  templates: FoundTemplate[]
  /** Files that failed to load, and names used twice. */
  problems: { file: string; message: string }[]
}

export type RenderAnswer =
  | { ok: true; name: string; subject: string; html: string; text?: string }
  | { ok: false; message: string }

interface TemplateLike {
  name: string
  props: object
  subject: unknown
  render: (props: unknown) => unknown
}

/** A `mailTemplate()` object: frozen, with a name, a props schema, a subject and `render`. */
export const isTemplate = (value: unknown): value is TemplateLike =>
  typeof value === 'object' &&
  value !== null &&
  Object.isFrozen(value) &&
  typeof (value as TemplateLike).name === 'string' &&
  typeof (value as TemplateLike).render === 'function' &&
  typeof (value as TemplateLike).props === 'object' &&
  'subject' in value

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

async function collect(root: string, files: string[]) {
  const found: (FoundTemplate & { template: TemplateLike })[] = []
  const problems: ListAnswer['problems'] = []
  for (const path of files) {
    const file = relative(root, path)
    let module: Record<string, unknown>
    try {
      module = (await import(pathToFileURL(path).href)) as Record<string, unknown>
    } catch (error) {
      problems.push({ file, message: `could not load it: ${messageOf(error)}` })
      continue
    }
    for (const [name, value] of Object.entries(module)) {
      if (!isTemplate(value)) continue
      const twin = found.find((t) => t.name === value.name)
      if (twin) {
        if (twin.template !== value)
          problems.push({
            file,
            message: `the name '${value.name}' is also used in ${twin.file} (${twin.export}); the first one is shown.`,
          })
        continue
      }
      // JSON round trip: the schema without TypeBox's symbols, as the page shows it
      const schema = JSON.parse(JSON.stringify(value.props)) as object
      found.push({
        name: value.name,
        file,
        export: name,
        sample: sampleOf(schema),
        schema,
        template: value,
      })
    }
  }
  found.sort((a, b) => a.name.localeCompare(b.name))
  return { found, problems }
}

type RenderMail = (
  template: TemplateLike,
  props: unknown,
) => Promise<{ subject: string; html: string; text?: string }>

async function loadRenderMail(root: string): Promise<RenderMail> {
  const resolved = Bun.resolveSync('temenos', root)
  const temenos = (await import(pathToFileURL(resolved).href)) as { renderMail?: RenderMail }
  if (typeof temenos.renderMail !== 'function')
    throw new Error(
      'this version of temenos has no renderMail(). Update it: bun add temenos@latest',
    )
  return temenos.renderMail
}

export async function answer(
  root: string,
  request: WorkerRequest,
): Promise<ListAnswer | RenderAnswer> {
  const { found, problems } = await collect(root, request.files)
  if (request.action === 'list')
    return {
      ok: true,
      templates: found.map(({ template: _template, ...rest }) => rest),
      problems,
    }
  const entry = found.find((t) => t.name === request.name)
  if (!entry) {
    const names = found.map((t) => t.name).join(', ') || '(none)'
    return { ok: false, message: `no template is named '${request.name}'. Templates: ${names}.` }
  }
  try {
    const renderMail = await loadRenderMail(root)
    const rendered = await renderMail(entry.template, request.props ?? entry.sample)
    return { ok: true, name: entry.name, ...rendered }
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
}

if (import.meta.main) {
  const request = JSON.parse(await Bun.stdin.text()) as WorkerRequest
  const result = await answer(process.cwd(), request).catch(
    (error): RenderAnswer => ({ ok: false, message: messageOf(error) }),
  )
  process.stdout.write(`\n${MARKER}${JSON.stringify(result)}\n`)
  process.exit(0)
}
