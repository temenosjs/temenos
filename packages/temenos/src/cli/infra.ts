import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { urlVariable } from '../services/names'
import type { Workspace } from '../workspace/index'

/** Words that say a variable holds a credential, as whole `_`-separated parts of its name. */
const SECRET_PARTS = new Set([
  'PASS',
  'PASSWORD',
  'PASSWORDS',
  'PASSWD',
  'PWD',
  'PASSPHRASE',
  'SECRET',
  'SECRETS',
  'TOKEN',
  'TOKENS',
  'KEY',
  'KEYS',
  'APIKEY',
  'KEYFILE',
  'CREDENTIAL',
  'CREDENTIALS',
  'AUTH',
  'DSN',
  'WEBHOOK',
  'PRIVATE',
  'SIGNING',
  'SIGNATURE',
  'ENCRYPTION',
  'SALT',
  'PEPPER',
  'SEED',
  'CERT',
  'PAT',
  'LICENSE',
])

/** A part that ends in one of these with no `_` before it: `PGPASSWORD`, `DBPASSWD`, `AUTHTOKEN`. */
const JOINED_SECRET = /(PASSWORD|PASSWD|SECRET|TOKEN|APIKEY)$/

/**
 * True when a name says the variable holds a credential (`DB_PASS`, `SIGNING_KEY_1`,
 * `AWS_ACCESS_KEY_ID`, `SLACK_WEBHOOK`): for a variable only `.env.example` tells of (the app could
 * not be loaded, so its schema did not say `secret`). Such a variable goes in the Secret, never in
 * a ConfigMap. Parts are compared whole, a number at the end of a part is ignored.
 */
export function secretName(name: string): boolean {
  const parts = name
    .toUpperCase()
    .split('_')
    .map((part) => part.replace(/\d+$/, ''))
    .filter(Boolean)
  return (
    parts.some((part) => SECRET_PARTS.has(part) || JOINED_SECRET.test(part)) ||
    /(^|_)CONNECTION_STRING($|_)/.test(parts.join('_'))
  )
}

const URL_NAME = /(^|_)(URL|URI|URLS|URIS)$/i
/** Addresses people open or are sent back to: they carry no password. */
const PUBLIC_URL =
  /(^|_)(BASE|PUBLIC|APP|SITE|WEB|FRONTEND|CALLBACK|REDIRECT|RETURN|ORIGIN|ISSUER|AUTH|DOCS)_(URL|URI)$/i

/**
 * How a variable named `*_URL` is kept. An address of a store, a broker or a mail server can carry
 * a user and a password (`smtp://user:password@host`), so it is a secret unless it is plainly a
 * public address: by its name (`BETTER_AUTH_URL`, `APP_BASE_URL`) or by the value `.env.example`
 * shows for it (`http(s)://` with no user part). `sure` is false when neither told.
 */
