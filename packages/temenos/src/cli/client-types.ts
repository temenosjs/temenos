import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { CliError } from './errors'

/**
 * Types a type-level program cannot write by their global name (Bun's differ from a browser's):
 * it leaves a mark, and the mark becomes the name in the written file.
 */
const MARKS = {
  'temenos:blob': 'Blob',
  'temenos:file': 'File',
  'temenos:form': 'FormData',
  'temenos:bytes': 'ArrayBuffer',
  'temenos:invalid': 'ValidationFailure',
} as const

/**
 * Asks the compiler for the routes as a browser sees them. The helper types live inside a function,
 * where a declaration cannot name them, so the compiler writes their results out in full.
 *
 * `Out` is an answer after JSON: a `Date` is a string, `toJSON()` decides, functions are gone.
 * `In` is what a page may send: a `Date` or its string. Elysia types its own `422` for an invalid
 * request; Temenos JS answers `400 VALIDATION_FAILED`. A handler that returns nothing answers `204`.
 */
const probe = (app: string, hasAppType: boolean) => `
import type { ${hasAppType ? 'App' : 'app'} } from ${JSON.stringify(app)}
export const routes = (() => {
  type Text<T extends string> = string extends T ? string : keyof T extends keyof string ? \`\${T}\` : string
  type Num<T extends number> = number extends T ? number : \`\${T}\` extends \`\${infer N extends number}\` ? N : number
  type Out<T> = unknown extends T
    ? unknown
    : T extends string ? Text<T>
    : T extends number ? Num<T>
    : T extends boolean | bigint | null | undefined | void ? T
    : T extends Date ? string
    : T extends Response ? unknown
    : T extends Blob ? 'temenos:blob'
    : T extends FormData ? 'temenos:form'
    : T extends ArrayBuffer | ArrayBufferView ? 'temenos:bytes'
    : T extends ReadableStream ? AsyncGenerator<unknown, void, unknown>
    : T extends AsyncGenerator<infer Y, any, any> | Generator<infer Y, any, any> ? AsyncGenerator<Out<Y>, void, unknown>
    : T extends (...args: never[]) => unknown ? never
    : T extends { toJSON(...args: never[]): infer J } ? Out<J>
    : T extends object ? { [K in keyof T]: Out<T[K]> }
    : T
  type In<T> = unknown extends T
    ? unknown
    : T extends string ? Text<T>
    : T extends number ? Num<T>
    : T extends boolean | bigint | null | undefined | void ? T
    : T extends Date ? string | Date
    : T extends File ? 'temenos:file'
    : T extends Blob ? 'temenos:blob'
    : T extends FormData ? 'temenos:form'
    : T extends ArrayBuffer | ArrayBufferView ? 'temenos:bytes'
    : T extends object ? { [K in keyof T]: In<T[K]> }
    : T
  type Invalid = { type: 'validation'; on: string }
  type Good = 200 | 201 | 202 | 203 | 204 | 205 | 206 | 207 | 208 | 226
  type Known<R> = {
    [S in keyof R as S extends 422 ? (R[S] extends Invalid ? 400 : S) : S]: R[S] extends Invalid
      ? 'temenos:invalid'
      : Out<R[S]>
  }
  type Answers<R> = [Extract<keyof R, Good>] extends [never] ? Known<R & { 204: null }> : Known<R>
  type Route = { body: unknown; params: unknown; query: unknown; headers: unknown; response: unknown }
  type Tree<T> = {
    [K in keyof T as string extends K ? never : number extends K ? never : T[K] extends Route ? (K extends 'subscribe' ? never : K) : K]: T[K] extends Route
      ? {
          body: In<T[K]['body']>
          params: In<T[K]['params']>
          query: In<T[K]['query']>
          headers: In<T[K]['headers']>
          response: Answers<T[K]['response']>
        }
      : Tree<T[K]>
  }
  return null as unknown as Tree<(${hasAppType ? 'App' : 'typeof app'})['~Routes']>
})()
`

/** The project's own TypeScript, found as an import would find it. */
function findTsc(root: string): string {
  for (let dir = root; ; dir = dirname(dir)) {
    const file = join(dir, 'node_modules', 'typescript', 'bin', 'tsc')
    if (existsSync(file)) return file
    if (dirname(dir) === dir) break
  }
  throw new CliError(
    'NO_TYPESCRIPT',
    "tmn client reads the API's types with the project's own TypeScript, which is not installed. Run: bun add -d typescript",
  )
}

/** Compiler messages about writing declarations of the app's own files, which nobody keeps. */
const DECLARATION_ONLY = /error TS(2742|2883|4\d{3}|5055|7056|9\d{3}):/

const HEADER = `// Written by \`tmn client\` from the routes of the API. Do not edit it: \`tmn dev\` writes it again
// when a route changes, and \`tmn client --check\` fails in CI when it is out of date.
/* eslint-disable */
// biome-ignore-all lint: a written file

/** The answer to a request that did not pass the route's schemas: every failing field, by path. */
interface ValidationFailure {
  statusCode: 400
  error: string
  message: string
  code: 'VALIDATION_FAILED'
  requestId: string
  fields: { path: string; message: string }[]
}

`

