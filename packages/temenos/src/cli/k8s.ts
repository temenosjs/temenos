import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { urlVariable } from '../services/names'
import { CliError } from './errors'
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

export type Yaml =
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

/** One value as block YAML. */
export const yaml = (value: Yaml, indent = 0) => emit(value, indent).join('\n')

/** Several documents, `---` between them, after a comment header. */
export function documents(header: string, docs: readonly Yaml[]): string {
  return `${header}\n${docs.map((d) => emit(d, 0).join('\n')).join('\n---\n')}\n`
}

// ---------------------------------------------------------------------------------------------

/** The user the Bun images run as (`bun`, uid and gid 1000). */
export const BUN_UID = 1000
/** Seconds `/ready` keeps answering while the endpoints are removed, before the app stops. */
export const PRESTOP_SECONDS = 5
/** The app's own shutdown limit is 30 s (graceful shutdown); then the time above, and a margin. */
export const GRACE_SECONDS = 45

export const databaseName = (service: string) => service.replaceAll('-', '_')

/** The Secret a service reads its connection strings and secrets from. */
export const needsSecret = (s: InfraService) =>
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
  // a name no registry answers for: applying the base without the 'images:' of a deploy fails to
  // pull, instead of asking a public registry for a name that may belong to someone else
  const image = (s: InfraService) => placeholderImage(target, s.name)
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
      // the edge sits behind the ingress controller (or the Gateway), one proxy: the client's
      // address is the last X-Forwarded-For entry, and rate limits count each client (ADR-152)
      ...(service.name === edge ? { TRUST_PROXY: '1' } : {}),
    }
    for (const other of services)
      if (system && other.name !== service.name)
        config[urlVariable(other.name)] = `http://${other.name}`
    if (sqlite) config.DATABASE_URL = `file:${dataDir}/${databaseName(service.name)}.db`
    const envFrom: Yaml[] = [
      { configMapRef: { name: service.name } },
      ...(needsSecret(service)
        ? [{ secretRef: { name: service.name } }]
        : // a single app reads its Secret when there is one (METRICS_TOKEN, settings added later)
          system
          ? []
          : [{ secretRef: { name: service.name, optional: true } }]),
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
      imagePullPolicy: 'IfNotPresent',
      command: migrate,
      env: [
        { name: 'NODE_ENV', value: 'production' },
        // the SQLite file's address is a setting, not a secret
        ...(sqlite ? [{ name: 'DATABASE_URL', value: config.DATABASE_URL ?? '' }] : []),
      ],
      envFrom: needsSecret(service) ? [{ secretRef: { name: service.name } }] : undefined,
      resources: resourcesSpec,
      securityContext: containerSecurity,
      volumeMounts: mounts,
    }
    const container = {
      name: service.name,
      image: image(service),
      imagePullPolicy: 'IfNotPresent',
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

  // NetworkPolicies: each server takes traffic only from the system's own pods, Prometheus and,
  // for the edge, anywhere (the ingress controller runs in a namespace of its own)
  files.push(
    {
      path: 'infra/k8s/components/network-policies/kustomization.yaml',
      content: `${header('NetworkPolicies')}
# On in a new overlay (components: [../components/network-policies]). Prometheus is let in from the
# namespace named '${MONITORING_NAMESPACE}'; patch it in the overlay when yours runs elsewhere.
apiVersion: kustomize.config.k8s.io/v1alpha1
kind: Component
resources:
  - network-policies.yaml
`,
    },
    {
      path: 'infra/k8s/components/network-policies/network-policies.yaml',
      content: documents(
        header('who may call each service'),
        services.map((s) =>
          networkPolicy(target.name, s.name, s.name === edge, MONITORING_NAMESPACE),
        ),
      ),
    },
  )

  // isolation: nothing in or out of the namespace that a policy does not allow
  files.push(
    {
      path: 'infra/k8s/components/network-isolation/kustomization.yaml',
      content: `${header('the namespace lets nothing in or out unless a policy allows it')}
# On in a new overlay (components: [../components/network-isolation]); needs a network plugin that
# enforces NetworkPolicy (Calico, Cilium...). Every pod of the namespace is covered: one that is
# not part of ${target.name} needs a policy of its own. What a service may reach:
#   - DNS, and the other services of ${target.name};
#   - its database, Redis and the broker by their usual ports, in the cluster or outside it;
#   - public addresses (the providers it calls), never a private range or the metadata address${
        system && names.includes('gateway') ? ';\n#     the gateway only reaches the services' : ''
      }.
# A store on another port, or no way out to the internet for a service: patch '<service>-egress'
# in the overlay (an example is in production/kustomization.yaml).
apiVersion: kustomize.config.k8s.io/v1alpha1
kind: Component
resources:
  - network-isolation.yaml
`,
    },
    {
      path: 'infra/k8s/components/network-isolation/network-isolation.yaml',
      content: documents(
        header('what each service may reach'),
        isolationPolicies(target, services),
      ),
    },
  )

  // the Prometheus operator: one ServiceMonitor for every service, and the alerts as a PrometheusRule
  const tokenSecret = metricsSecret(target, services)
  files.push(
    {
      path: 'infra/k8s/components/prometheus-operator/kustomization.yaml',
      content: `${header('scrape config and alerts for the Prometheus operator')}
# Needs the operator's CRDs (kube-prometheus-stack installs them). Turn it on in the overlay:
#   components: [../components/prometheus-operator]
# /metrics must be on (createApp({ ops: { metrics: true } })); its token is METRICS_TOKEN in the
# Secret '${tokenSecret}'. A Prometheus that selects objects by its release label needs that label:
# add it in the overlay.
apiVersion: kustomize.config.k8s.io/v1alpha1
kind: Component
resources:
  - service-monitor.yaml
  - alerts.yaml
`,
    },
    {
      path: 'infra/k8s/components/prometheus-operator/service-monitor.yaml',
      content: documents(header('Prometheus scrapes /metrics of every service'), [
        serviceMonitor(target.name, tokenSecret),
      ]),
    },
    {
      path: 'infra/k8s/components/prometheus-operator/alerts.yaml',
      content: `${header('the alerts of temenos/ops/prometheus/temenos-alerts.yml')}\n${prometheusRule(target.name)}`,
    },
  )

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
components:
  - ../components/network-policies       # only the system${edge ? ', Prometheus and, for the edge, the ingress' : ' and Prometheus'} reach a service
  - ../components/network-isolation      # nothing else in or out: DNS, the services, their stores, public addresses
  # - ../components/prometheus-operator  # ServiceMonitor and alerts (needs the operator's CRDs)
${edge ? '  # - ../components/gateway-api          # an HTTPRoute (Gateway API) in place of the Ingress\n' : ''}patches:
${hostExample}  # More instances, more memory:
  # - target: { kind: HorizontalPodAutoscaler, name: ${first} }
  #   patch: |-
  #     - { op: replace, path: /spec/minReplicas, value: 3 }
  # - target: { kind: Deployment, name: ${first} }
  #   patch: |-
  #     - { op: replace, path: /spec/template/spec/containers/0/resources/limits/memory, value: 1Gi }
  # Prometheus runs in another namespace than '${MONITORING_NAMESPACE}':
  # - target: { kind: NetworkPolicy, labelSelector: app.kubernetes.io/component=server }
  #   patch: |-
  #     - { op: replace, path: /spec/ingress/1/from/0/namespaceSelector/matchLabels/kubernetes.io~1metadata.name, value: observability }
  # ${first} may not call out to the internet (the last rule of its egress policy), or its
  # database listens on another port:
  # - target: { kind: NetworkPolicy, name: ${first}-egress }
  #   patch: |-
  #     - { op: remove, path: /spec/egress/1 }
  #     - { op: add, path: /spec/egress/0/ports/-, value: { port: 6432, protocol: TCP } }
  []
# Settings that are not secret (LOG_LEVEL...); secrets go in the Secrets (see ../secrets).
# configMapGenerator:
#   - name: ${first}
#     behavior: merge
#     literals:
#       - LOG_LEVEL=debug
`,
  })

  files.push(
    ...secretFiles(target, services, 'infra/k8s'),
    buildScript(target, services, 'infra/k8s'),
  )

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
# Argo CD and Flux users apply the overlay instead (the Jobs carry Argo CD's PreSync hook) and
# name the images there: the base carries '${PLACEHOLDER_REGISTRY}/...', which no registry serves.
#   images:
#     - { name: ${image(services[0] as InfraService)}, newName: ghcr.io/acme/..., newTag: v42 }
set -eu
registry=\${1:?usage: deploy.sh <registry> <tag> [overlay]}
tag=\${2:?usage: deploy.sh <registry> <tag> [overlay]}
overlay=\${3:-production}
here=$(cd "$(dirname "$0")" && pwd)
namespace=\${NAMESPACE:-${target.name}}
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
${secretsShell(target, services)}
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

// ---------------------------------------------------------------------------------------------
// Pieces the kustomize files and the Helm chart share

/** A registry name that never resolves (RFC 2606): the images of a deploy are set over it. */
export const PLACEHOLDER_REGISTRY = 'registry.invalid'

/** The image name the base manifests carry until a deploy names the real one. */
export const placeholderImage = (target: KubernetesTarget, service: string) =>
  `${PLACEHOLDER_REGISTRY}/${target.kind === 'system' ? `${target.name}/${service}` : target.name}`

/** Private, shared and link-local ranges: where a cluster's own machines and the metadata address are. */
export const PRIVATE_RANGES = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '100.64.0.0/10',
  '169.254.0.0/16',
] as const
/** Link-local addresses: the cloud metadata address is one. */
export const LINK_LOCAL = '169.254.0.0/16'

/** The ports of the stores a service connects to: its database, Redis and the system's broker. */
export function storePorts(target: KubernetesTarget, service: InfraService): number[] {
  const ports = new Set<number>()
  if (service.database === 'postgres') ports.add(5432)
  if (service.database === 'mysql') ports.add(3306)
  if (service.database === 'mongodb') ports.add(27017)
  if (service.redis) ports.add(6379)
  if (target.kind === 'system') ports.add(target.broker === 'nats' ? 4222 : 5432)
  return [...ports].sort((a, b) => a - b)
}

/** The gateway of a system only passes requests on to the services: it calls nothing outside. */
export const callsOutside = (target: KubernetesTarget, service: InfraService) =>
  !(target.kind === 'system' && service.name === 'gateway')

/**
 * The isolation policies of a namespace: nothing in or out unless a policy says so, the system's
 * pods reach DNS and each other, and each service reaches its own stores by port (wherever they
 * run, never a link-local address) and, unless it is the gateway, public addresses.
 */
export function isolationPolicies(
  target: KubernetesTarget,
  services: readonly InfraService[],
): Yaml[] {
  const part = { 'app.kubernetes.io/part-of': target.name }
  const tcp = (port: number) => ({ port, protocol: 'TCP' })
  const docs: Yaml[] = [
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata: { name: 'default-deny' },
      spec: { podSelector: {}, policyTypes: ['Ingress', 'Egress'] },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata: { name: `${target.name}-internal` },
      spec: {
        podSelector: { matchLabels: part },
        policyTypes: ['Egress'],
        egress: [
          // DNS
          { ports: [{ port: 53, protocol: 'UDP' }, tcp(53)] },
          // the services of the system
          { to: [{ podSelector: { matchLabels: part } }], ports: [tcp(3000)] },
        ],
      },
    },
  ]
  for (const service of services) {
    const ports = storePorts(target, service)
    const egress: Yaml[] = []
    if (ports.length)
      egress.push({
        // its database, Redis and the broker, in the cluster or outside it
        to: [{ ipBlock: { cidr: '0.0.0.0/0', except: [LINK_LOCAL] } }, { namespaceSelector: {} }],
        ports: ports.map(tcp),
      })
    if (callsOutside(target, service))
      egress.push({
        // public addresses (the providers it calls): no private range, no metadata address
        to: [{ ipBlock: { cidr: '0.0.0.0/0', except: [...PRIVATE_RANGES] } }],
      })
    if (egress.length === 0) continue
    docs.push({
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata: { name: `${service.name}-egress` },
      spec: {
        // the server and its migration Job
        podSelector: { matchLabels: { 'app.kubernetes.io/name': service.name } },
        policyTypes: ['Egress'],
        egress,
      },
    })
  }
  return docs
}

/** The namespace NetworkPolicies let Prometheus in from (kube-prometheus-stack's usual one). */
export const MONITORING_NAMESPACE = 'monitoring'

/** The Secret that holds `METRICS_TOKEN`: the shared one in a system, the app's own otherwise. */
export const metricsSecret = (target: KubernetesTarget, services: readonly InfraService[]) =>
  target.kind === 'system' ? `${target.name}-shared` : (services[0]?.name ?? target.name)

/**
 * The NetworkPolicy of one service: its server pods take traffic on `http` from the system's own
 * pods and from Prometheus' namespace; the edge from anywhere. Egress stays open (databases, the
 * broker and outside APIs are elsewhere).
 */
function networkPolicy(system: string, service: string, edge: boolean, monitoring: string): Yaml {
  const http = [{ port: 'http', protocol: 'TCP' }]
  const labels = { 'app.kubernetes.io/name': service, 'app.kubernetes.io/component': 'server' }
  return {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: { name: service, labels },
    spec: {
      podSelector: { matchLabels: labels },
      policyTypes: ['Ingress'],
      ingress: [
        {
          from: [{ podSelector: { matchLabels: { 'app.kubernetes.io/part-of': system } } }],
          ports: http,
        },
        {
          from: [
            { namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': monitoring } } },
          ],
          ports: http,
        },
        // the edge: from anywhere (the ingress controller or the Gateway runs in its own namespace)
        ...(edge ? [{ ports: http }] : []),
      ],
    },
  }
}

/** One ServiceMonitor for every service of the system: `job` is the service's name. */
function serviceMonitor(system: string, tokenSecret: string): Yaml {
  return {
    apiVersion: 'monitoring.coreos.com/v1',
    kind: 'ServiceMonitor',
    metadata: { name: system, labels: { 'app.kubernetes.io/name': system } },
    spec: {
      jobLabel: 'app.kubernetes.io/name',
      selector: {
        matchLabels: {
          'app.kubernetes.io/part-of': system,
          'app.kubernetes.io/component': 'server',
        },
      },
      endpoints: [
        {
          port: 'http',
          path: '/metrics',
          interval: '30s',
          scrapeTimeout: '5s',
          authorization: {
            type: 'Bearer',
            credentials: { name: tokenSecret, key: 'METRICS_TOKEN' },
          },
        },
      ],
    },
  }
}

/** The folder with the dashboards and alerts that ship in the package (`ops/`). */
export function opsRoot(): string {
  let dir = import.meta.dir
  for (;;) {
    const candidate = join(dir, 'ops')
    if (existsSync(join(dir, 'package.json')) && existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) throw new CliError('INTERNAL', 'the ops folder of temenos was not found')
    dir = parent
  }
}

/** The `groups:` of `ops/prometheus/temenos-alerts.yml` (ADR-130) as written, comments above it dropped. */
export function alertGroups(): string {
  const source = readFileSync(join(opsRoot(), 'prometheus', 'temenos-alerts.yml'), 'utf8')
  const start = source.search(/^groups:/m)
  if (start < 0) throw new CliError('INTERNAL', 'temenos-alerts.yml has no groups')
  return `${source.slice(start).trimEnd()}\n`
}

/** The alerts as a PrometheusRule: the file's `groups`, as written, under `spec`. */
function prometheusRule(system: string): string {
  const groups = alertGroups()
    .trimEnd()
    .split('\n')
    .map((line) => (line ? `  ${line}` : line))
    .join('\n')
  return `${yaml({
    apiVersion: 'monitoring.coreos.com/v1',
    kind: 'PrometheusRule',
    metadata: { name: `${system}-alerts`, labels: { 'app.kubernetes.io/name': system } },
  })}\nspec:\n${groups}\n`
}

/** The Secrets a deploy must find, and the ones it makes only when their file is there. */
function secretLists(target: KubernetesTarget, services: readonly InfraService[]) {
  const required = services.filter(needsSecret).map((s) => s.name)
  if (target.kind === 'system') required.push(`${target.name}-shared`)
  const optional =
    target.kind === 'app' ? services.filter((s) => !needsSecret(s)).map((s) => s.name) : []
  return { required, optional }
}

/** The part of a deploy script that makes the Secrets from `secrets/<name>.env`. */
export function secretsShell(target: KubernetesTarget, services: readonly InfraService[]): string {
  const { required, optional } = secretLists(target, services)
  return `secrets="${required.join(' ')}"
optional_secrets="${optional.join(' ')}"
for name in $secrets $optional_secrets; do
  if [ -f "$here/secrets/$name.env" ]; then
    kubectl create secret generic "$name" -n "$namespace" --from-env-file="$here/secrets/$name.env" \\
      --dry-run=client -o yaml | kubectl apply -f -
  elif echo " $secrets " | grep -q " $name " && ! kubectl get secret "$name" -n "$namespace" >/dev/null 2>&1; then
    echo "The Secret '$name' is missing in $namespace: fill in $here/secrets/$name.env (from $name.env.example), or create it from your secret manager." >&2
    exit 1
  fi
done
`
}

/** `<dir>/secrets/*.env.example` (the keys of every Secret, never the values) and `<dir>/.gitignore`. */
export function secretFiles(
  target: KubernetesTarget,
  services: readonly InfraService[],
  dir: string,
): InfraFile[] {
  const files: InfraFile[] = []
  const system = target.kind === 'system'
  const shared = `${target.name}-shared`
  for (const service of services.filter((s) => needsSecret(s) || !system)) {
    const lines = [
      `# The keys of the Secret '${service.name}' (${dir}/deploy.sh makes it from secrets/${service.name}.env`,
      `# when that file is there; or create it from your secret manager). Never commit the .env file.`,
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
    if (!system && !service.env.some((v) => v.name === 'METRICS_TOKEN'))
      lines.push(
        '# The bearer token of /metrics, which Prometheus sends: openssl rand -hex 32',
        '# METRICS_TOKEN=',
      )
    const optional = service.env.filter((v) => !v.secret && !v.required)
    if (optional.length)
      lines.push(
        '# Optional settings with defaults (here, or in the overlay ConfigMap):',
        ...optional.map((v) => `# ${v.name}=`),
      )
    files.push({
      path: `${dir}/secrets/${service.name}.env.example`,
      content: `${lines.join('\n')}\n`,
    })
  }
  if (system)
    files.push({
      path: `${dir}/secrets/${shared}.env.example`,
      content: [
        `# The keys of the Secret '${shared}', which every service reads. Never commit the .env file.`,
        '# One secret for calls and messages between services, 32 characters or more: openssl rand -base64 32',
        'SERVICE_SECRET=',
        '# While rotating it: the old one, accepted until every service has the new one',
        '# SERVICE_SECRET_PREVIOUS=',
        target.broker === 'nats'
          ? '# The broker\nNATS_URL=nats://host:4222'
          : '# The broker: a Postgres database of its own, which every service reaches\nBROKER_DATABASE_URL=postgres://user:password@host:5432/broker',
        '# The bearer token of /metrics on every service, which Prometheus sends: openssl rand -hex 32',
        '# METRICS_TOKEN=',
        '',
      ].join('\n'),
    })
  files.push({
    path: `${dir}/.gitignore`,
    content:
      "# Written by 'tmn gen infra': secret values and deploy.sh's scratch files stay out of git.\nsecrets/*.env\n.deploy-*/\n",
  })
  return files
}

/** `<dir>/build.sh`: one image per service (`<registry>/<service>:<tag>`), or the app's image. */
export function buildScript(
  target: KubernetesTarget,
  services: readonly InfraService[],
  dir: string,
): InfraFile {
  const system = target.kind === 'system'
  const imageList = services
    .map((s) =>
      system
        ? `build ${s.name} -f infra/service.Dockerfile --build-arg SERVICE_PATH=${s.path} .`
        : `build ${s.name} .`,
    )
    .join('\n')
  const up = dir
    .split('/')
    .map(() => '..')
    .join('/')
  return {
    path: `${dir}/build.sh`,
    executable: true,
    content: `#!/bin/sh
# Written by 'tmn gen infra' for ${target.name}: builds ${system ? 'one image per service' : 'the image'}.
#   ${dir}/build.sh ghcr.io/acme/${target.name} v42 [--push]
set -eu
registry=\${1:?usage: build.sh <registry> <tag> [--push]}
tag=\${2:?usage: build.sh <registry> <tag> [--push]}
push=\${3:-}
cd "$(dirname "$0")/${up}"
build() {
  name=$1; shift
  ref="$registry/$name:$tag"
  docker build -t "$ref" "$@"
  if [ "$push" = "--push" ]; then docker push "$ref"; fi
}
${imageList}
`,
  }
}
