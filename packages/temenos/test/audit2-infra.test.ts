import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { helmFiles } from '../src/cli/helm'
import {
  composeFiles,
  dockerfile,
  IMAGE_IGNORES,
  IMAGES,
  type InfraService,
  ignoreLines,
  imageFiles,
  readInfraService,
  secretName,
} from '../src/cli/infra'
import { kubernetesFiles, PRIVATE_RANGES } from '../src/cli/k8s'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary YAML
type Json = any

const service = (name: string, extra: Partial<InfraService> = {}): InfraService => ({
  name,
  path: `services/${name}`,
  port: 3001,
  database: 'postgres',
  migrates: true,
  redis: false,
  env: [],
  ...extra,
})
const fileOf = (files: { path: string; content: string }[], path: string) => {
  const found = files.find((f) => f.path === path)
  if (!found) throw new Error(`no ${path} in ${files.map((f) => f.path).join(', ')}`)
  return found.content
}
const docs = (text: string) =>
  text
    .split(/^---$/m)
    .map((d) => Bun.YAML.parse(d) as Json)
    .filter(Boolean)

let root: string
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'tmn-infra-'))
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

function folder(name: string, example: string, dependencies: Record<string, string> = {}) {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, dependencies }))
  writeFileSync(join(dir, '.env.example'), example)
  return { path: name, port: 3000 }
}

describe('what an image build may read', () => {
  const lines = ignoreLines()

  it('leaves out keys, sign-ins, state and database files at any depth', () => {
    for (const pattern of [
      '.npmrc',
      '*.pem',
      '*.key',
      '*.p12',
      '*.pfx',
      'id_rsa*',
      'id_ed25519*',
      '*.tfstate',
      '*.tfstate.*',
      '.terraform',
      'auth.conf',
      '*credentials*.json',
      'service-account*.json',
      '.aws',
      '.azure',
      '.gcloud',
      'dump.rdb',
      '*.db',
      '*.sqlite*',
      '.git',
      '.env',
      '.env.*',
    ])
      expect(lines).toContain(`**/${pattern}`)
    expect(lines).toContain('infra')
    expect(lines).toContain('!**/.env.example')
    // the exception comes after the rule it is an exception to
    expect(lines.indexOf('!**/.env.example')).toBeGreaterThan(lines.indexOf('**/.env.*'))
  })

  it('is the same list for a system and for the Dockerfile of a single app', () => {
    const system = fileOf(imageFiles(['services/catalog']), 'infra/service.Dockerfile.dockerignore')
    const single = readFileSync(
      join(import.meta.dir, '../templates/new/base/_dockerignore'),
      'utf8',
    ).split('\n')
    for (const pattern of IMAGE_IGNORES) {
      expect(system).toContain(`**/${pattern}\n`)
      expect(single).toContain(`**/${pattern}`)
    }
    expect(single).toContain('infra')
  })

  it('keeps only the one service in a service image, and takes .npmrc as a build secret', () => {
    const text = dockerfile(['services/catalog', 'services/loans'])
    expect(text).toContain('for other in services/catalog services/loans; do')
    expect(text).toContain('rm -rf "/app/$other"')
    expect(text).toContain('--mount=type=secret,id=npmrc,target=/root/.npmrc bun install')
    expect(text).toContain(`FROM ${IMAGES.bun} AS base`)
    // a path that is not a plain folder never reaches the shell line
    expect(dockerfile(['services/catalog', 'x; touch y'])).not.toContain('touch')
    const single = readFileSync(join(import.meta.dir, '../templates/new/base/Dockerfile'), 'utf8')
    expect(single.match(/--mount=type=secret,id=npmrc/g)?.length).toBe(2)
    expect(single).not.toMatch(/^COPY .*\.npmrc/m)
  })

  it('names every base image by an exact version', () => {
    for (const image of Object.values(IMAGES)) expect(image).toMatch(/:\d+\.\d+(\.\d+)?(-[a-z]+)?$/)
  })
})

