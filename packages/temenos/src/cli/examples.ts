/**
 * Worked examples for every built-in command. `tmn <command> --help` prints them, and the CLI
 * reference page in the docs is generated from them, so both show the same thing.
 *
 * Each entry is the command line without `tmn ` in front, and what it does in a few words.
 * A test parses every line with the command's own flags, so an example cannot name a flag that
 * does not exist.
 */
export type Example = readonly [line: string, does: string]

export const EXAMPLES: Readonly<Record<string, readonly Example[]>> = {
  new: [
    ['new library-api', 'asks six questions, then creates the app in ./library-api'],
    ['new library-api --yes', 'takes every default: Postgres, Better Auth, pg-boss, TypeBox'],
    [
      'new library-api --database sqlite --auth jwt --queue none --yes',
      'answers the questions with flags: a small app with no server to run',
    ],
    [
      'new library-api --database postgres --auth jwt --cache redis --mail resend --install --yes',
      'the stack you want, with bun install run for you',
    ],
    ['new plugin fines', 'a plugin package in ./temenos-plugin-fines, ready to publish'],
    ['new system library-system', 'a workspace for several services, with no service yet'],
  ],
  gen: [
    [
      'gen resource books',
      'a table and full CRUD routes in src/modules/books/, mounted in src/app.ts',
    ],
    ['gen module loans', 'the four empty module files, mounted in src/app.ts'],
    ['gen job send-reminder --module loans', 'a background job in loans.service.ts'],
    ['gen event loan.created --module loans', 'a typed event (LoanCreated) in loans.schema.ts'],
    [
      'gen error LOAN_OVERDUE --module loans --status 409',
      'a typed error with a stable code, returned as 409',
    ],
    ['gen guard members-only', 'src/common/guards/members-only.ts, with a test'],
    [
      'gen service catalog --database postgres --auth jwt --yes',
      'in a system: a new service app in services/catalog, listed in temenos.workspace.ts',
    ],
    [
      'gen infra --target compose',
      'in a system: infra/compose.yml with every service, its migrations, Postgres and the broker',
    ],
    [
      'gen infra --target k8s',
      'Kubernetes files for the app or every service, an overlay that is yours, build.sh and deploy.sh',
    ],
    [
      'gen infra --target helm',
      'the same deploy as a Helm chart, with values that are yours; migrations run as a hook',
    ],
  ],
  add: [
    ['add resend', 'shows every file it will change, asks, then installs'],
    ['add redis --yes', 'no question: the cache and rate limits are shared by every instance'],
    ['add drizzle --database sqlite', 'a database for an app created with --database none'],
    ['add stripe --json', 'only the preview, as JSON: nothing changes without --yes'],
  ],
  remove: [
    ['remove resend', 'takes out the .use(), the import, the package and its env variables'],
    ['remove redis --force', 'even though code in src/ still imports the package'],
  ],
  dev: [
    ['dev', 'starts the server and restarts it when a file changes'],
    ['dev --all', 'in a system: every service, each on its port, in one log'],
    ['dev loans catalog --grep 7f3a9c', 'two services, only the lines of one request id'],
  ],
  build: [
    ['build', 'bundles the app into dist/main.js'],
    ['build --binary', 'one executable in dist/, needs no Bun on the server'],
    [
      'build --binary --target bun-linux-x64 --outfile out/library-api',
      'for a Linux server, from any machine',
    ],
    ['build --all', 'in a system: every service, each into its own dist/'],
    ['build --all --binary', 'in a system: one executable per service'],
  ],
  start: [['start', 'runs dist/main.js with NODE_ENV=production']],
  test: [
    ['test', 'every test in the project'],
    ['test loans', 'the test files whose path contains "loans"'],
    ['test -- --watch', 'flags after -- go to bun test'],
  ],
  routes: [
    ['routes', 'every route: method, path, who may call it, inputs, errors'],
    ['routes --tag loans', 'only the routes of the loans module'],
    ['routes --all', 'with /health, /ready and the API reference too'],
  ],
  doctor: [
    ['doctor', 'checks the module rules and versions, then boots the app and calls /ready'],
    ['doctor --static', 'reads the source only: no app, no database (good for CI)'],
    [
      'doctor --system',
      "in a system: no service reads another's tables, every service() call is known, internal routes listed",
    ],
  ],
  graph: [
    ['graph', 'which module imports which, and any loop between them'],
    ['graph --mermaid', 'the same as a Mermaid flowchart, to paste into a README'],
  ],
  client: [
    [
      'client ../web',
      "finds the site's kit and writes its typed client, its /api route and the API's types",
    ],
    ['client', 'writes the types of every connected site again (tmn dev does it on each change)'],
    ['client --check', "in CI: fails when a site's types are out of date"],
    ['client --out api.gen.ts', 'only the types, for a site in another repository'],
  ],
  openapi: [
    ['openapi', 'writes openapi.json for a client generator'],
    ['openapi --out public/openapi.json', 'somewhere else'],
    ['openapi --check', 'in CI: fails when the committed openapi.json is out of date'],
  ],
  db: [
    ['db generate', 'the next migration, from the changes in src/database/schema.ts'],
    ['db generate --name add-due-date', 'the same, with a name you will recognise'],
    [
      'db migrate',
      'applies the migrations not applied yet, using MIGRATION_DATABASE_URL or DATABASE_URL',
    ],
    ['db seed', 'runs the seeds in src/database/seed.ts'],
    ['db studio', 'opens Drizzle Studio to browse the data'],
  ],
  dlq: [
    ['dlq list', 'the newest messages a service gave up on, with why'],
    ['dlq list --group notifications', 'only those of one service'],
    ['dlq show 42', 'one of them in full: payload, request id, reason'],
    ['dlq retry 42', 'delivers it again to its service, once the cause is fixed'],
    ['dlq discard 42 --yes', 'deletes it for good'],
  ],
  extract: [
    ['extract loans --check', 'what ties the loans module to the rest of the app; changes nothing'],
    [
      'extract loans',
      'a new service in services/loans with the module, and EXTRACTED.md: the data migration plan',
    ],
  ],
  replay: [
    ['replay', 'the read models of the app and the events each copies'],
    [
      'replay book-titles --yes',
      'empties book-titles and fills it again from every message the broker keeps',
    ],
    [
      'replay book-titles --since 2d --keep',
      'applies the last two days of messages over what is there',
    ],
  ],
  sagas: [
    ['sagas list', 'the newest saga runs: status, last step, error'],
    ['sagas list --status failed,compensating', 'the ones that need a look'],
    ['sagas list --name borrow-book --limit 10', 'only the runs of one saga'],
    ['sagas show 3f2a…', 'one run step by step: what ran, retried, waited, was undone'],
    [
      'sagas retry 3f2a…',
      'a run that stopped as failed carries on undoing, once the cause is fixed',
    ],
  ],
  contracts: [
    [
      'contracts check',
      'fails when packages/contracts breaks a consumer of what contracts.json records',
    ],
    [
      'contracts update',
      'records compatible changes (a new event, an optional field) in contracts.json',
    ],
    [
      'contracts update --accept-breaking',
      'records a break on purpose, once no service uses what it removes',
    ],
    ['contracts graph', 'which services publish and consume each event and command'],
    [
      'contracts permissions --out infra/nats/auth.conf',
      'a NATS user per service that may publish only what its code emits or sends',
    ],
  ],
  eject: [
    ['eject books', 'lists what turning resource() into plain code would change'],
    ['eject books --yes', 'does it: schemas, service and routes you can edit'],
    ['eject templates', 'copies the generator templates to templates/gen/ to change them'],
  ],
  plugin: [['plugin check', 'is this folder a well-formed plugin? one line per check']],
  upgrade: [
    [
      'upgrade',
      'installed and wanted versions, the codemods still to run, and code a new API replaces',
    ],
    ['upgrade --codemods', 'shows the diff of the pending codemods and asks'],
    ['upgrade --codemods --yes', 'applies them without asking'],
  ],
  ai: [
    ['ai install', 'AGENTS.md, CLAUDE.md and the skills, for a project that has none'],
    ['ai update --yes', 'brings them up to date after you upgrade temenos'],
  ],
  mcp: [
    ['mcp', 'the MCP server for an AI agent, in this project'],
    ['mcp --cwd ../library-api', 'for a project in another folder'],
  ],
}