function urlSecret(name: string, example: string | undefined): { secret: boolean; sure: boolean } {
  if (PUBLIC_URL.test(name)) return { secret: false, sure: true }
  // an address that is itself the credential (SLACK_WEBHOOK_URL), whatever its example shows
  if (secretName(name)) return { secret: true, sure: true }
  if (example) {
    const plain = /^https?:\/\/[^@/?#\s]+([/?#]\S*)?$/i.test(example) && !example.includes('@')
    return { secret: !plain, sure: true }
  }
  return { secret: true, sure: false }
}

/** What `tmn gen infra` knows about one service, read from its folder. */
export interface InfraService {
  readonly name: string
  /** Folder relative to the workspace root. */
  readonly path: string
  /** Development port (published on the host when there is no gateway). */
  readonly port: number
  /** Where its data lives, from `DATABASE_URL` and its dependencies. */
  readonly database: 'postgres' | 'mysql' | 'sqlite' | 'mongodb' | 'none'
  /** It has migrations to run before it starts (`tmn db migrate`). */
  readonly migrates: boolean
  /** Uses Redis (`REDIS_URL`). */
  readonly redis: boolean
  /**
   * Its other environment variables: `secret` ones and ones with no default are referenced from
   * the environment compose runs in (`${NAME}`), never written.
   */
  readonly env: readonly { name: string; required: boolean; secret: boolean }[]
  /**
   * Variables kept as secrets only to be safe: a `*_URL` whose name and example value did not say
   * whether it carries a password. `tmn gen infra` names them in a note.
   */
  readonly guessed?: readonly string[]
}

/** One file `tmn gen infra` writes, relative to the workspace root. */
export interface InfraFile {
  readonly path: string
  readonly content: string
  /** Written once, when it is not there yet, and never again: the file is the user's. */
  readonly once?: boolean
  /** A script: written with the executable bit. */
  readonly executable?: boolean
}

/** Variables `tmn gen infra` sets itself for every service. */
const GENERATED = new Set([
  'NODE_ENV',
  'PORT',
  'SERVICE_NAME',
  'SERVICE_SECRET',
  'SERVICE_SECRET_PREVIOUS',
  'DATABASE_URL',
  'REDIS_URL',
  'NATS_URL',
  'BROKER_DATABASE_URL',
  'HOST',
])

/** Parses `KEY=value` lines (comments and blanks skipped). */
function dotenvKeys(text: string): Map<string, string> {
  const keys = new Map<string, string>()
  for (const line of text.split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (match?.[1]) keys.set(match[1], (match[2] ?? '').replace(/^['"]|['"]$/g, ''))
  }
  return keys
}

/**
 * Reads what a service needs from its folder: `package.json` (its database plugin), `.env.example`
 * (the variables it reads) and, when given, the variables its env schema declares (`describeEnv`).
 */
export async function readInfraService(
  root: string,
  name: string,
  service: { path: string; port: number },
  declared?: readonly { name: string; required: boolean; secret: boolean }[],
  /** The names of every service of the workspace: their `<NAME>_URL` addresses are generated. */
  siblings: readonly string[] = [],
): Promise<InfraService> {
  const dir = join(root, service.path)
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8').catch(() => '{}')) as {
    dependencies?: Record<string, string>
  }
  const deps = Object.keys(pkg.dependencies ?? {})
  const example = existsSync(join(dir, '.env.example'))
    ? dotenvKeys(await readFile(join(dir, '.env.example'), 'utf8'))
    : new Map<string, string>()
  const url = example.get('DATABASE_URL') ?? ''
  const hasDatabaseVar =
    example.has('DATABASE_URL') || (declared ?? []).some((v) => v.name === 'DATABASE_URL')
  const database: InfraService['database'] = !hasDatabaseVar
    ? 'none'
    : deps.includes('@temenosjs/mongodb') ||
        deps.includes('@temenosjs/mongoose') ||
        url.startsWith('mongodb')
      ? 'mongodb'
      : deps.includes('mysql2') || url.startsWith('mysql')
        ? 'mysql'
        : url.startsWith('file:') || url.endsWith('.db')
          ? 'sqlite'
          : 'postgres'
  const migrates =
    database !== 'none' &&
    database !== 'mongodb' &&
    deps.some((d) => ['@temenosjs/drizzle', '@temenosjs/prisma', '@temenosjs/kysely'].includes(d))
  const env = new Map<string, { name: string; required: boolean; secret: boolean }>()
  const guessed: string[] = []
  // the addresses of the other services are set by the generated files themselves
  const addresses = new Set([name, ...siblings].map((n) => urlVariable(n)))
  const skip = (key: string) => GENERATED.has(key) || addresses.has(key)
  for (const variable of declared ?? []) {
    if (skip(variable.name)) continue
    let secret = variable.secret
    if (!secret && URL_NAME.test(variable.name)) {
      const url = urlSecret(variable.name, example.get(variable.name))
      secret = url.secret
      if (!url.sure) guessed.push(variable.name)
    }
    env.set(variable.name, { name: variable.name, required: variable.required, secret })
  }
  for (const [key, value] of example) {
    if (env.has(key) || skip(key)) continue
    let secret: boolean
    if (URL_NAME.test(key)) {
      const url = urlSecret(key, value)
      secret = url.secret
      if (!url.sure) guessed.push(key)
    } else secret = secretName(key)
    env.set(key, { name: key, required: false, secret })
  }
  return {
    name,
    path: service.path,
    port: service.port,
    database,
    migrates,
    redis: example.has('REDIS_URL') || (declared ?? []).some((v) => v.name === 'REDIS_URL'),
    env: [...env.values()].sort((a, b) => a.name.localeCompare(b.name)),
    ...(guessed.length ? { guessed: guessed.sort() } : {}),
  }
}

const quote = (value: string) => JSON.stringify(value)

/** The images the generated files start from, by exact version: a new one is a change you make. */
export const IMAGES = {
  bun: 'oven/bun:1.5.0-slim',
  postgres: 'postgres:17.12',
  mysql: 'mysql:8.4.13',
  mongodb: 'mongo:8.3.18',
  redis: 'redis:7.4.12',
  nats: 'nats:2.15.4',
} as const

/**
 * What an image build never takes from the folder it is built in: local settings, keys and
 * certificates, registry and cloud sign-ins, infrastructure files and state, database files.
 * Each line is written with every prefix `.dockerignore` needs to match at any depth.
 */
export const IMAGE_IGNORES: readonly string[] = [
  'node_modules',
  'dist',
  '.git',
  '.env',
  '.env.*',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.netrc',
  '.git-credentials',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.jks',
  'id_rsa*',
  'id_ed25519*',
  'id_ecdsa*',
  '*.tfstate',
  '*.tfstate.*',
  '*.tfvars',
  '.terraform',
  'auth.conf',
  '*credentials*.json',
  'service-account*.json',
  '.aws',
  '.azure',
  '.gcloud',
  '.ssh',
  '.kube',
  '.docker',
  'dump.rdb',
  '*.db',
  '*.db-journal',
  '*.db-wal',
  '*.db-shm',
  '*.sqlite*',
  '.envrc',
  '*.env',
  '.env-*',
  '.pgpass',
  '.my.cnf',
  '.htpasswd',
  '.vault-token',
  'kubeconfig*',
  'secrets.yaml',
  'secrets.yml',
  'secrets.json',
  '*.keystore',
  '*.kdbx',
  '*.ppk',
  '*.asc',
  '*.gpg',
  '*.der',
  'id_dsa*',
  'client_secret*.json',
  '*.sql.gz',
  'dump*.sql',
  '*.dump',
  '*.log',
]

/** The lines of a `.dockerignore` for `IMAGE_IGNORES`: at the root and in every folder below. */
export function ignoreLines(): string[] {
  return [
    ...IMAGE_IGNORES.map((pattern) => `**/${pattern}`),
    '!**/.env.example',
    '**/infra/*/secrets',
    // the deployment files (Compose, Kubernetes, Helm, their secrets, anything you keep beside
    // them) are for the machine that deploys, never for the image
    'infra',
  ]
}

const PRIVATE_REGISTRY = [
  '# A private registry: never copy .npmrc into the image (it stays in a layer). Give it to the',
  '# build as a secret, which no layer keeps:',
  '#   docker build --secret id=npmrc,src=$HOME/.npmrc ...',
]

/** The image every service is built from: the workspace installs, then only the one service stays. */
export function dockerfile(servicePaths: readonly string[] = []): string {
  const others = servicePaths.filter((path) => /^[A-Za-z0-9._/-]+$/.test(path) && path !== '.')
  // the other services are needed for the install (one lockfile for the workspace), not to run
  const prune = others.length
    ? `# only this service stays: the code of the others is not part of its image
RUN for other in ${others.join(' ')}; do \\
      [ "$other" = "\${SERVICE_PATH}" ] || rm -rf "/app/$other"; \\
    done
`
    : ''
  return `# syntax=docker/dockerfile:1
# Written by 'tmn gen infra': one image per service, built from the workspace root so the
# service gets the shared packages (contracts) and the one lockfile.
#   docker build -f infra/service.Dockerfile --build-arg SERVICE_PATH=services/catalog -t catalog .
# What the build may read is limited by infra/service.Dockerfile.dockerignore.
${PRIVATE_REGISTRY.join('\n')}
FROM ${IMAGES.bun} AS base
WORKDIR /app

FROM base AS build
ARG SERVICE_PATH
COPY . .
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc bun install --frozen-lockfile
WORKDIR /app/\${SERVICE_PATH}
RUN bun run tmn build
${prune}
FROM base
ARG SERVICE_PATH
ENV NODE_ENV=production
COPY --from=build /app /app
WORKDIR /app/\${SERVICE_PATH}
RUN mkdir -p data && chown bun:bun data
USER bun
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \\
  CMD ["bun", "-e", "fetch('http://localhost:' + (process.env.PORT || 3000) + '/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["bun", "run", "tmn", "start"]
`
}

/** The service image recipe and its `.dockerignore`, shared by every target. */
export function imageFiles(servicePaths: readonly string[] = []): InfraFile[] {
  return [
    { path: 'infra/service.Dockerfile', content: dockerfile(servicePaths) },
    {
      path: 'infra/service.Dockerfile.dockerignore',
      content: `${[
        "# Written by 'tmn gen infra': what the service images never take from the workspace.",
        '# A file a service needs at run time that a line here leaves out (a public certificate):',
        "# add '!path/to/file' at the end, and remove this first line so the file stays yours.",
        ...ignoreLines(),
      ].join('\n')}\n`,
    },
  ]
}

/** `services/catalog` → `catalog` as a database (and database role) name. */
const databaseName = (service: string) => service.replaceAll('-', '_')
/** `loan-desk` → `LOAN_DESK_DB_PASSWORD`: the variable with the password of a service's database role. */
const passwordVariable = (service: string) =>
  `${service.replaceAll('-', '_').toUpperCase()}_DB_PASSWORD`
/** A required value of `infra/.env`: Compose refuses to start while it is empty. */
const required = (name: string, hint = '') => `\${${name}:?set ${name}${hint ? ` (${hint})` : ''}}`

/**
 * `infra/postgres/init.sh`: one role and one database per service, the role owning only its own
 * database and nobody else allowed to connect to it. It runs by itself the first time Postgres
 * starts and can be run again at any time (a stack that already has data, a new service).
 */
function postgresInit(databases: readonly { name: string; password: string }[]): string {
  return `#!/bin/sh
# Written by 'tmn gen infra': one role and one database per service. The role owns its own
# database and may not connect to another one; the superuser stays with Postgres itself.
# Runs by itself the first time Postgres starts. After adding a service, or for a stack made
# before services had their own roles, run it again (it changes nothing that is right already):
#   docker compose -f infra/compose.yml --env-file infra/.env exec postgres sh /docker-entrypoint-initdb.d/init.sh
set -eu
# the entrypoint names the superuser on the first start; a later run by hand has only the default
superuser="\${POSTGRES_USER:-postgres}"

own_database() {
  if [ -z "$2" ]; then
    echo "init.sh: the password of the role '$1' is empty: set it in infra/.env" >&2
    exit 1
  fi
  psql -v ON_ERROR_STOP=1 --username "$superuser" --dbname postgres -v name="$1" -v password="$2" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN', :'name')
  WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'name') \\gexec
ALTER ROLE :"name" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'password';
SELECT format('CREATE DATABASE %I OWNER %I', :'name', :'name')
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'name') \\gexec
ALTER DATABASE :"name" OWNER TO :"name";
REVOKE ALL ON DATABASE :"name" FROM PUBLIC;
SQL
  # what was made in the database before the service had its own role becomes the role's
  psql -v ON_ERROR_STOP=1 --username "$superuser" --dbname "$1" -v name="$1" <<'SQL'
SELECT set_config('tmn.owner', :'name', false) \\gset
DO $$
DECLARE
  owner text := current_setting('tmn.owner');
  item record;
BEGIN
  FOR item IN SELECT nspname FROM pg_namespace
    WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'
  LOOP
    EXECUTE format('ALTER SCHEMA %I OWNER TO %I', item.nspname, owner);
  END LOOP;
  FOR item IN SELECT n.nspname, c.relname, c.relkind FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
      AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
      AND pg_get_userbyid(c.relowner) <> owner
  LOOP
    EXECUTE format('ALTER %s %I.%I OWNER TO %I',
      CASE item.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
        WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END,
      item.nspname, item.relname, owner);
  END LOOP;
END $$;
SQL
}

${databases.map((d) => `own_database ${quote(d.name)} "\${${d.password}:-}"`).join('\n')}

# the maintenance and template databases are for the superuser
psql -v ON_ERROR_STOP=1 --username "$superuser" --dbname postgres -c 'REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC'
`
}

/** `infra/mysql/init.sh`: one user and one database per service, the user with rights on its own only. */
function mysqlInit(databases: readonly { name: string; password: string }[]): string {
  return `#!/bin/sh
# Written by 'tmn gen infra': one user and one database per service. The user has rights on its
# own database only; root stays with MySQL itself. Runs by itself the first time MySQL starts;
# run it again after adding a service:
#   docker compose -f infra/compose.yml --env-file infra/.env exec mysql sh /docker-entrypoint-initdb.d/init.sh
set -eu
# the entrypoint names the superuser on the first start; a later run by hand has only the default
superuser="\${POSTGRES_USER:-postgres}"

own_database() {
  case "$2" in
    "") echo "init.sh: the password of the user '$1' is empty: set it in infra/.env" >&2; exit 1 ;;
    *[!A-Za-z0-9._~-]*) echo "init.sh: the password of the user '$1' may hold letters, digits, '.', '_', '~' and '-' only" >&2; exit 1 ;;
  esac
  MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --user=root <<SQL
CREATE DATABASE IF NOT EXISTS \\\`$1\\\`;
CREATE USER IF NOT EXISTS '$1'@'%' IDENTIFIED BY '$2';
ALTER USER '$1'@'%' IDENTIFIED BY '$2';
GRANT ALL PRIVILEGES ON \\\`$1\\\`.* TO '$1'@'%';
SQL
}

${databases.map((d) => `own_database ${quote(d.name)} "\${${d.password}:-}"`).join('\n')}
`
}

/** `infra/mongodb/init.js`: one user per service, with rights on its own database only. */
function mongoInit(databases: readonly { name: string; password: string }[]): string {
  return `// Written by 'tmn gen infra': one user per service, with rights on its own database only; the
// root user stays with MongoDB itself. Runs by itself the first time MongoDB starts.
const services = ${JSON.stringify(
    databases.map((d) => [d.name, d.password]),
    null,
    2,
  )}
for (const [name, variable] of services) {
  const pwd = process.env[variable]
  if (!pwd) throw new Error(\`init.js: \${variable} is empty: set it in infra/.env\`)
  const target = db.getSiblingDB(name)
  if (target.getUser(name)) target.updateUser(name, { pwd, roles: [{ role: 'readWrite', db: name }] })
  else target.createUser({ user: name, pwd, roles: [{ role: 'readWrite', db: name }] })
}
`
}

/** The limits every service and job of the Compose stack runs under. */
const HARDENING = [
  // what the Kubernetes output does too: no Linux capability, never a new privilege, a root
  // file system that cannot be written (only /tmp, in memory), and a ceiling on memory and processes
  '  cap_drop: [ALL]',
  '  security_opt: ["no-new-privileges:true"]',
  '  read_only: true',
  '  tmpfs: ["/tmp"]',
  '  mem_limit: ${SERVICE_MEMORY:-512m}',
  '  pids_limit: 256',
]

/**
 * The files of a production Compose stack for a workspace: `infra/compose.yml` (every service,
 * its migration job, Postgres with a role and a database per service, the broker, Redis when
 * used), `infra/service.Dockerfile`, the scripts that make the roles and `infra/.env.example`.
 * Probes use `/ready`; secrets and passwords are referenced from the environment, never written,
 * and Compose refuses to start while one is empty.
 */
export function composeFiles(workspace: Workspace, services: readonly InfraService[]): InfraFile[] {
  const names = services.map((s) => s.name)
  const postgres =
    services.some((s) => s.database === 'postgres') || workspace.broker === 'postgres'
  const mysql = services.some((s) => s.database === 'mysql')
  const mongodb = services.some((s) => s.database === 'mongodb')
  const redis = services.some((s) => s.redis)
  const nats = workspace.broker === 'nats'
  const gateway = names.includes('gateway')
  const lines: string[] = [
    `# Written by 'tmn gen infra --target compose' for ${workspace.name}. Run it again after adding`,
    '# a service. Secrets come from the environment compose runs in (infra/.env), never from here.',
    '#   docker compose -f infra/compose.yml --env-file infra/.env up --build',
    '# Every service has its own database role and password; Redis and the broker ask for theirs.',
    `name: ${workspace.name}`,
    '',
    'x-service: &service',
    '  restart: unless-stopped',
    '  stop_grace_period: 30s',
    ...HARDENING,
    '',
    'x-job: &job',
    '  restart: "no"',
    ...HARDENING,
    '',
    'services:',
  ]
  const brokerEnv = nats
    ? [`      NATS_URL: nats://services:${required('NATS_PASSWORD')}@nats:4222`]
    : [
        `      BROKER_DATABASE_URL: postgres://broker:${required('BROKER_DB_PASSWORD')}@postgres:5432/broker`,
      ]
  for (const service of services) {
    const others = services.filter((s) => s.name !== service.name)
    const env: string[] = [
      '      NODE_ENV: production',
      '      PORT: "3000"',
      `      SERVICE_NAME: ${service.name}`,
      `      SERVICE_SECRET: ${required('SERVICE_SECRET', 'openssl rand -base64 32')}`,
      ...others.map((o) => `      ${urlVariable(o.name)}: http://${o.name}:3000`),
      ...brokerEnv,
    ]
    const db = databaseName(service.name)
    const password = required(passwordVariable(service.name))
    if (service.database === 'postgres')
      env.push(`      DATABASE_URL: postgres://${db}:${password}@postgres:5432/${db}`)
    if (service.database === 'mysql')
      env.push(`      DATABASE_URL: mysql://${db}:${password}@mysql:3306/${db}`)
    if (service.database === 'mongodb')
      env.push(`      DATABASE_URL: mongodb://${db}:${password}@mongodb:27017/${db}`)
    if (service.database === 'sqlite')
      env.push(`      DATABASE_URL: file:/app/${service.path}/data/${db}.db`)
    if (service.redis)
      env.push(`      REDIS_URL: redis://:${required('REDIS_PASSWORD')}@redis:6379`)
    for (const variable of service.env)
      env.push(
        `      ${variable.name}: \${${variable.name}${variable.required ? `:?set ${variable.name}` : ':-'}}`,
      )
    const waits: string[] = []
    if (service.database === 'postgres' || (!nats && postgres))
      waits.push('      postgres:\n        condition: service_healthy')
    if (service.database === 'mysql') waits.push('      mysql:\n        condition: service_healthy')
    if (service.database === 'mongodb')
      waits.push('      mongodb:\n        condition: service_healthy')
    if (service.redis) waits.push('      redis:\n        condition: service_healthy')
    if (nats) waits.push('      nats:\n        condition: service_started')
    const build = [
      '    build:',
      '      context: ..',
      '      dockerfile: infra/service.Dockerfile',
      '      args:',
      `        SERVICE_PATH: ${service.path}`,
      // built here, never asked of a registry: the name belongs to nobody there
      `    image: ${workspace.name}/${service.name}:latest`,
      '    pull_policy: build',
    ]
    const volumes =
      service.database === 'sqlite'
        ? ['    volumes:', `      - ${service.name}-data:/app/${service.path}/data`]
        : []
    if (service.migrates) {
      lines.push(
        `  ${service.name}-migrate:`,
        '    <<: *job',
        ...build,
        '    command: ["bun", "run", "tmn", "db", "migrate"]',
        '    environment:',
        ...env,
        ...volumes,
        ...(waits.length ? ['    depends_on:', ...waits] : []),
        '',
      )
    }
    const publish = gateway ? service.name === 'gateway' : true
    lines.push(
      `  ${service.name}:`,
      '    <<: *service',
      ...build,
      '    environment:',
      ...env,
      ...(publish
        ? [
            '    ports:',
            `      - ${quote(`${service.name === 'gateway' ? 3000 : service.port}:3000`)}`,
          ]
        : []),
      ...volumes,
      '    healthcheck:',
      `      test: ["CMD", "bun", "-e", "fetch('http://localhost:3000/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]`,
      '      interval: 10s',
      '      timeout: 5s',
      '      start_period: 15s',
      '      retries: 3',
      ...(waits.length || service.migrates
        ? [
            '    depends_on:',
            ...waits,
            ...(service.migrates
              ? [
                  `      ${service.name}-migrate:\n        condition: service_completed_successfully`,
                ]
              : []),
          ]
        : []),
      '',
    )
  }
  const sqlServices = (kind: InfraService['database']) =>
    services
      .filter((s) => s.database === kind)
      .map((s) => ({ name: databaseName(s.name), password: passwordVariable(s.name) }))
  const postgresDbs = [
    ...sqlServices('postgres'),
    ...(postgres && !nats ? [{ name: 'broker', password: 'BROKER_DB_PASSWORD' }] : []),
  ]
  const passwordsOf = (dbs: readonly { password: string }[]) =>
    dbs.map((d) => `      ${d.password}: ${required(d.password)}`)
  if (postgres)
    lines.push(
      '  postgres:',
      `    image: ${IMAGES.postgres}`,
      '    restart: unless-stopped',
      '    environment:',
      // the superuser is for Postgres itself and for you: no service is given this password
      `      POSTGRES_PASSWORD: ${required('POSTGRES_PASSWORD')}`,
      ...passwordsOf(postgresDbs),
      '    volumes:',
      '      - postgres-data:/var/lib/postgresql/data',
      '      - ./postgres/init.sh:/docker-entrypoint-initdb.d/init.sh:ro',
      '    healthcheck:',
      // ready when the server answers on the network (while init.sh runs it listens on its local
      // socket only) and the roles of init.sh exist
      `      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U postgres && psql -U postgres -tAc \\"SELECT 1 FROM pg_roles WHERE rolname = '${postgresDbs.at(-1)?.name ?? 'postgres'}'\\" | grep -q 1"]`,
      '      interval: 5s',
      '      timeout: 5s',
      '      retries: 10',
      '',
    )
  if (mysql)
    lines.push(
      '  mysql:',
      `    image: ${IMAGES.mysql}`,
      '    restart: unless-stopped',
      '    environment:',
      `      MYSQL_ROOT_PASSWORD: ${required('MYSQL_ROOT_PASSWORD')}`,
      ...passwordsOf(sqlServices('mysql')),
      '    volumes:',
      '      - mysql-data:/var/lib/mysql',
      '      - ./mysql/init.sh:/docker-entrypoint-initdb.d/init.sh:ro',
      '    healthcheck:',
      '      test: ["CMD", "mysqladmin", "ping", "-h", "127.0.0.1"]',
      '      interval: 5s',
      '      timeout: 5s',
      '      retries: 20',
      '',
    )
  if (mongodb)
    lines.push(
      '  mongodb:',
      `    image: ${IMAGES.mongodb}`,
      '    restart: unless-stopped',
      '    environment:',
      '      MONGO_INITDB_ROOT_USERNAME: root',
      `      MONGO_INITDB_ROOT_PASSWORD: ${required('MONGO_ROOT_PASSWORD')}`,
      ...passwordsOf(sqlServices('mongodb')),
      '    volumes:',
      '      - mongodb-data:/data/db',
      '      - ./mongodb/init.js:/docker-entrypoint-initdb.d/init.js:ro',
      '    healthcheck:',
      `      test: ["CMD", "mongosh", "--quiet", "--eval", "db.adminCommand('ping').ok"]`,
      '      interval: 5s',
      '      timeout: 5s',
      '      retries: 20',
      '',
    )
  if (redis)
    lines.push(
      '  redis:',
      `    image: ${IMAGES.redis}`,
      '    restart: unless-stopped',
      `    command: ["redis-server", "--requirepass", "${required('REDIS_PASSWORD')}"]`,
      '    environment:',
      // for the health check below only (redis-cli reads it)
      `      REDISCLI_AUTH: ${required('REDIS_PASSWORD')}`,
      '    healthcheck:',
      '      test: ["CMD-SHELL", "redis-cli ping | grep -q PONG"]',
      '      interval: 5s',
      '      timeout: 5s',
      '      retries: 10',
      '',
    )
  if (nats)
    lines.push(
      '  nats:',
      `    image: ${IMAGES.nats}`,
      '    restart: unless-stopped',
      // one user for the services; for a user per service with its own subjects, mount a
      // configuration made from 'tmn contracts permissions' instead of --user and --pass
      `    command: ["-js", "-sd", "/data", "--user", "services", "--pass", "${required('NATS_PASSWORD')}"]`,
      '    volumes:',
      '      - nats-data:/data',
      '',
    )
  const volumes = [
    ...(postgres ? ['postgres-data'] : []),
    ...(mysql ? ['mysql-data'] : []),
    ...(mongodb ? ['mongodb-data'] : []),
    ...(nats ? ['nats-data'] : []),
    ...services.filter((s) => s.database === 'sqlite').map((s) => `${s.name}-data`),
  ]
  if (volumes.length) lines.push('volumes:', ...volumes.map((v) => `  ${v}: {}`))

  const files: InfraFile[] = [
    { path: 'infra/compose.yml', content: `${lines.join('\n').replace(/\n+$/, '')}\n` },
    ...imageFiles(services.map((s) => s.path)),
  ]
  if (postgres)
    files.push({
      path: 'infra/postgres/init.sh',
      content: postgresInit(postgresDbs),
      executable: true,
    })
  if (mysql)
    files.push({
      path: 'infra/mysql/init.sh',
      content: mysqlInit(sqlServices('mysql')),
      executable: true,
    })
  if (mongodb)
    files.push({ path: 'infra/mongodb/init.js', content: mongoInit(sqlServices('mongodb')) })
  const secrets = [
    '# The values infra/compose.yml reads. Copy to infra/.env and fill in; never commit infra/.env.',
    '# Compose refuses to start while a value it needs is empty.',
    '# One secret for calls and messages between services, 32 characters or more: openssl rand -base64 32',
    'SERVICE_SECRET=',
    '# Passwords are put into addresses (postgres://name:password@...): letters and digits only,',
    '# a different one on every line: openssl rand -hex 24',
    ...(postgres
      ? [
          '# the Postgres superuser: for Postgres itself and for you, no service gets it',
          'POSTGRES_PASSWORD=',
        ]
      : []),
    ...(mysql
      ? [
          '# the MySQL root user: for MySQL itself and for you, no service gets it',
          'MYSQL_ROOT_PASSWORD=',
        ]
      : []),
    ...(mongodb
      ? [
          '# the MongoDB root user: for MongoDB itself and for you, no service gets it',
          'MONGO_ROOT_PASSWORD=',
        ]
      : []),
    ...[...postgresDbs, ...sqlServices('mysql'), ...sqlServices('mongodb')].flatMap((d) => [
      `# the database role of ${d.name}: it reaches its own database only`,
      `${d.password}=`,
    ]),
    ...(redis ? ['# Redis asks every client for it', 'REDIS_PASSWORD='] : []),
    ...(nats ? ["# the broker asks every client for it (user 'services')", 'NATS_PASSWORD='] : []),
    '# optional: the memory ceiling of each service (default 512m)',
    '# SERVICE_MEMORY=512m',
  ]
  const seen = new Set<string>()
  for (const service of services)
    for (const variable of service.env) {
      if (seen.has(variable.name)) continue
      seen.add(variable.name)
      const users = services.filter((s) => s.env.some((v) => v.name === variable.name))
      secrets.push(
        `# ${users.map((s) => s.name).join(', ')}${variable.required ? ' (required)' : ''}${variable.secret ? ', secret' : ''}`,
        `${variable.name}=`,
      )
    }
  files.push({ path: 'infra/.env.example', content: `${secrets.join('\n')}\n` })
  return files
}
