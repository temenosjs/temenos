import { isAbsolute, resolve } from 'node:path'
import { PLUGINS, TOOLS as PROJECT_TOOLS } from '../plugins'
import { isInside, realPathOf } from '../trust'
import type { McpProperty, McpTool } from './protocol'

/** A tool is a name, a schema, and the `tmn` command line it runs (always with `--json`, in the project folder). */
export interface TmnTool extends McpTool {
  /** The command line for these arguments; `root` is the project folder the server works in. */
  argv(args: Record<string, unknown>, root?: string): string[]
}

const str = (description: string, extra: { enum?: readonly string[] } = {}): McpProperty => ({
  type: 'string',
  description,
  ...extra,
})
const bool = (description: string): McpProperty => ({ type: 'boolean', description })

function tool(
  name: string,
  description: string,
  properties: Record<string, McpProperty>,
  options: {
    required?: string[]
    readOnly?: boolean
    destructive?: boolean
    title: string
    argv(args: Record<string, unknown>, root?: string): string[]
  },
): TmnTool {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties,
      ...(options.required ? { required: options.required } : {}),
      additionalProperties: false,
    },
    annotations: {
      title: options.title,
      readOnlyHint: options.readOnly === true,
      ...(options.readOnly ? {} : { destructiveHint: options.destructive === true }),
    },
    argv: (args, root) => {
      refuseFlags(args)
      return options.argv(args, root)
    },
  }
}

/**
 * A value is a name, a file or a message, never a flag: one that starts with a dash would be read as
 * a flag of the command (`--cwd` leaves the project, `--yes` applies what was to be a preview).
 */
function refuseFlags(args: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(args)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === 'string' && item.trimStart().startsWith('-')) {
        throw new Error(`'${name}' cannot start with a dash: it is a value, not a flag`)
      }
    }
  }
}

/**
 * Test files and name patterns stay in the project: no absolute path, no `..`, and with links
 * resolved the file is still below the project folder.
 */
function projectFiles(files: readonly string[], root: string | undefined): string[] {
  for (const file of files) {
    const inside =
      !isAbsolute(file) &&
      !/^[A-Za-z]:/.test(file) &&
      !file.split(/[\\/]/).includes('..') &&
      (root === undefined || isInside(realPathOf(root), realPathOf(resolve(root, file))))
    if (!inside)
      throw new Error(
        `'files' takes test files of this project (paths below the project folder), not '${file}'`,
      )
  }
  return [...files]
}

const flag = (name: string, value: unknown) =>
  typeof value === 'string' ? [`--${name}`, value] : []
const on = (name: string, value: unknown) => (value === true ? [`--${name}`] : [])
const NAME = 'The name, lower-case words joined by dashes, for example loans or loan-fines.'
const MODULE = 'The module it belongs to (a folder in src/modules).'
const APPLY =
  'false (default) only shows the change; true applies it. Show the preview to the user first.'

/**
 * What an agent can do with `tmn`. Each tool is one command: the answer is the command's own `--json` answer
 * (`{ ok, data }` or `{ ok: false, error: { code, message } }`), as `structuredContent` and as text.
 */
