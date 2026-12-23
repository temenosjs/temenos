import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { urlVariable } from '../services/names'
import type { Workspace } from '../workspace/index'

/**
 * Names that hold a credential, for a variable only `.env.example` tells of (the app could not be
 * loaded, so its schema did not say `secret`): it then goes in the Secret, never in a ConfigMap.
 */
const SECRET_NAME =
  /(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|CREDENTIAL|API_?KEY|_KEY$|_DSN$|DATABASE_URL$|REDIS_URL$|_URI$)/i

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
  for (const variable of declared ?? []) env.set(variable.name, variable)
  for (const key of example.keys())
    if (!env.has(key)) env.set(key, { name: key, required: false, secret: SECRET_NAME.test(key) })
  return {
    name,
    path: service.path,
    port: service.port,
    database,
    migrates,
    redis: env.has('REDIS_URL'),
    env: [...env.values()]
      .filter((v) => !GENERATED.has(v.name) && !/^[A-Z0-9_]+_URL$/.test(v.name))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }
}

const quote = (value: string) => JSON.stringify(value)

/** The image every service is built from: the whole workspace, then the one service. */
export function dockerfile(): string {
  return `# syntax=docker/dockerfile:1
# Written by 'tmn gen infra': one image per service, built from the workspace root so the
# service gets the shared packages (contracts) and the one lockfile.
#   docker build -f infra/service.Dockerfile --build-arg SERVICE_PATH=services/catalog -t catalog .
FROM oven/bun:1.5-slim AS base
WORKDIR /app

FROM base AS build
ARG SERVICE_PATH
COPY . .
RUN bun install --frozen-lockfile
WORKDIR /app/\${SERVICE_PATH}
RUN bun run tmn build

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
export function imageFiles(): InfraFile[] {
  return [
    { path: 'infra/service.Dockerfile', content: dockerfile() },
    {
      path: 'infra/service.Dockerfile.dockerignore',
      content:
        "# Written by 'tmn gen infra': what the service images never take from the workspace.\n**/node_modules\n**/dist\n**/.env\n**/.env.*\n!**/.env.example\n**/*.db\n**/infra/*/secrets\n.git\n",
    },
  ]
}

/** `services/catalog` → `catalog` as a database name. */
const databaseName = (service: string) => service.replaceAll('-', '_')

/**
 * The files of a production Compose stack for a workspace: `infra/compose.yml` (every service,
 * its migration job, Postgres with a database per service, the broker, Redis when used),
 * `infra/service.Dockerfile`, `infra/postgres/init.sql` and `infra/.env.example`. Probes use
 * `/ready`; secrets are referenced from the environment, never written.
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
    `name: ${workspace.name}`,
    '',
    'x-service: &service',
    '  restart: unless-stopped',
    '  stop_grace_period: 30s',
    // what the Kubernetes output does too: a service needs no Linux capability and never gains one
    '  cap_drop: [ALL]',
    '  security_opt: ["no-new-privileges:true"]',
    '',
    'services:',
  ]
  const brokerEnv = nats
    ? ['      NATS_URL: nats://nats:4222']
    : [
        '      BROKER_DATABASE_URL: postgres://postgres:${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD}@postgres:5432/broker',
      ]
  for (const service of services) {
    const others = services.filter((s) => s.name !== service.name)
    const env: string[] = [
      '      NODE_ENV: production',
      '      PORT: "3000"',
      `      SERVICE_NAME: ${service.name}`,
      '      SERVICE_SECRET: ${SERVICE_SECRET:?set SERVICE_SECRET (openssl rand -base64 32)}',
      ...others.map((o) => `      ${urlVariable(o.name)}: http://${o.name}:3000`),
      ...brokerEnv,
    ]
    const db = databaseName(service.name)
    if (service.database === 'postgres')
      env.push(
        `      DATABASE_URL: postgres://postgres:\${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD}@postgres:5432/${db}`,
      )
    if (service.database === 'mysql')
      env.push(
        `      DATABASE_URL: mysql://root:\${MYSQL_ROOT_PASSWORD:?set MYSQL_ROOT_PASSWORD}@mysql:3306/${db}`,
      )
    if (service.database === 'mongodb')
      env.push(`      DATABASE_URL: mongodb://mongodb:27017/${db}`)
    if (service.database === 'sqlite')
      env.push(`      DATABASE_URL: file:/app/${service.path}/data/${db}.db`)
    if (service.redis) env.push('      REDIS_URL: redis://redis:6379')
    for (const variable of service.env)
      env.push(
        `      ${variable.name}: \${${variable.name}${variable.required ? `:?set ${variable.name}` : ':-'}}`,
      )
    const waits: string[] = []
    if (service.database === 'postgres' || (!nats && postgres))
      waits.push('      postgres:\n        condition: service_healthy')
    if (service.database === 'mysql') waits.push('      mysql:\n        condition: service_healthy')
    if (service.database === 'mongodb')
      waits.push('      mongodb:\n        condition: service_started')
    if (service.redis) waits.push('      redis:\n        condition: service_healthy')
    if (nats) waits.push('      nats:\n        condition: service_started')
    const build = [
      '    build:',
      '      context: ..',
      '      dockerfile: infra/service.Dockerfile',
      '      args:',
      `        SERVICE_PATH: ${service.path}`,
      `    image: ${workspace.name}/${service.name}:latest`,
    ]
    const volumes =
      service.database === 'sqlite'
        ? ['    volumes:', `      - ${service.name}-data:/app/${service.path}/data`]
        : []
    if (service.migrates) {
      lines.push(
        `  ${service.name}-migrate:`,
        ...build,
        '    command: ["bun", "run", "tmn", "db", "migrate"]',
        '    restart: "no"',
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
  if (postgres)
    lines.push(
      '  postgres:',
      '    image: postgres:17',
      '    restart: unless-stopped',
      '    environment:',
      '      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD}',
      '    volumes:',
      '      - postgres-data:/var/lib/postgresql/data',
      '      - ./postgres/init.sql:/docker-entrypoint-initdb.d/init.sql:ro',
      '    healthcheck:',
      '      test: ["CMD", "pg_isready", "-U", "postgres"]',
      '      interval: 5s',
      '      timeout: 5s',
      '      retries: 10',
      '',
    )
  if (mysql)
    lines.push(
      '  mysql:',
      '    image: mysql:8.4',
      '    restart: unless-stopped',
      '    environment:',
      '      MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD:?set MYSQL_ROOT_PASSWORD}',
      '    volumes:',
      '      - mysql-data:/var/lib/mysql',
      '      - ./mysql/init.sql:/docker-entrypoint-initdb.d/init.sql:ro',
      '    healthcheck:',
      '      test: ["CMD", "mysqladmin", "ping", "-h", "localhost"]',
      '      interval: 5s',
      '      timeout: 5s',
      '      retries: 20',
      '',
    )
  if (mongodb)
    lines.push(
      '  mongodb:',
      '    image: mongo:8',
      '    restart: unless-stopped',
      '    volumes:',
      '      - mongodb-data:/data/db',
      '',
    )
  if (redis)
    lines.push(
      '  redis:',
      '    image: redis:7',
      '    restart: unless-stopped',
      '    healthcheck:',
      '      test: ["CMD", "redis-cli", "ping"]',
      '      interval: 5s',
      '      timeout: 5s',
      '      retries: 10',
      '',
    )
  if (nats)
    lines.push(
      '  nats:',
      '    image: nats:2',
      '    restart: unless-stopped',
      // the users of 'tmn contracts permissions' go in nats/auth.conf when you add them
      '    command: ["-js", "-sd", "/data"]',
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
    ...imageFiles(),
  ]
  if (postgres) {
    const dbs = [
      ...services.filter((s) => s.database === 'postgres').map((s) => databaseName(s.name)),
      ...(!nats ? ['broker'] : []),
    ]
    files.push({
      path: 'infra/postgres/init.sql',
      content: `-- Written by 'tmn gen infra': one database per service, made the first time Postgres starts.\n${dbs.map((d) => `CREATE DATABASE ${d};`).join('\n')}\n`,
    })
  }
  if (mysql)
    files.push({
      path: 'infra/mysql/init.sql',
      content: `-- Written by 'tmn gen infra': one database per service.\n${services
        .filter((s) => s.database === 'mysql')
        .map((s) => `CREATE DATABASE IF NOT EXISTS ${databaseName(s.name)};`)
        .join('\n')}\n`,
    })
  const secrets = [
    '# The values infra/compose.yml reads. Copy to infra/.env and fill in; never commit infra/.env.',
    '# One secret for calls and messages between services, 32 characters or more: openssl rand -base64 32',
    'SERVICE_SECRET=',
    ...(postgres ? ['POSTGRES_PASSWORD='] : []),
    ...(mysql ? ['MYSQL_ROOT_PASSWORD='] : []),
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
