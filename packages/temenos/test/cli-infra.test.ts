// MICROSERVICES §13 / M7: tmn gen infra (compose and k8s) and tmn build --all on a generated system.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GENERATED, linkToRepo, read, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON and YAML
type Json = any
const BARE = ['--database', 'none', '--auth', 'none', '--queue', 'none', '--yes']
const json = async (cwd: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd })).out) as Json

let system: string

beforeAll(async () => {
  await mkdir(GENERATED, { recursive: true })
  await rm(join(GENERATED, 'infra-system'), { recursive: true, force: true })
  expect((await json(GENERATED, 'new', 'system', 'infra-system', '--no-git')).ok).toBe(true)
  system = join(GENERATED, 'infra-system')
  const made = [
    await json(
      system,
      'gen',
      'service',
      'catalog',
      '--database',
      'postgres',
      '--auth',
      'none',
      '--queue',
      'none',
      '--yes',
    ),
    await json(
      system,
      'gen',
      'service',
      'loans',
      '--database',
      'sqlite',
      '--auth',
      'none',
      '--queue',
      'none',
      '--yes',
    ),
    await json(system, 'gen', 'service', 'gateway', ...BARE),
  ]
  for (const r of made) expect(r.ok).toBe(true)
  for (const name of ['catalog', 'loans', 'gateway'])
    await linkToRepo(join(system, 'services', name))
}, 120_000)
afterAll(async () => {
  await rm(join(GENERATED, 'infra-system'), { recursive: true, force: true })
})

describe('tmn gen infra --target compose', () => {
  it('writes a compose stack: every service, its migrations, one database each, the broker', async () => {
    const r = await json(system, 'gen', 'infra', '--target', 'compose')
    expect(r.ok).toBe(true)
    expect(r.data.created).toEqual([
      'infra/compose.yml',
      'infra/service.Dockerfile',
      'infra/service.Dockerfile.dockerignore',
      'infra/postgres/init.sql',
      'infra/.env.example',
    ])
    const byName = Object.fromEntries(r.data.services.map((s: Json) => [s.name, s]))
    expect(byName.catalog).toMatchObject({ database: 'postgres', migrates: true })
    expect(byName.loans).toMatchObject({ database: 'sqlite', migrates: true })
    expect(byName.gateway).toMatchObject({ database: 'none', migrates: false })

    const compose = Bun.YAML.parse(await read(system, 'infra/compose.yml')) as Json
    expect(Object.keys(compose.services).sort()).toEqual([
      'catalog',
      'catalog-migrate',
      'gateway',
      'loans',
      'loans-migrate',
      'postgres',
    ])
    const catalog = compose.services.catalog
    expect(catalog.build).toEqual({
      context: '..',
      dockerfile: 'infra/service.Dockerfile',
      args: { SERVICE_PATH: 'services/catalog' },
    })
    expect(catalog.environment).toMatchObject({
      NODE_ENV: 'production',
      PORT: '3000',
      SERVICE_NAME: 'catalog',
      LOANS_URL: 'http://loans:3000',
      GATEWAY_URL: 'http://gateway:3000',
    })
    // secrets are references, never values
    expect(catalog.environment.SERVICE_SECRET).toStartWith('${SERVICE_SECRET:?')
    expect(catalog.environment.DATABASE_URL).toContain('@postgres:5432/catalog')
    expect(catalog.environment.BROKER_DATABASE_URL).toContain('@postgres:5432/broker')
    expect(catalog.depends_on['catalog-migrate']).toEqual({
      condition: 'service_completed_successfully',
    })
    expect(catalog.depends_on.postgres).toEqual({ condition: 'service_healthy' })
    expect(catalog.healthcheck.test.join(' ')).toContain('/ready')
    expect(compose.services['catalog-migrate'].command).toEqual([
      'bun',
      'run',
      'tmn',
      'db',
      'migrate',
    ])
    // only the gateway is published when there is one
    expect(catalog.ports).toBeUndefined()
    expect(compose.services.gateway.ports).toEqual(['3000:3000'])
    // SQLite keeps its file on a volume the migration job shares
    expect(compose.services.loans.volumes).toEqual(['loans-data:/app/services/loans/data'])
    expect(compose.services['loans-migrate'].volumes).toEqual(compose.services.loans.volumes)
    expect(compose.services.loans.environment.DATABASE_URL).toBe(
      'file:/app/services/loans/data/loans.db',
    )
    expect(await read(system, 'infra/postgres/init.sql')).toContain('CREATE DATABASE catalog;')
    expect(await read(system, 'infra/postgres/init.sql')).toContain('CREATE DATABASE broker;')
    const env = await read(system, 'infra/.env.example')
    expect(env).toContain('SERVICE_SECRET=')
    expect(env).toContain('POSTGRES_PASSWORD=')
  }, 60_000)

  it('writes its own files again, and never replaces one you wrote', async () => {
    await writeFile(join(system, 'infra/service.Dockerfile'), 'FROM scratch\n')
    const again = await json(system, 'gen', 'infra')
    expect(again.data.created).toEqual([])
    expect(again.data.skipped).toEqual(['infra/service.Dockerfile'])
    expect(await read(system, 'infra/service.Dockerfile')).toBe('FROM scratch\n')
    const forced = await json(system, 'gen', 'infra', '--force')
    expect(forced.data.changed).toEqual(['infra/service.Dockerfile'])
  }, 60_000)

  it('refuses an unknown target, and needs a workspace or an app', async () => {
    expect((await json(system, 'gen', 'infra', '--target', 'nomad')).error.code).toBe('USAGE')
    const outside = join(GENERATED, 'no-system-infra')
    await mkdir(outside, { recursive: true })
    expect((await json(outside, 'gen', 'infra')).error.code).toBe('NO_WORKSPACE')
  })
})