export const TOOLS: readonly TmnTool[] = [
  tool(
    'gen_module',
    'Create a module (routes, service, schema and test files) and wire it into src/app.ts. Use for an entity or capability with its own logic. In a Drizzle app it also exports the module schema from src/database/schema.ts, so tables added later reach db_generate.',
    { name: str(NAME) },
    {
      title: 'Generate a module',
      required: ['name'],
      argv: (a) => ['gen', 'module', a.name as string],
    },
  ),
  tool(
    'gen_resource',
    'Create a module for a plain CRUD table: a Drizzle table, and a resource() that serves list, view, create, update and delete. Needs a database. Its access starts with list and view for any logged-in user and create, update and delete for admin: change each to the rule you need.',
    { name: str(NAME) },
    {
      title: 'Generate a CRUD resource',
      required: ['name'],
      argv: (a) => ['gen', 'resource', a.name as string],
    },
  ),
  tool(
    'gen_job',
    'Add a background job to a module (a job() in its service file).',
    { name: str(NAME), module: str(MODULE) },
    {
      title: 'Generate a job',
      required: ['name', 'module'],
      argv: (a) => ['gen', 'job', a.name as string, ...flag('module', a.module)],
    },
  ),
  tool(
    'gen_event',
    'Add an event to a module (an event() in its schema file and a listener).',
    {
      name: str('The event name, words joined by dots, for example loan.created.'),
      module: str(MODULE),
    },
    {
      title: 'Generate an event',
      required: ['name', 'module'],
      argv: (a) => ['gen', 'event', a.name as string, ...flag('module', a.module)],
    },
  ),
  tool(
    'gen_error',
    'Add a typed error code to a module, so a business rule can throw it and clients see its code.',
    {
      code: str('The code in UPPER_SNAKE_CASE, for example LIMIT_REACHED.'),
      module: str(MODULE),
      status: { type: 'integer', description: 'The HTTP status, default 400. For example 409.' },
      message: str('The message, default made from the code.'),
    },
    {
      title: 'Generate an error code',
      required: ['code', 'module'],
      argv: (a) => [
        'gen',
        'error',
        a.code as string,
        ...flag('module', a.module),
        ...(typeof a.status === 'number' ? ['--status', String(a.status)] : []),
        ...flag('message', a.message),
      ],
    },
  ),
  tool(
    'gen_guard',
    'Create a guard: a reusable check, such as ownership, that routes can use.',
    { name: str(NAME) },
    {
      title: 'Generate a guard',
      required: ['name'],
      argv: (a) => ['gen', 'guard', a.name as string],
    },
  ),
  tool(
    'add_plugin',
    `Add an official plugin (${PLUGINS.map((p) => p.name).join(', ')}): its package, env variables and .use() line; or a development tool (${PROJECT_TOOLS.map((p) => p.name).join(', ')}), listed in tools of temenos.config.ts. Shows the change unless apply is true; applying also runs bun install.`,
    { plugin: str('The plugin name, for example redis.'), apply: bool(APPLY) },
    {
      title: 'Add a plugin',
      required: ['plugin'],
      argv: (a) => ['add', a.plugin as string, ...on('yes', a.apply)],
    },
  ),
  tool(
    'remove_plugin',
    'Remove an official plugin from the project. Shows the change unless apply is true.',
    { plugin: str('The plugin name, for example redis.'), apply: bool(APPLY) },
    {
      title: 'Remove a plugin',
      required: ['plugin'],
      destructive: true,
      argv: (a) => ['remove', a.plugin as string, ...on('yes', a.apply)],
    },
  ),
  tool(
    'routes',
    'List the routes of the app: method, path, access (public, login or roles), tag, input and the error codes. Use it to see what exists and who may call it.',
    {
      tag: str('Only the routes of this tag (a module name).'),
      all: bool('Include routes hidden from the API docs.'),
    },
    {
      title: 'List routes',
      readOnly: true,
      argv: (a) => ['routes', ...flag('tag', a.tag), ...on('all', a.all)],
    },
  ),
  tool(
    'graph',
    'Show which modules depend on which (test files do not count), and any loops between them.',
    {},
    {
      title: 'Module graph',
      readOnly: true,
      argv: () => ['graph'],
    },
  ),
  tool(
    'doctor',
    'Check the project: environment, database, migrations, module rules and version compatibility. It loads the app, so .env must be valid. Run it before saying work is done: it passes when no check is error; report any warn. A failure lists every check in error.details.checks.',
    { static: bool('Only the checks that need no running database.') },
    {
      title: 'Check the project',
      readOnly: true,
      argv: (a) => ['doctor', ...on('static', a.static)],
    },
  ),
  tool(
    'openapi',
    'Return the OpenAPI document generated from the routes, schemas and error codes.',
    {},
    {
      title: 'OpenAPI document',
      readOnly: true,
      argv: () => ['openapi'],
    },
  ),
  tool(
    'client_types',
    "Write the API's types again for every connected site (`clients` in temenos.config.ts), after routes changed.",
    {},
    {
      title: 'Update the types of the sites',
      argv: () => ['client'],
    },
  ),
  tool(
    'db_generate',
    'Generate the SQL migration for the changes made to the Drizzle schema. Read the new file and its warnings before migrating.',
    {
      name: str(
        "A name for the migration file: letters, digits, '_' and '-', for example add_fines.",
      ),
      custom: bool('Make an empty migration to write by hand.'),
    },
    {
      title: 'Generate a migration',
      destructive: false,
      argv: (a) => ['db', 'generate', ...flag('name', a.name), ...on('custom', a.custom)],
    },
  ),
  tool(
    'db_migrate',
    'Apply the pending migrations to the database named by DATABASE_URL. Changes data: ask the user first unless it is a local development database.',
    {},
    { title: 'Apply migrations', destructive: true, argv: () => ['db', 'migrate'] },
  ),
  tool(
    'db_seed',
    'Run the seeds exported from src/database/seed.ts.',
    {},
    {
      title: 'Run seeds',
      destructive: true,
      argv: () => ['db', 'seed'],
    },
  ),
  tool(
    'run_tests',
    "Run the project's tests with bun test and return the result, with everything the tests print. Only test files inside the project.",
    {
      files: {
        type: 'array',
        description: 'Only these test files or name patterns, relative to the project folder.',
        items: { type: 'string' },
      },
    },
    {
      title: 'Run tests',
      readOnly: false,
      destructive: false,
      argv: (a, root) => [
        'test',
        ...projectFiles(Array.isArray(a.files) ? (a.files as string[]) : [], root),
      ],
    },
  ),
]