describe('the production Compose stack', () => {
  const workspace = { name: 'library', broker: 'nats', services: {} } as Json
  const services = [
    service('catalog', { redis: true }),
    service('user'),
    service('loan-desk', { database: 'mysql' }),
    service('notes', { database: 'mongodb', migrates: false }),
    service('gateway', { database: 'none', migrates: false }),
  ]
  const files = composeFiles(workspace, services)
  const compose = Bun.YAML.parse(fileOf(files, 'infra/compose.yml')) as Json
  const text = fileOf(files, 'infra/compose.yml')

  it('gives each service its own database role, never the superuser', () => {
    expect(compose.services.catalog.environment.DATABASE_URL).toBe(
      'postgres://catalog:${CATALOG_DB_PASSWORD:?set CATALOG_DB_PASSWORD}@postgres:5432/catalog',
    )
    expect(compose.services['catalog-migrate'].environment.DATABASE_URL).toBe(
      compose.services.catalog.environment.DATABASE_URL,
    )
    expect(compose.services['loan-desk'].environment.DATABASE_URL).toBe(
      'mysql://loan_desk:${LOAN_DESK_DB_PASSWORD:?set LOAN_DESK_DB_PASSWORD}@mysql:3306/loan_desk',
    )
    expect(compose.services.notes.environment.DATABASE_URL).toStartWith(
      'mongodb://notes:${NOTES_DB_PASSWORD:?',
    )
    for (const [name, entry] of Object.entries<Json>(compose.services)) {
      const env = JSON.stringify(entry.environment ?? {})
      if (['postgres', 'mysql', 'mongodb'].includes(name)) continue
      expect(env).not.toContain('POSTGRES_PASSWORD')
      expect(env).not.toContain('MYSQL_ROOT_PASSWORD')
      expect(env).not.toContain('MONGO_ROOT_PASSWORD')
      expect(env).not.toMatch(/:\/\/(postgres|root):/)
    }
  })

  it('makes the roles in a script that can run again, with names quoted', () => {
    const init = fileOf(files, 'infra/postgres/init.sh')
    expect(init).toContain('own_database "catalog" "${CATALOG_DB_PASSWORD:-}"')
    // a service named like an SQL word is a role and a database like any other
    expect(init).toContain('own_database "user" "${USER_DB_PASSWORD:-}"')
    expect(init).toContain("format('CREATE ROLE %I LOGIN', :'name')")
    expect(init).toContain("format('CREATE DATABASE %I OWNER %I', :'name', :'name')")
    expect(init).toContain('NOSUPERUSER')
    expect(init).toContain('REVOKE ALL ON DATABASE :"name" FROM PUBLIC')
    expect(init).not.toMatch(/CREATE DATABASE [a-z]/)
    expect(init).toContain('REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC')
    // a run by hand has no POSTGRES_USER in its environment: the default superuser is used
    expect(init).toContain('superuser="${POSTGRES_USER:-postgres}"')
    expect(init).not.toContain('"$POSTGRES_USER"')
    // Postgres counts as ready when it answers on the network, which is after the script has run
    expect(compose.services.postgres.healthcheck.test[1]).toContain('pg_isready -h 127.0.0.1')
    expect(files.find((f) => f.path === 'infra/postgres/init.sh')?.executable).toBe(true)
    expect(compose.services.postgres.volumes).toContain(
      './postgres/init.sh:/docker-entrypoint-initdb.d/init.sh:ro',
    )
    expect(fileOf(files, 'infra/mysql/init.sh')).toContain(
      'own_database "loan_desk" "${LOAN_DESK_DB_PASSWORD:-}"',
    )
    expect(fileOf(files, 'infra/mongodb/init.js')).toContain('"NOTES_DB_PASSWORD"')
  })

  it('asks for a password on Redis and the broker, and refuses to start without one', () => {
    expect(compose.services.redis.command).toEqual([
      'redis-server',
      '--requirepass',
      '${REDIS_PASSWORD:?set REDIS_PASSWORD}',
    ])
    expect(compose.services.catalog.environment.REDIS_URL).toBe(
      'redis://:${REDIS_PASSWORD:?set REDIS_PASSWORD}@redis:6379',
    )
    expect(compose.services.user.environment.REDIS_URL).toBeUndefined()
    expect(compose.services.nats.command).toContain('--pass')
    expect(compose.services.nats.command).toContain('${NATS_PASSWORD:?set NATS_PASSWORD}')
    expect(compose.services.gateway.environment.NATS_URL).toBe(
      'nats://services:${NATS_PASSWORD:?set NATS_PASSWORD}@nats:4222',
    )
    expect(compose.services.mongodb.environment.MONGO_INITDB_ROOT_PASSWORD).toStartWith(
      '${MONGO_ROOT_PASSWORD:?',
    )
    // every password is a required reference: no value and no default is written
    expect(text).not.toMatch(/PASSWORD:-/)
    const example = fileOf(files, 'infra/.env.example')
    for (const name of [
      'POSTGRES_PASSWORD',
      'CATALOG_DB_PASSWORD',
      'USER_DB_PASSWORD',
      'LOAN_DESK_DB_PASSWORD',
      'NOTES_DB_PASSWORD',
      'MYSQL_ROOT_PASSWORD',
      'MONGO_ROOT_PASSWORD',
      'REDIS_PASSWORD',
      'NATS_PASSWORD',
    ])
      expect(example).toContain(`\n${name}=\n`)
  })

  it('gives the broker database its own role when the broker is Postgres', () => {
    const made = composeFiles({ name: 'library', services: {} } as Json, [service('catalog')])
    const yaml = Bun.YAML.parse(fileOf(made, 'infra/compose.yml')) as Json
    expect(yaml.services.catalog.environment.BROKER_DATABASE_URL).toBe(
      'postgres://broker:${BROKER_DB_PASSWORD:?set BROKER_DB_PASSWORD}@postgres:5432/broker',
    )
    expect(fileOf(made, 'infra/postgres/init.sh')).toContain('own_database "broker"')
  })

  it('runs services and migration jobs under the same limits', () => {
    for (const name of ['catalog', 'catalog-migrate', 'gateway']) {
      const entry = compose.services[name]
      expect(entry.cap_drop).toEqual(['ALL'])
      expect(entry.security_opt).toEqual(['no-new-privileges:true'])
      expect(entry.read_only).toBe(true)
      expect(entry.tmpfs).toEqual(['/tmp'])
      expect(entry.pids_limit).toBe(256)
      expect(entry.mem_limit).toBe('${SERVICE_MEMORY:-512m}')
      // built here, never asked of a registry
      expect(entry.pull_policy).toBe('build')
    }
    expect(compose.services['catalog-migrate'].restart).toBe('no')
    for (const store of ['postgres', 'mysql', 'mongodb', 'redis', 'nats'])
      expect(compose.services[store].image).toMatch(/:\d+\.\d+(\.\d+)?$/)
  })
})

