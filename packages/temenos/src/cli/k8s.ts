import { urlVariable } from '../services/names'
import type { InfraFile, InfraService } from './infra'

/**
 * What `tmn gen infra --target k8s` writes manifests for: a system of services (one image per
 * service, built from the workspace root) or a single app (its own `Dockerfile`).
 */
export interface KubernetesTarget {
  /** The system's or the app's name: the namespace, the image prefix, the Ingress name. */
  readonly name: string
  readonly kind: 'system' | 'app'
  /** The system's broker; `undefined` for a single app. */
  readonly broker?: 'postgres' | 'nats'
}

// ---------------------------------------------------------------------------------------------
// A small YAML writer: plain objects in, block YAML out (every string that is not plainly safe is
// written as a JSON string, which YAML reads as the same string).

type Yaml =
  | string
  | number
  | boolean
  | null
  | readonly Yaml[]
  | { readonly [key: string]: Yaml | undefined }

const SAFE = /^[A-Za-z_/][A-Za-z0-9_./-]*$/
const RESERVED = /^(true|false|yes|no|on|off|null|y|n|~)$/i

function scalar(value: string | number | boolean | null): string {
  if (value === null) return 'null'
  if (typeof value !== 'string') return String(value)
  return SAFE.test(value) && !RESERVED.test(value) ? value : JSON.stringify(value)
}

const isEmpty = (value: Yaml) =>
  Array.isArray(value)
    ? value.length === 0
    : typeof value === 'object' && value !== null && Object.keys(value).length === 0

function emit(value: Yaml, indent: number): string[] {
  const pad = ' '.repeat(indent)
  if (Array.isArray(value)) {
    const lines: string[] = []
    for (const item of value as Yaml[]) {
      if (item !== null && typeof item === 'object' && !isEmpty(item)) {
        const inner = emit(item, indent + 2)
        lines.push(`${pad}- ${(inner[0] ?? '').slice(indent + 2)}`, ...inner.slice(1))
      } else lines.push(`${pad}- ${inline(item)}`)
    }
    return lines
  }
  const lines: string[] = []
  for (const [key, item] of Object.entries(value as Record<string, Yaml | undefined>)) {
    if (item === undefined) continue
    if (item !== null && typeof item === 'object' && !isEmpty(item))
      lines.push(
        `${pad}${scalar(key)}:`,
        ...emit(item, Array.isArray(item) ? indent + 2 : indent + 2),
      )
    else lines.push(`${pad}${scalar(key)}: ${inline(item)}`)
  }
  return lines
}

function inline(value: Yaml): string {
  if (Array.isArray(value)) return '[]'
  if (value !== null && typeof value === 'object') return '{}'
  return scalar(value as string | number | boolean | null)
}

/** Several documents, `---` between them, after a comment header. */
function documents(header: string, docs: readonly Yaml[]): string {
  return `${header}\n${docs.map((d) => emit(d, 0).join('\n')).join('\n---\n')}\n`
}

// ---------------------------------------------------------------------------------------------

/** The user the Bun images run as (`bun`, uid and gid 1000). */
const BUN_UID = 1000
/** Seconds `/ready` keeps answering while the endpoints are removed, before the app stops. */
const PRESTOP_SECONDS = 5
/** The app's own shutdown limit is 30 s (graceful shutdown); then the time above, and a margin. */
const GRACE_SECONDS = 45

const databaseName = (service: string) => service.replaceAll('-', '_')

/** The Secret a service reads its connection strings and secrets from. */
const needsSecret = (s: InfraService) =>
  (s.database !== 'none' && s.database !== 'sqlite') ||
  s.redis ||
  s.env.some((v) => v.secret || v.required)

