// A plugin's README is its page in the docs and on npm, where nothing can be included. So the code in
// it is a copy, and this test keeps the copy equal to the tested original: every code block is a
// `#region` of a file under docs/snippets or of the plugin's own tests (or a part of a file `tmn add`
// writes), and the tables name the options and variables the plugin really has.
import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { Glob } from 'bun'

const root = join(import.meta.dir, '../../..')
const read = (path: string) => Bun.file(join(root, path)).text()
const files = (pattern: string) => [...new Glob(pattern).scanSync({ cwd: root })].sort()

/** The pages written this way. Add a new plugin's page here. */
const covered = `
  brevo mailgun postmark sendgrid ses
  cashfree mollie paddle paypal paystack
  anthropic azure-blob better-auth broker-postgres bullmq cloudflare-kv devtools drizzle dynamodb fcm
  gateway gcs jobs-dashboard kysely launchdarkly meilisearch memcached mikro-orm mongodb mongoose msg91 nats
  openai opentelemetry pg-boss posthog prisma rabbitmq razorpay react-email redis resend s3
  sentry sequelize server-timing smtp sqs stripe twilio typeorm typesense web-push webhooks
`
  .trim()
  .split(/\s+/)

const dedent = (lines: string[]) => {
  const depth = Math.min(...lines.filter((l) => l.trim()).map((l) => l.search(/\S/)))
  return lines
    .map((l) => l.slice(depth))
    .join('\n')
    .replace(/^\n+|\s+$/g, '')
}

const regions = new Set<string>()
for (const path of [
  ...files('docs/snippets/**/*.{ts,tsx,js}'),
  ...files('plugins/*/test/**/readme*.ts'),
  ...files('plugins/*/test/readme/*.ts'),
]) {
  const open = new Map<string, string[]>()
  for (const line of (await read(path)).split('\n')) {
    const [, end, name] = /^\s*\/\/ #(end)?region (\S+)$/.exec(line) ?? []
    if (!name) for (const lines of open.values()) lines.push(line)
    else if (!end) open.set(name, [])
    else {
      regions.add(dedent(open.get(name) ?? []))
      open.delete(name)
    }
  }
}
const templates = await Promise.all(
  files('packages/temenos/templates/new/**/*.ts').map((path) => read(path)),
)
const isTested = (code: string) =>
  regions.has(code) || templates.some((file) => file.includes(code))

const PLUGIN = Symbol.for('temenos.plugin')
interface Definition {
  options?: { properties?: object }
  env?: Record<string, unknown> | { properties?: object }
}
async function definitionOf(name: string): Promise<Definition | undefined> {
  const exported = await import(join(root, 'plugins', name, 'src/index.ts'))
  const factory = Object.values(exported).find((v) => typeof v === 'function' && PLUGIN in v)
  return (factory as Record<symbol, Definition> | undefined)?.[PLUGIN]
}

/** The names in the first column of a section's table. */
function named(readme: string, heading: string): string[] {
  const [, section = ''] = readme.split(`\n## ${heading}\n`)
  const [body = ''] = section.split(/\n## /)
  return [...body.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1] as string)
}

describe.each(covered)('the page of @temenosjs/%s', (name) => {
  it('shows only code that is tested', async () => {
    const readme = await read(`plugins/${name}/README.md`)
    const blocks = [...readme.matchAll(/^```(?:ts|tsx|js)\n([\s\S]*?)\n```$/gm)].map(
      (m) => m[1] as string,
    )
    // the few lines a browser or mongosh runs are short and said to be so
    const known = (code: string) => code.startsWith('// in the browser') || code.startsWith('db.')
    expect(blocks.filter((code) => !known(code) && !isTested(code))).toEqual([])
  })

  it('has the same sections as the others', async () => {
    const readme = await read(`plugins/${name}/README.md`)
    for (const heading of ['Install', 'Usage', 'Options', 'When it fails'])
      expect(readme).toContain(`\n## ${heading}\n`)
  })

  it('names every option and variable, and no other', async () => {
    const readme = await read(`plugins/${name}/README.md`)
    const definition = await definitionOf(name)
    const options = Object.keys(definition?.options?.properties ?? {})
    if (options.length) expect(named(readme, 'Options').sort()).toEqual(options.sort())
    const env = definition?.env ?? {}
    const variables = Object.keys('properties' in env ? (env.properties ?? {}) : env)
    for (const variable of variables) expect(readme).toContain(`\`${variable}\``)
  })
})