export interface ClientTypes {
  /** The whole file. */
  source: string
  /** Type errors in the app that may leave a route's types incomplete. */
  problems: string[]
}

/**
 * The types of the app's routes as one file that imports nothing, for sites in this repository or
 * another. Only the compiler runs: no app code, no environment, no database.
 */
export async function clientTypes(root: string, appFile: string): Promise<ClientTypes> {
  const tsc = findTsc(root)
  if (!existsSync(join(root, 'tsconfig.json')))
    throw new CliError('NO_TSCONFIG', `there is no tsconfig.json in ${root}.`)
  // inside the project, so that its packages and its types (Bun's) are found from here
  const dir = await mkdtemp(join(root, '.temenos-client-'))
  try {
    const app = `./${relative(dir, appFile).replaceAll('\\', '/')}`.replace(/\.ts$/, '')
    const hasAppType = /export\s+type\s+App\b/.test(await readFile(appFile, 'utf8'))
    await writeFile(join(dir, 'probe.ts'), probe(app.replace(/^\.\/\.\./, '..'), hasAppType))
    await writeFile(
      join(dir, 'tsconfig.json'),
      JSON.stringify({
        extends: '../tsconfig.json',
        compilerOptions: {
          noEmit: false,
          declaration: true,
          emitDeclarationOnly: true,
          composite: false,
          incremental: false,
          isolatedDeclarations: false,
          noEmitOnError: false,
          noUnusedLocals: false,
          noUnusedParameters: false,
          skipLibCheck: true,
          strict: true,
          outDir: './out',
          declarationDir: './out',
          // the app may import files of other packages of the repository
          rootDir: '/',
        },
        files: ['./probe.ts'],
        include: [],
        references: [],
      }),
    )
    const child = Bun.spawn([process.execPath, tsc, '-p', dir, '--pretty', 'false'], {
      cwd: root,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    const errors = out.split('\n').filter((line) => /error TS\d+:/.test(line))
    if (errors.some((line) => line.includes('probe.ts') && line.includes('TS7056')))
      throw new CliError(
        'CLIENT_TYPES',
        'the types of the routes are too large to write as one file.',
      )
    const problems = errors.filter((line) => !DECLARATION_ONLY.test(line))
    const own = problems.filter((line) => line.includes('probe.ts'))
    const written = await findProbe(dir)
    if (!written || own.length > 0)
      throw new CliError(
        'CLIENT_TYPES',
        `the types of the routes could not be read.\n${(own.length > 0 ? own : [...problems, err.trim() || out.trim()]).slice(0, 5).join('\n')}`,
      )
    const declaration = await readFile(written, 'utf8')
    const match = declaration.match(
      /export declare const routes: ([\s\S]*?);\s*(?:export \{\};\s*)?$/,
    )
    let routes = match?.[1]
    if (!routes) throw new CliError('CLIENT_TYPES', 'the compiler wrote no routes.')
    for (const [mark, name] of Object.entries(MARKS))
      routes = routes.replaceAll(`"${mark}"`, name).replaceAll(`'${mark}'`, name)
    const foreign = routes.match(/import\("([^"]+)"\)(?:\.\w+)*|\bBun\.\w+/)
    if (foreign)
      problems.push(
        `a route uses the type ${foreign[0]}, which a site does not have; give that route a 'response' schema`,
      )
    return {
      source: `${HEADER}/** Every route of the API, for \`apiClient<Api>()\` of \`temenos/frontend\`. */\nexport interface Api {\n  '~Routes': ${indent(routes)}\n}\n`,
      problems,
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** The compiler's four spaces a level as two, one level in. */
const indent = (text: string) =>
  text.replace(/\n( *)/g, (_, spaces: string) => `\n${' '.repeat(2 + spaces.length / 2)}`)

/** The declaration of the probe: its place under `out` follows the folder it was compiled in. */
async function findProbe(dir: string): Promise<string | undefined> {
  for await (const file of new Bun.Glob('out/**/probe.d.ts').scan({ cwd: dir, dot: true }))
    return join(dir, file)
  return undefined
}

/**
 * Writes the types to each file whose content differs. A site that is not checked out here (its
 * folder is missing) is skipped, so the API can be worked on alone.
 */
export async function writeClientTypes(
  source: string,
  files: readonly string[],
  check = false,
): Promise<{ changed: string[]; missing: string[] }> {
  const changed: string[] = []
  const missing: string[] = []
  for (const file of files) {
    if (!existsSync(dirname(file)) && !check) {
      missing.push(file)
      continue
    }
    const before = await readFile(file, 'utf8').catch(() => undefined)
    if (before === source) continue
    changed.push(file)
    if (check) continue
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, source)
  }
  return { changed, missing }
}