const docs = (text: string) =>
  text
    .split(/^---$/m)
    .map((d) => Bun.YAML.parse(d) as Json)
    .filter(Boolean)
const find = (all: Json[], kind: string, name: string) =>
  all.find((d) => d.kind === kind && d.metadata.name === name)

describe('tmn gen infra --target k8s', () => {
  it('writes a kustomize base per service, the overlay, the Secrets keys and the scripts', async () => {
    const r = await json(system, 'gen', 'infra', '--target', 'k8s')
    expect(r.ok).toBe(true)
    expect(r.data.target).toBe('k8s')
    expect(r.data.created).toEqual(
      expect.arrayContaining([
        'infra/k8s/base/catalog.yaml',
        'infra/k8s/base/loans.yaml',
        'infra/k8s/base/gateway.yaml',
        'infra/k8s/base/ingress.yaml',
        'infra/k8s/base/kustomization.yaml',
        'infra/k8s/components/gateway-api/kustomization.yaml',
        'infra/k8s/components/gateway-api/httproute.yaml',
        'infra/k8s/production/kustomization.yaml',
        'infra/k8s/secrets/catalog.env.example',
        'infra/k8s/secrets/infra-system-shared.env.example',
        'infra/k8s/build.sh',
        'infra/k8s/deploy.sh',
        'infra/k8s/.gitignore',
      ]),
    )
    const base = Bun.YAML.parse(await read(system, 'infra/k8s/base/kustomization.yaml')) as Json
    expect(base.resources).toEqual(['catalog.yaml', 'loans.yaml', 'gateway.yaml', 'ingress.yaml'])

    const catalog = docs(await read(system, 'infra/k8s/base/catalog.yaml'))
    expect(catalog.map((d) => d.kind)).toEqual([
      'ServiceAccount',
      'ConfigMap',
      'Deployment',
      'Service',
      'HorizontalPodAutoscaler',
      'PodDisruptionBudget',
      'Job',
    ])
    const config = find(catalog, 'ConfigMap', 'catalog').data
    expect(config).toMatchObject({
      NODE_ENV: 'production',
      PORT: '3000',
      SERVICE_NAME: 'catalog',
      LOANS_URL: 'http://loans',
      GATEWAY_URL: 'http://gateway',
    })
    // connection strings and secrets are never in a ConfigMap
    expect(config.DATABASE_URL).toBeUndefined()
    expect(config.SERVICE_SECRET).toBeUndefined()
    const deployment = find(catalog, 'Deployment', 'catalog')
    // the autoscaler owns the replica count
    expect(deployment.spec.replicas).toBeUndefined()
    expect(deployment.spec.strategy.rollingUpdate.maxUnavailable).toBe(0)
    const pod = deployment.spec.template.spec
    expect(pod.automountServiceAccountToken).toBe(false)
    expect(pod.securityContext).toMatchObject({ runAsNonRoot: true, runAsUser: 1000 })
    expect(pod.terminationGracePeriodSeconds).toBeGreaterThan(35)
    const container = pod.containers[0]
    expect(container.image).toBe('infra-system/catalog')
    expect(container.envFrom).toEqual([
      { configMapRef: { name: 'catalog' } },
      { secretRef: { name: 'catalog' } },
      { secretRef: { name: 'infra-system-shared' } },
    ])
    expect(container.livenessProbe.httpGet.path).toBe('/health')
    expect(container.readinessProbe.httpGet.path).toBe('/ready')
    expect(container.startupProbe.httpGet.path).toBe('/health')
    expect(container.lifecycle.preStop.exec.command[0]).toBe('sleep')
    expect(container.securityContext).toMatchObject({
      readOnlyRootFilesystem: true,
      allowPrivilegeEscalation: false,
    })
    expect(container.resources.requests).toEqual({ cpu: '100m', memory: '256Mi' })
    expect(find(catalog, 'HorizontalPodAutoscaler', 'catalog').spec.minReplicas).toBe(2)
    expect(find(catalog, 'PodDisruptionBudget', 'catalog').spec.maxUnavailable).toBe(1)
    const job = find(catalog, 'Job', 'catalog-migrate')
    expect(job.metadata.labels['app.kubernetes.io/component']).toBe('migration')
    expect(job.metadata.annotations['argocd.argoproj.io/hook']).toBe('PreSync')
    expect(job.spec.template.spec.containers[0].command).toEqual([
      'bun',
      'run',
      'tmn',
      'db',
      'migrate',
    ])
    // the Service does not pick the migration's pod
    expect(find(catalog, 'Service', 'catalog').spec.selector['app.kubernetes.io/component']).toBe(
      'server',
    )

    // SQLite: one replica on a volume, migrated by its own init container
    const loans = docs(await read(system, 'infra/k8s/base/loans.yaml'))
    expect(loans.map((d) => d.kind)).toEqual([
      'ServiceAccount',
      'ConfigMap',
      'PersistentVolumeClaim',
      'Deployment',
      'Service',
    ])
    const loansPod = find(loans, 'Deployment', 'loans')
    expect(loansPod.spec.replicas).toBe(1)
    expect(loansPod.spec.strategy.type).toBe('Recreate')
    expect(loansPod.spec.template.spec.initContainers[0].command).toContain('migrate')
    expect(find(loans, 'ConfigMap', 'loans').data.DATABASE_URL).toBe(
      'file:/app/services/loans/data/loans.db',
    )

    // only the gateway is public; no database, so no Secret of its own
    const ingress = docs(await read(system, 'infra/k8s/base/ingress.yaml'))[0]
    expect(ingress.spec.rules[0].http.paths[0].backend.service.name).toBe('gateway')
    const gateway = find(
      docs(await read(system, 'infra/k8s/base/gateway.yaml')),
      'Deployment',
      'gateway',
    )
    expect(gateway.spec.template.spec.containers[0].envFrom).toEqual([
      { configMapRef: { name: 'gateway' } },
      { secretRef: { name: 'infra-system-shared' } },
    ])

    const overlay = Bun.YAML.parse(
      await read(system, 'infra/k8s/production/kustomization.yaml'),
    ) as Json
    expect(overlay).toMatchObject({ namespace: 'infra-system', resources: ['../base'] })
    expect(await read(system, 'infra/k8s/secrets/catalog.env.example')).toContain('DATABASE_URL=')
    const shared = await read(system, 'infra/k8s/secrets/infra-system-shared.env.example')
    expect(shared).toContain('SERVICE_SECRET=')
    expect(shared).toContain('BROKER_DATABASE_URL=')
    const deploy = await read(system, 'infra/k8s/deploy.sh')
    expect(deploy).toContain('migrations="catalog"')
    expect(deploy).toContain('- name: infra-system/catalog')
    const { statSync } = await import('node:fs')
    expect(statSync(join(system, 'infra/k8s/deploy.sh')).mode & 0o111).not.toBe(0)
  }, 60_000)

  it('never writes the overlay again, and writes its own files again', async () => {
    await writeFile(
      join(system, 'infra/k8s/production/kustomization.yaml'),
      'resources: [../base]\n',
    )
    const again = await json(system, 'gen', 'infra', '--target', 'k8s', '--force')
    expect(again.data.created).toEqual([])
    expect(again.data.changed).not.toContain('infra/k8s/production/kustomization.yaml')
    expect(await read(system, 'infra/k8s/production/kustomization.yaml')).toBe(
      'resources: [../base]\n',
    )
  }, 60_000)
})