describe('which variables are secrets', () => {
  it('knows a credential by the parts of its name', () => {
    for (const name of [
      'DB_PASS',
      'DB_PWD',
      'PGPASSWORD_2',
      'ENCRYPTION_KEYS',
      'SIGNING_KEY_1',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'BASIC_AUTH',
      'ADMIN_AUTH',
      'SLACK_WEBHOOK',
      'STRIPE_WEBHOOK_SIGNING',
      'SESSION_SALT',
      'TLS_CERT',
      'SENTRY_DSN',
      'GITHUB_PAT',
      'SSH_PASSPHRASE',
      'CONNECTION_STRING',
      'JWT_SECRET',
      'API_TOKEN',
      'PRIVATE_KEY',
      'stripe_secret_lower',
      'GCP_CREDENTIALS',
    ])
      expect([name, secretName(name)]).toEqual([name, true])
    for (const name of ['LOG_LEVEL', 'PORT', 'MAIL_FROM', 'KEYBOARD_LAYOUT', 'AUTHOR', 'PASSAGE'])
      expect([name, secretName(name)]).toEqual([name, false])
  })

  it('keeps every *_URL: with a password in it a secret, a public address a setting', async () => {
    const at = folder(
      'mail-app',
      [
        'DATABASE_URL=postgres://localhost/app',
        'SMTP_URL=smtp://user:pass@localhost:1025',
        'AMQP_URL=',
        'BETTER_AUTH_URL=http://localhost:3000',
        'DOCS_SITE_URL=https://docs.library.example',
        'LOANS_URL=http://localhost:3002',
        'MAIL_FROM=desk@library.example',
        'DB_PASS=',
        'SLACK_WEBHOOK_URL=https://hooks.example/services/T000',
      ].join('\n'),
    )
    const read = await readInfraService(root, 'mail-app', at, undefined, ['mail-app', 'loans'])
    const env = Object.fromEntries(read.env.map((v) => [v.name, v.secret]))
    expect(env).toEqual({
      AMQP_URL: true,
      BETTER_AUTH_URL: false,
      DB_PASS: true,
      DOCS_SITE_URL: false,
      MAIL_FROM: false,
      SLACK_WEBHOOK_URL: true,
      SMTP_URL: true,
    })
    // only the address of another service of the system is left to the generated files
    expect(env.LOANS_URL).toBeUndefined()
    // told apart by nothing but caution: named, so `tmn gen infra` can say so
    expect(read.guessed).toEqual(['AMQP_URL'])
  })

  it('keeps what the env schema declares, and its word on what is secret', async () => {
    const at = folder('schema-app', 'SMTP_URL=\n')
    const read = await readInfraService(root, 'schema-app', at, [
      { name: 'SMTP_URL', required: true, secret: false },
      { name: 'BETTER_AUTH_URL', required: false, secret: false },
      { name: 'SEARCH_URL', required: false, secret: true },
      { name: 'DATABASE_URL', required: true, secret: true },
    ])
    expect(read.env).toEqual([
      { name: 'BETTER_AUTH_URL', required: false, secret: false },
      { name: 'SEARCH_URL', required: false, secret: true },
      { name: 'SMTP_URL', required: true, secret: true },
    ])
    // a single app has no other service: a variable that only looks like an address is kept
    const single = await readInfraService(root, 'schema-app', at, [
      { name: 'PAYMENTS_URL', required: true, secret: false },
    ])
    expect(single.env.map((v) => v.name)).toContain('PAYMENTS_URL')
    const k8s = kubernetesFiles({ name: 'schema-app', kind: 'app' }, [read])
    const example = fileOf(k8s, 'infra/k8s/secrets/schema-app.env.example')
    expect(example).toContain('SMTP_URL=')
    expect(example).toContain('SEARCH_URL=')
    const compose = fileOf(
      composeFiles({ name: 'library', broker: 'nats', services: {} } as Json, [read]),
      'infra/compose.yml',
    )
    expect(compose).toContain('SMTP_URL: ${SMTP_URL:?set SMTP_URL}')
  })
})