/**
 * The Kubernetes manifests for a system or an app, as a kustomize base and the files around it:
 *
 * - `infra/k8s/base/`: per service a ServiceAccount, ConfigMap, Deployment (probes on `/health`
 *   and `/ready`, resources, a non-root read-only container, a pre-stop pause, spread over nodes and
 *   zones), Service, HorizontalPodAutoscaler, PodDisruptionBudget and a migration Job; an Ingress
 *   for the edge (the `gateway` service, or the app).
 * - `infra/k8s/components/gateway-api/`: an HTTPRoute in place of the Ingress.
 * - `infra/k8s/production/kustomization.yaml`: the overlay that is yours (written once).
 * - `infra/k8s/secrets/*.env.example`: the keys of each Secret; values are never written.
 * - `infra/k8s/build.sh`, `infra/k8s/deploy.sh`: build and push the images; migrate, then roll out.
 */
export function kubernetesFiles(
  target: KubernetesTarget,
  services: readonly InfraService[],
): InfraFile[] {
  const system = target.kind === 'system'
  const names = services.map((s) => s.name)
  const edge = system ? (names.includes('gateway') ? 'gateway' : undefined) : services[0]?.name
  const shared = `${target.name}-shared`
  const image = (s: InfraService) => (system ? `${target.name}/${s.name}` : target.name)
  const header = (what: string) =>
    `# Written by 'tmn gen infra --target k8s' for ${target.name}: ${what}.\n# Run it again after adding a service; change the deploy in infra/k8s/production, not here.`
  const files: InfraFile[] = []

  const resources: string[] = []
  for (const service of services) {
    const sqlite = service.database === 'sqlite'
    const labels = {
      'app.kubernetes.io/name': service.name,
      'app.kubernetes.io/component': 'server',
    }
    const migrationLabels = {
      'app.kubernetes.io/name': service.name,
      'app.kubernetes.io/component': 'migration',
    }
    const dataDir = system ? `/app/${service.path}/data` : '/app/data'
    const config: Record<string, string> = {
      NODE_ENV: 'production',
      PORT: '3000',
      ...(system ? { SERVICE_NAME: service.name } : {}),
    }
    for (const other of services)
      if (system && other.name !== service.name)
        config[urlVariable(other.name)] = `http://${other.name}`
    if (sqlite) config.DATABASE_URL = `file:${dataDir}/${databaseName(service.name)}.db`
    const envFrom: Yaml[] = [
      { configMapRef: { name: service.name } },
      ...(needsSecret(service) ? [{ secretRef: { name: service.name } }] : []),
      ...(system ? [{ secretRef: { name: shared } }] : []),
    ]
    const podSecurity = {
      runAsNonRoot: true,
      runAsUser: BUN_UID,
      runAsGroup: BUN_UID,
      fsGroup: BUN_UID,
      seccompProfile: { type: 'RuntimeDefault' },
    }
    const containerSecurity = {
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      capabilities: { drop: ['ALL'] },
    }
    const resourcesSpec = {
      requests: { cpu: '100m', memory: '256Mi' },
      limits: { memory: '512Mi' },
    }
    const mounts: Yaml[] = [
      { name: 'tmp', mountPath: '/tmp' },
      ...(sqlite ? [{ name: 'data', mountPath: dataDir }] : []),
    ]
    const volumes: Yaml[] = [
      { name: 'tmp', emptyDir: {} },
      ...(sqlite
        ? [{ name: 'data', persistentVolumeClaim: { claimName: `${service.name}-data` } }]
        : []),
    ]
    const migrate = ['bun', 'run', 'tmn', 'db', 'migrate']
    const migrateContainer = {
      name: 'migrate',
      image: image(service),
      command: migrate,
      env: [{ name: 'NODE_ENV', value: 'production' }],
      envFrom: needsSecret(service) ? [{ secretRef: { name: service.name } }] : undefined,
      resources: resourcesSpec,
      securityContext: containerSecurity,
      volumeMounts: mounts,
    }
    const container = {
      name: service.name,
      image: image(service),
      ports: [{ name: 'http', containerPort: 3000 }],
      envFrom,
      resources: resourcesSpec,
      startupProbe: {
        httpGet: { path: '/health', port: 'http' },
        periodSeconds: 2,
        failureThreshold: 30,
      },
      livenessProbe: {
        httpGet: { path: '/health', port: 'http' },
        periodSeconds: 10,
        timeoutSeconds: 3,
        failureThreshold: 3,
      },
      readinessProbe: {
        httpGet: { path: '/ready', port: 'http' },
        periodSeconds: 5,
        timeoutSeconds: 3,
        failureThreshold: 2,
      },
      lifecycle: { preStop: { exec: { command: ['sleep', String(PRESTOP_SECONDS)] } } },
      securityContext: containerSecurity,
      volumeMounts: mounts,
    }
    const docs: Yaml[] = [
      {
        apiVersion: 'v1',
        kind: 'ServiceAccount',
        metadata: { name: service.name, labels },
        automountServiceAccountToken: false,
      },
      {
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name: service.name, labels },
        data: config,
      },
    ]
    if (sqlite)
      docs.push({
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        metadata: { name: `${service.name}-data`, labels },
        spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } },
      })
    docs.push(
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: service.name, labels },
        spec: {
          // SQLite is one file on one disk: one replica, the old one gone before the new starts
          replicas: sqlite ? 1 : undefined,
          revisionHistoryLimit: 5,
          selector: { matchLabels: labels },
          strategy: sqlite
            ? { type: 'Recreate' }
            : { type: 'RollingUpdate', rollingUpdate: { maxSurge: '25%', maxUnavailable: 0 } },
          template: {
            metadata: { labels },
            spec: {
              serviceAccountName: service.name,
              automountServiceAccountToken: false,
              terminationGracePeriodSeconds: GRACE_SECONDS,
              securityContext: podSecurity,
              topologySpreadConstraints: sqlite
                ? undefined
                : ['kubernetes.io/hostname', 'topology.kubernetes.io/zone'].map((key) => ({
                    maxSkew: 1,
                    topologyKey: key,
                    whenUnsatisfiable: 'ScheduleAnyway',
                    labelSelector: { matchLabels: labels },
                  })),
              // with SQLite the one replica migrates its own file before it starts
              initContainers: sqlite && service.migrates ? [migrateContainer] : undefined,
              containers: [container],
              volumes,
            },
          },
        },
      },
      {
        apiVersion: 'v1',
        kind: 'Service',
        metadata: { name: service.name, labels },
        spec: {
          selector: labels,
          ports: [{ name: 'http', port: 80, targetPort: 'http' }],
        },
      },
    )
    if (!sqlite)
      docs.push(
        {
          apiVersion: 'autoscaling/v2',
          kind: 'HorizontalPodAutoscaler',
          metadata: { name: service.name, labels },
          spec: {
            scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: service.name },
            minReplicas: 2,
            maxReplicas: 10,
            metrics: [
              {
                type: 'Resource',
                resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 70 } },
              },
            ],
          },
        },
        {
          apiVersion: 'policy/v1',
          kind: 'PodDisruptionBudget',
          metadata: { name: service.name, labels },
          spec: {
            maxUnavailable: 1,
            unhealthyPodEvictionPolicy: 'AlwaysAllow',
            selector: { matchLabels: labels },
          },
        },
      )
    if (service.migrates && !sqlite)
      docs.push({
        apiVersion: 'batch/v1',
        kind: 'Job',
        metadata: {
          name: `${service.name}-migrate`,
          labels: migrationLabels,
          // Argo CD runs it before the rest of a sync; deploy.sh does the same by hand
          annotations: {
            'argocd.argoproj.io/hook': 'PreSync',
            'argocd.argoproj.io/hook-delete-policy': 'BeforeHookCreation',
          },
        },
        spec: {
          backoffLimit: 2,
          activeDeadlineSeconds: 1800,
          template: {
            metadata: { labels: migrationLabels },
            spec: {
              restartPolicy: 'Never',
              automountServiceAccountToken: false,
              securityContext: podSecurity,
              containers: [migrateContainer],
              volumes,
            },
          },
        },
      })
    const file = `${service.name}.yaml`
    resources.push(file)
    files.push({
      path: `infra/k8s/base/${file}`,
      content: documents(
        header(
          `${service.name}${service.migrates ? ', its migration' : ''}${service.name === edge ? ' (the edge)' : ''}`,
        ),
        docs,
      ),
    })
  }

  if (edge) {
    resources.push('ingress.yaml')
    files.push({
      path: 'infra/k8s/base/ingress.yaml',
      content: documents(
        `${header('the public entry')}\n# The host, TLS and the ingress class are set in infra/k8s/production/kustomization.yaml.`,
        [
          {
            apiVersion: 'networking.k8s.io/v1',
            kind: 'Ingress',
            metadata: { name: target.name, labels: { 'app.kubernetes.io/name': edge } },
            spec: {
              rules: [
                {
                  http: {
                    paths: [
                      {
                        path: '/',
                        pathType: 'Prefix',
                        backend: { service: { name: edge, port: { name: 'http' } } },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      ),
    })
    files.push(
      {
        path: 'infra/k8s/components/gateway-api/kustomization.yaml',
        content: `${header('Gateway API in place of the Ingress')}
# Turn it on in infra/k8s/production/kustomization.yaml:  components: [../components/gateway-api]
apiVersion: kustomize.config.k8s.io/v1alpha1
kind: Component
resources:
  - httproute.yaml
patches:
  - patch: |-
      $patch: delete
      apiVersion: networking.k8s.io/v1
      kind: Ingress
      metadata:
        name: ${target.name}
`,
      },
      {
        path: 'infra/k8s/components/gateway-api/httproute.yaml',
        content: documents(
          `${header('the public entry as an HTTPRoute')}\n# parentRefs names the Gateway your cluster runs; patch it (and add hostnames) in the overlay.`,
          [
            {
              apiVersion: 'gateway.networking.k8s.io/v1',
              kind: 'HTTPRoute',
              metadata: { name: target.name, labels: { 'app.kubernetes.io/name': edge } },
              spec: {
                parentRefs: [{ name: 'public' }],
                rules: [
                  {
                    matches: [{ path: { type: 'PathPrefix', value: '/' } }],
                    backendRefs: [{ name: edge, port: 80 }],
                  },
                ],
              },
            },
          ],
        ),
      },
    )
  }

  files.push({
    path: 'infra/k8s/base/kustomization.yaml',
    content: `${header('the base every overlay builds on')}
${emit(
  {
    apiVersion: 'kustomize.config.k8s.io/v1beta1',
    kind: 'Kustomization',
    labels: [
      {
        pairs: {
          'app.kubernetes.io/part-of': target.name,
          'app.kubernetes.io/managed-by': 'tmn',
        },
        includeSelectors: false,
        includeTemplates: true,
      },
    ],
    resources,
  },
  0,
).join('\n')}
`,
  })

  const secretNames = services.filter(needsSecret).map((s) => s.name)
  if (system) secretNames.push(shared)
  const first = services[0]?.name ?? 'api'
  const hostExample = edge
    ? `  # The public host and its TLS certificate (here from cert-manager; or create the Secret yourself):
  # - target: { kind: Ingress, name: ${target.name} }
  #   patch: |-
  #     - { op: add, path: /spec/ingressClassName, value: nginx }
  #     - { op: add, path: /spec/rules/0/host, value: api.example.com }
  #     - { op: add, path: /spec/tls, value: [{ hosts: [api.example.com], secretName: ${target.name}-tls }] }
  #     - { op: add, path: /metadata/annotations, value: { cert-manager.io/cluster-issuer: letsencrypt } }
`
    : ''
  files.push({
    path: 'infra/k8s/production/kustomization.yaml',
    once: true,
    content: `# The production deploy of ${target.name}. This file is yours: it is written once and never again,
# so change replicas, resources, the host and settings here, over the generated ../base.
#   kubectl kustomize infra/k8s/production      # see what it makes
#   infra/k8s/deploy.sh <registry> <tag>        # migrate, then roll out
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: ${target.name}
resources:
  - ../base
# components:
#   - ../components/gateway-api   # an HTTPRoute (Gateway API) in place of the Ingress
patches:
${hostExample}  # More instances, more memory:
  # - target: { kind: HorizontalPodAutoscaler, name: ${first} }
  #   patch: |-
  #     - { op: replace, path: /spec/minReplicas, value: 3 }
  # - target: { kind: Deployment, name: ${first} }
  #   patch: |-
  #     - { op: replace, path: /spec/template/spec/containers/0/resources/limits/memory, value: 1Gi }
  []
# Settings that are not secret (LOG_LEVEL...); secrets go in the Secrets (see ../secrets).
# configMapGenerator:
#   - name: ${first}
#     behavior: merge
#     literals:
#       - LOG_LEVEL=debug
`,
  })

  // the keys of every Secret, for `kubectl create secret generic --from-env-file`
  for (const service of services.filter(needsSecret)) {
    const lines = [
      `# The keys of the Secret '${service.name}' (deploy.sh makes it from secrets/${service.name}.env when`,
      `# that file is there; or create it from your secret manager). Never commit the .env file.`,
    ]
    if (service.database === 'postgres')
      lines.push(`DATABASE_URL=postgres://user:password@host:5432/${databaseName(service.name)}`)
    if (service.database === 'mysql')
      lines.push(`DATABASE_URL=mysql://user:password@host:3306/${databaseName(service.name)}`)
    if (service.database === 'mongodb')
      lines.push(`DATABASE_URL=mongodb://user:password@host:27017/${databaseName(service.name)}`)
    if (service.redis) lines.push('REDIS_URL=redis://host:6379')
    for (const v of service.env)
      if (v.secret || v.required)
        lines.push(
          `# ${v.required ? 'required' : 'optional'}${v.secret ? ', secret' : ''}`,
          `${v.name}=`,
        )
    const optional = service.env.filter((v) => !v.secret && !v.required)
    if (optional.length)
      lines.push(
        '# Optional settings with defaults (here, or in the overlay ConfigMap):',
        ...optional.map((v) => `# ${v.name}=`),
      )
    files.push({
      path: `infra/k8s/secrets/${service.name}.env.example`,
      content: `${lines.join('\n')}\n`,
    })
  }
  if (system)
    files.push({
      path: `infra/k8s/secrets/${shared}.env.example`,
      content: [
        `# The keys of the Secret '${shared}', which every service reads. Never commit the .env file.`,
        '# One secret for calls and messages between services, 32 characters or more: openssl rand -base64 32',
        'SERVICE_SECRET=',
        '# While rotating it: the old one, accepted until every service has the new one',
        '# SERVICE_SECRET_PREVIOUS=',
        target.broker === 'nats'
          ? '# The broker\nNATS_URL=nats://host:4222'
          : '# The broker: a Postgres database of its own, which every service reaches\nBROKER_DATABASE_URL=postgres://user:password@host:5432/broker',
        '',
      ].join('\n'),
    })
  files.push({
    path: 'infra/k8s/.gitignore',
    content:
      "# Written by 'tmn gen infra': secret values and deploy.sh's scratch overlays stay out of git.\nsecrets/*.env\n.deploy-*/\n",
  })

  // build.sh and deploy.sh
  const imageList = services
    .map((s) =>
      system
        ? `build ${s.name} -f infra/service.Dockerfile --build-arg SERVICE_PATH=${s.path} .`
        : `build ${s.name} .`,
    )
    .join('\n')
  files.push({
    path: 'infra/k8s/build.sh',
    executable: true,
    content: `#!/bin/sh
# Written by 'tmn gen infra --target k8s' for ${target.name}: builds ${system ? 'one image per service' : 'the image'}.
#   infra/k8s/build.sh ghcr.io/acme/${target.name} v42 [--push]
set -eu
registry=\${1:?usage: build.sh <registry> <tag> [--push]}
tag=\${2:?usage: build.sh <registry> <tag> [--push]}
push=\${3:-}
cd "$(dirname "$0")/../.."
build() {
  name=$1; shift
  ref="$registry/$name:$tag"
  docker build -t "$ref" "$@"
  if [ "$push" = "--push" ]; then docker push "$ref"; fi
}
${imageList}
`,
  })
  const imageOverrides = services
    .map((s) => `  - name: ${image(s)}\n    newName: $registry/${s.name}\n    newTag: "$tag"`)
    .join('\n')
  const migrating = services.filter((s) => s.migrates && s.database !== 'sqlite')
  files.push({
    path: 'infra/k8s/deploy.sh',
    executable: true,
    content: `#!/bin/sh
# Written by 'tmn gen infra --target k8s' for ${target.name}: migrates, then rolls out.
#   infra/k8s/deploy.sh ghcr.io/acme/${target.name} v42 [overlay]   (overlay: default production)
# 1. the namespace and the Secrets (from secrets/<name>.env when the file is there)
# 2. each migration Job, and waits for it: a failed migration stops the deploy before any traffic
# 3. everything else, then waits for every rollout
# Argo CD and Flux users apply the overlay instead: the Jobs carry Argo CD's PreSync hook.
set -eu
registry=\${1:?usage: deploy.sh <registry> <tag> [overlay]}
tag=\${2:?usage: deploy.sh <registry> <tag> [overlay]}
overlay=\${3:-production}
here=$(cd "$(dirname "$0")" && pwd)
namespace=\${NAMESPACE:-${target.name}}
secrets="${secretNames.join(' ')}"
migrations="${migrating.map((s) => s.name).join(' ')}"
deployments="${services.map((s) => s.name).join(' ')}"

# the overlay, with this deploy's images
work=$(mktemp -d "$here/.deploy-XXXXXX")
trap 'rm -rf "$work"' EXIT INT TERM
cat > "$work/kustomization.yaml" <<EOF
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../$overlay
images:
${imageOverrides}
EOF

kubectl create namespace "$namespace" --dry-run=client -o yaml | kubectl apply -f -
for name in $secrets; do
  if [ -f "$here/secrets/$name.env" ]; then
    kubectl create secret generic "$name" -n "$namespace" --from-env-file="$here/secrets/$name.env" \\
      --dry-run=client -o yaml | kubectl apply -f -
  elif ! kubectl get secret "$name" -n "$namespace" >/dev/null 2>&1; then
    echo "The Secret '$name' is missing in $namespace: fill in infra/k8s/secrets/$name.env (from $name.env.example), or create it from your secret manager." >&2
    exit 1
  fi
done

if [ -n "$migrations" ]; then
  kubectl delete job -n "$namespace" -l app.kubernetes.io/component=migration --ignore-not-found --wait
  kubectl apply -k "$work" -l app.kubernetes.io/component=migration
  for name in $migrations; do
    echo "Waiting for $name-migrate..."
    while :; do
      done_=$(kubectl get job "$name-migrate" -n "$namespace" -o jsonpath='{.status.succeeded}')
      failed=$(kubectl get job "$name-migrate" -n "$namespace" -o jsonpath='{.status.conditions[?(@.type=="Failed")].status}')
      if [ "$done_" = "1" ]; then break; fi
      if [ "$failed" = "True" ]; then
        kubectl logs -n "$namespace" "job/$name-migrate" --tail=50 >&2 || true
        echo "The migration of $name failed: nothing else was changed." >&2
        exit 1
      fi
      sleep 2
    done
  done
fi

kubectl apply -k "$work" -l 'app.kubernetes.io/component!=migration'
for name in $deployments; do
  kubectl rollout status "deployment/$name" -n "$namespace" --timeout=10m
done
`,
  })
  return files
}