describe('tmn gen infra --target k8s in a single app', () => {
  let app: string
  beforeAll(async () => {
    await rm(join(GENERATED, 'infra-app'), { recursive: true, force: true })
    const made = await json(
      GENERATED,
      'new',
      'infra-app',
      '--database',
      'postgres',
      '--auth',
      'none',
      '--queue',
      'none',
      '--yes',
      '--no-git',
    )
    expect(made.ok).toBe(true)
    app = join(GENERATED, 'infra-app')
    await linkToRepo(app)
  }, 120_000)
  afterAll(async () => {
    await rm(join(GENERATED, 'infra-app'), { recursive: true, force: true })
  })

  it('deploys the image of its own Dockerfile, with its migration, behind an Ingress', async () => {
    expect((await json(app, 'gen', 'infra')).error.code).toBe('USAGE')
    const r = await json(app, 'gen', 'infra', '--target', 'k8s')
    expect(r.ok).toBe(true)
    expect(r.data.created).not.toContain('infra/service.Dockerfile')
    const all = docs(await read(app, 'infra/k8s/base/infra-app.yaml'))
    const container = find(all, 'Deployment', 'infra-app').spec.template.spec.containers[0]
    expect(container.image).toBe('infra-app')
    expect(container.envFrom).toEqual([
      { configMapRef: { name: 'infra-app' } },
      { secretRef: { name: 'infra-app' } },
    ])
    expect(find(all, 'ConfigMap', 'infra-app').data.SERVICE_NAME).toBeUndefined()
    expect(find(all, 'Job', 'infra-app-migrate')).toBeDefined()
    expect(await read(app, 'infra/k8s/build.sh')).toContain('build infra-app .')
    // the Secret values next to the app never go into its image
    expect(r.data.changed).toContain('.dockerignore')
    expect(await read(app, '.dockerignore')).toContain('infra/k8s/secrets/')
  }, 60_000)
})

describe('tmn build --all', () => {
  it('bundles every service into its own dist/', async () => {
    const r = await json(system, 'build', '--all')
    expect(r.ok).toBe(true)
    expect(r.data.services.map((s: Json) => [s.service, s.ok])).toEqual([
      ['catalog', true],
      ['loans', true],
      ['gateway', true],
    ])
    for (const name of ['catalog', 'loans', 'gateway'])
      expect(existsSync(join(system, 'services', name, 'dist/main.js'))).toBe(true)
  }, 120_000)

  it('builds the services named, and refuses one that is not there', async () => {
    const r = await json(system, 'build', 'loans')
    expect(r.data.services.map((s: Json) => s.service)).toEqual(['loans'])
    expect((await json(system, 'build', 'nope')).error.code).toBe('USAGE')
    expect((await json(system, 'build', 'loans', '--outfile', 'x')).error.code).toBe('USAGE')
  }, 60_000)
})