describe('the Kubernetes output', () => {
  const target = { name: 'library', kind: 'system', broker: 'nats' } as const
  const services = [
    service('catalog', { redis: true }),
    service('loans', { database: 'none', migrates: false }),
    service('gateway', { database: 'none', migrates: false }),
  ]
  const files = kubernetesFiles(target, services)

  it('names images so that no public registry is asked by accident', () => {
    const all = docs(fileOf(files, 'infra/k8s/base/catalog.yaml'))
    const deployment = all.find((d) => d.kind === 'Deployment')
    const container = deployment.spec.template.spec.containers[0]
    expect(container.image).toBe('registry.invalid/library/catalog')
    expect(container.imagePullPolicy).toBe('IfNotPresent')
    const job = all.find((d) => d.kind === 'Job')
    expect(job.spec.template.spec.containers[0].image).toBe('registry.invalid/library/catalog')
    expect(fileOf(files, 'infra/k8s/deploy.sh')).toContain(
      '- name: registry.invalid/library/catalog\n    newName: $registry/catalog',
    )
  })

  it('lets nothing in or out of the namespace that a policy does not allow', () => {
    const policies = docs(
      fileOf(files, 'infra/k8s/components/network-isolation/network-isolation.yaml'),
    )
    const named = (name: string) => policies.find((p) => p.metadata.name === name)
    expect(named('default-deny').spec).toEqual({
      podSelector: {},
      policyTypes: ['Ingress', 'Egress'],
    })
    const internal = named('library-internal').spec
    expect(internal.podSelector.matchLabels).toEqual({ 'app.kubernetes.io/part-of': 'library' })
    expect(internal.egress[0].ports).toEqual([
      { port: 53, protocol: 'UDP' },
      { port: 53, protocol: 'TCP' },
    ])
    expect(internal.egress[1]).toEqual({
      to: [{ podSelector: { matchLabels: { 'app.kubernetes.io/part-of': 'library' } } }],
      ports: [{ port: 3000, protocol: 'TCP' }],
    })
    // catalog: Postgres, Redis and the broker by port, never a link-local address; and public addresses
    const catalog = named('catalog-egress').spec
    expect(catalog.podSelector.matchLabels).toEqual({ 'app.kubernetes.io/name': 'catalog' })
    expect(catalog.egress[0].ports.map((p: Json) => p.port)).toEqual([4222, 5432, 6379])
    expect(catalog.egress[0].to[0].ipBlock.except).toEqual(['169.254.0.0/16'])
    expect(catalog.egress[1].to).toEqual([
      { ipBlock: { cidr: '0.0.0.0/0', except: [...PRIVATE_RANGES] } },
    ])
    expect(PRIVATE_RANGES).toContain('169.254.0.0/16')
    expect(PRIVATE_RANGES).toContain('10.0.0.0/8')
    // the gateway: the services and the broker, nothing outside
    const gateway = named('gateway-egress').spec
    expect(gateway.egress).toHaveLength(1)
    expect(gateway.egress[0].ports.map((p: Json) => p.port)).toEqual([4222])
    const overlay = fileOf(files, 'infra/k8s/production/kustomization.yaml')
    expect(overlay).toContain('- ../components/network-isolation')
  })

  it('writes the same isolation into the Helm chart, with a switch', () => {
    const helm = helmFiles(target, services)
    const values = Bun.YAML.parse(fileOf(helm, 'infra/helm/library/values.yaml')) as Json
    expect(values.networkPolicy.isolation).toEqual({
      enabled: true,
      internet: true,
      privateRanges: [...PRIVATE_RANGES],
      extraEgress: [],
    })
    expect(values.services.catalog.egressPorts).toEqual([4222, 5432, 6379])
    expect(values.services.catalog.internet).toBe(true)
    expect(values.services.gateway.internet).toBe(false)
    const template = fileOf(helm, 'infra/helm/library/templates/network-policies.yaml')
    expect(template).toContain('name: {{ .Chart.Name }}-default-deny')
    expect(template).toContain('policyTypes: [Ingress, Egress]')
    expect(template).toContain('name: {{ $name }}-egress')
    expect(template).toContain('except: [169.254.0.0/16]')
    // every block that opens is closed
    const opens = template.match(/\{\{-? ?(if|range|with) /g)?.length ?? 0
    const closes = template.match(/\{\{-? ?end ?-?\}\}/g)?.length ?? 0
    expect(opens).toBe(closes)
  })
})

describe('what git never takes', () => {
  it('ignores local env files and secrets of the deploy, and keeps the examples', async () => {
    const { systemFiles } = await import('../src/cli/commands/system')
    const system = fileOf(systemFiles('library'), '.gitignore').split('\n')
    const single = readFileSync(
      join(import.meta.dir, '../templates/new/base/_gitignore'),
      'utf8',
    ).split('\n')
    for (const lines of [system, single]) {
      for (const line of [
        '.env',
        '.env.*',
        '!.env.example',
        'infra/**/.env*',
        '!infra/**/.env.example',
        'infra/*/secrets/*',
        '!infra/*/secrets/*.env.example',
        'dump.rdb',
      ])
        expect(lines).toContain(line)
      expect(lines.indexOf('!.env.example')).toBeGreaterThan(lines.indexOf('.env.*'))
    }
  })
})
