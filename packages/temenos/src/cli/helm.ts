import { urlVariable } from '../services/names'
import type { InfraFile, InfraService } from './infra'
import {
  alertGroups,
  BUN_UID,
  buildScript,
  callsOutside,
  databaseName,
  GRACE_SECONDS,
  type KubernetesTarget,
  MONITORING_NAMESPACE,
  metricsSecret,
  needsSecret,
  PRESTOP_SECONDS,
  PRIVATE_RANGES,
  secretFiles,
  secretsShell,
  storePorts,
  type Yaml,
  yaml,
} from './k8s'

/**
 * `tmn gen infra --target helm`: the same deploy as `--target k8s` (ADR-129) as a Helm chart, for
 * teams whose clusters are run with Helm (ADR-131):
 *
 * - `infra/helm/<name>/`: the chart. Its templates are the same for every app; `values.yaml` holds
 *   what this system is made of (its services, their settings, their Secrets). Regenerated.
 * - `infra/helm/values.production.yaml`: the user's values (host, TLS, replicas): written once.
 * - `infra/helm/secrets/*.env.example`, `build.sh`, `deploy.sh` (`helm upgrade --install`).
 *
 * Migrations are a `pre-install,pre-upgrade` hook Job, so a failed one stops the release before
 * any pod changes (Argo CD runs Helm hooks as `PreSync`).
 */
export function helmFiles(
  target: KubernetesTarget,
  services: readonly InfraService[],
): InfraFile[] {
  const system = target.kind === 'system'
  const names = services.map((s) => s.name)
  const edge = system ? (names.includes('gateway') ? 'gateway' : undefined) : services[0]?.name
  const chart = `infra/helm/${target.name}`
  const header = (what: string) =>
    `# Written by 'tmn gen infra --target helm' for ${target.name}: ${what}.\n# Run it again after adding a service; set your values in infra/helm/values.production.yaml, not here.`

  const serviceValues: Record<string, Yaml> = {}
  for (const service of services) {
    const sqlite = service.database === 'sqlite'
    const dataDir = system ? `/app/${service.path}/data` : '/app/data'
    const config: Record<string, string> = system ? { SERVICE_NAME: service.name } : {}
    // behind the ingress controller (or the Gateway), one proxy (ADR-152)
    if (service.name === edge) config.TRUST_PROXY = '1'
    for (const other of services)
      if (system && other.name !== service.name)
        config[urlVariable(other.name)] = `http://${other.name}`
    if (sqlite) config.DATABASE_URL = `file:${dataDir}/${databaseName(service.name)}.db`
    serviceValues[service.name] = {
      edge: service.name === edge,
      // its own Secret (database, Redis, secret settings): only this service reads it
      secret: needsSecret(service) || !system ? service.name : '',
      ...(needsSecret(service) || system ? {} : { secretOptional: true }),
      migrate: !service.migrates ? 'none' : sqlite ? 'init' : 'job',
      // what the isolation policy lets it reach: the ports of its database, Redis and the broker,
      // and whether it calls public addresses
      egressPorts: storePorts(target, service),
      internet: callsOutside(target, service),
      config,
      ...(sqlite
        ? {
            // SQLite is one file on one disk: one replica, the old one gone before the new starts
            persistence: { enabled: true, size: '1Gi', storageClass: '', mountPath: dataDir },
          }
        : {}),
    }
  }

  const values: Yaml = {
    image: { registry: '', tag: '', pullPolicy: 'IfNotPresent' },
    imagePullSecrets: [],
    sharedSecret: system ? `${target.name}-shared` : '',
    config: {},
    replicas: 2,
    autoscaling: {
      enabled: true,
      minReplicas: 2,
      maxReplicas: 10,
      targetCPUUtilizationPercentage: 70,
    },
    podDisruptionBudget: { enabled: true, maxUnavailable: 1 },
    resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '512Mi' } },
    terminationGracePeriodSeconds: GRACE_SECONDS,
    preStopSeconds: PRESTOP_SECONDS,
    podSecurityContext: {
      runAsNonRoot: true,
      runAsUser: BUN_UID,
      runAsGroup: BUN_UID,
      fsGroup: BUN_UID,
      seccompProfile: { type: 'RuntimeDefault' },
    },
    securityContext: {
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      capabilities: { drop: ['ALL'] },
    },
    topologySpread: true,
    podAnnotations: {},
    podLabels: {},
    priorityClassName: '',
    nodeSelector: {},
    tolerations: [],
    affinity: {},
    migrations: { backoffLimit: 2, activeDeadlineSeconds: 1800 },
    ingress: {
      enabled: Boolean(edge),
      className: '',
      host: '',
      annotations: {},
      tls: [],
    },
    httpRoute: { enabled: false, parentRefs: [{ name: 'public' }], hostnames: [] },
    networkPolicy: {
      enabled: true,
      monitoringNamespace: MONITORING_NAMESPACE,
      extraIngress: [],
      // nothing in or out of the namespace unless a policy allows it (needs a network plugin
      // that enforces NetworkPolicy); every pod of the namespace is covered
      isolation: {
        enabled: true,
        // services may call public addresses (their providers); false: only DNS, the services and the stores
        internet: true,
        privateRanges: [...PRIVATE_RANGES],
        extraEgress: [],
      },
    },
    serviceMonitor: {
      enabled: false,
      interval: '30s',
      scrapeTimeout: '5s',
      labels: {},
      tokenSecret: { name: metricsSecret(target, services), key: 'METRICS_TOKEN' },
    },
    prometheusRule: { enabled: false, labels: {} },
    services: serviceValues,
  }

  const files: InfraFile[] = [
    {
      path: `${chart}/Chart.yaml`,
      content: `${header('the chart')}
apiVersion: v2
name: ${target.name}
description: ${JSON.stringify(system ? `The ${target.name} system of services` : `The ${target.name} app`)}
type: application
# The chart's own version; the image tag is set per deploy (image.tag)
version: 0.1.0
kubeVersion: ">=1.27.0-0"
`,
    },
    {
      path: `${chart}/.helmignore`,
      content: "# Written by 'tmn gen infra --target helm'.\n.DS_Store\n*.swp\n*.bak\n*.tmp\n",
    },
    {
      path: `${chart}/values.yaml`,
      content: `${header('the defaults of every value')}
# image.registry and image.tag are set per deploy: deploy.sh <registry> <tag>.
# services.<name>.resources, .autoscaling, .replicas, .config, .podAnnotations override the
# values of the same name above for one service.
${yaml(values)}
`,
    },
    {
      path: `${chart}/files/temenos-alerts.yml`,
      content: `${header('the alerts of temenos/ops/prometheus/temenos-alerts.yml')}\n${alertGroups()}`,
    },
    ...chartTemplates(target.name).map((t) => ({
      path: `${chart}/templates/${t.name}`,
      content: `{{- /*\n${header(t.what)}\n*/ -}}\n${t.content}`,
    })),
  ]

  const first = services[0]?.name ?? 'api'
  files.push({
    path: 'infra/helm/values.production.yaml',
    once: true,
    content: `# The production values of ${target.name}. This file is yours: it is written once and never again,
# so set the host, TLS, replicas, resources and settings here, over the chart's values.yaml.
#   helm template ${target.name} infra/helm/${target.name} -f infra/helm/values.production.yaml --set image.registry=r --set image.tag=t
#   infra/helm/deploy.sh <registry> <tag>        # helm upgrade --install, migrations first
${
  edge
    ? `ingress:
  enabled: true
  # className: nginx
  # host: api.example.com
  # annotations:
  #   cert-manager.io/cluster-issuer: letsencrypt
  # tls:
  #   - hosts: [api.example.com]
  #     secretName: ${target.name}-tls

# The Gateway API in place of the Ingress:
# httpRoute:
#   enabled: true
#   parentRefs: [{ name: public, namespace: gateway }]
#   hostnames: [api.example.com]
`
    : ''
}
networkPolicy:
  enabled: true
  # monitoringNamespace: monitoring   # where Prometheus runs
  # Nothing gets in or out of the namespace unless a policy allows it: services reach DNS, each
  # other, their stores by port and public addresses. Turn it off when the namespace holds other
  # workloads, or the cluster's network plugin does not enforce NetworkPolicy.
  # isolation:
  #   enabled: false
  #   internet: false                  # no service calls out to the internet
  #   extraEgress: []                  # more egress rules for every service
# A store on another port, per service:
# services:
#   <name>:
#     egressPorts: [6432, 6379]

# The Prometheus operator (kube-prometheus-stack): scrape /metrics, load the alerts
# serviceMonitor:
#   enabled: true
#   labels: { release: kube-prometheus-stack }
# prometheusRule:
#   enabled: true
#   labels: { release: kube-prometheus-stack }

# Settings that are not secret, for every service (secrets go in the Secrets, see secrets/):
# config:
#   LOG_LEVEL: info

# One service: more instances, more memory, its own settings
# services:
#   ${first}:
#     autoscaling: { minReplicas: 3, maxReplicas: 30 }
#     resources: { requests: { cpu: 250m, memory: 512Mi }, limits: { memory: 1Gi } }
#     config: { LOG_LEVEL: debug }
`,
  })

  files.push(
    ...secretFiles(target, services, 'infra/helm'),
    buildScript(target, services, 'infra/helm'),
  )
  files.push({
    path: 'infra/helm/deploy.sh',
    executable: true,
    content: `#!/bin/sh
# Written by 'tmn gen infra --target helm' for ${target.name}: migrates, then rolls out.
#   infra/helm/deploy.sh ghcr.io/acme/${target.name} v42 [values]   (values: default production)
# 1. the namespace and the Secrets (from secrets/<name>.env when the file is there)
# 2. helm upgrade --install: the migration Jobs run first (a hook), and a failed one stops the
#    release before any pod changes; then it waits for every rollout
set -eu
registry=\${1:?usage: deploy.sh <registry> <tag> [values]}
tag=\${2:?usage: deploy.sh <registry> <tag> [values]}
values=\${3:-production}
here=$(cd "$(dirname "$0")" && pwd)
namespace=\${NAMESPACE:-${target.name}}
release=\${RELEASE:-${target.name}}

kubectl create namespace "$namespace" --dry-run=client -o yaml | kubectl apply -f -
${secretsShell(target, services)}
helm upgrade --install "$release" "$here/${target.name}" -n "$namespace" \\
  -f "$here/values.$values.yaml" \\
  --set-string image.registry="$registry" --set-string image.tag="$tag" \\
  --history-max 10 --wait --timeout 15m
`,
  })
  return files
}

/** The chart's templates: the same text for every system (only the chart's name differs). */
function chartTemplates(chartName: string): { name: string; what: string; content: string }[] {
  return [
    {
      name: '_helpers.tpl',
      what: 'helpers',
      content: `{{/* Labels of every object (with the selector, or the instance label, beside them) */}}
{{- define "temenos.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: {{ .Chart.Name }}
{{- end }}

{{/* The selector of one service's server pods: (list $ $name) */}}
{{- define "temenos.selector" -}}
app.kubernetes.io/name: {{ index . 1 }}
app.kubernetes.io/component: server
app.kubernetes.io/instance: {{ (index . 0).Release.Name }}
{{- end }}

{{/* The image of one service: (list $ $name $svc) */}}
{{- define "temenos.image" -}}
{{- $root := index . 0 }}{{- $name := index . 1 }}{{- $svc := index . 2 }}
{{- $registry := required "image.registry is not set: deploy.sh <registry> <tag>, or --set image.registry=ghcr.io/acme/app" $root.Values.image.registry }}
{{- $tag := required "image.tag is not set: deploy.sh <registry> <tag>, or --set image.tag=v42" $root.Values.image.tag }}
{{- printf "%s/%s:%s" (trimSuffix "/" $registry) ($svc.image | default $name) ($svc.tag | default $tag) }}
{{- end }}

{{/* One value of a service, or the chart-wide one: (list $ $svc "resources") */}}
{{- define "temenos.value" -}}
{{- $root := index . 0 }}{{- $svc := index . 1 }}{{- $key := index . 2 }}
{{- toYaml (mergeOverwrite (deepCopy (get $root.Values $key | default dict)) (get $svc $key | default dict)) }}
{{- end }}

{{/* The settings of one service, as ConfigMap data: (list $ $name $svc) */}}
{{- define "temenos.config" -}}
{{- $root := index . 0 }}{{- $svc := index . 2 }}
{{- $config := mergeOverwrite (dict "NODE_ENV" "production" "PORT" "3000") (deepCopy ($root.Values.config | default dict)) (deepCopy ($svc.config | default dict)) }}
{{- range $key, $value := $config }}
{{ $key }}: {{ $value | toString | quote }}
{{- end }}
{{- end }}

{{/* The volumes of one service: (list $ $name $svc) */}}
{{- define "temenos.volumes" -}}
{{- $svc := index . 2 }}
- name: tmp
  emptyDir: {}
{{- if and $svc.persistence $svc.persistence.enabled }}
- name: data
  persistentVolumeClaim:
    claimName: {{ index . 1 }}-data
{{- end }}
{{- end }}

{{- define "temenos.volumeMounts" -}}
{{- $svc := index . 2 }}
- name: tmp
  mountPath: /tmp
{{- if and $svc.persistence $svc.persistence.enabled }}
- name: data
  mountPath: {{ $svc.persistence.mountPath }}
{{- end }}
{{- end }}

{{/* The container that runs 'tmn db migrate', with only the service's own Secret: (list $ $name $svc) */}}
{{- define "temenos.migrate" -}}
{{- $root := index . 0 }}{{- $svc := index . 2 }}
- name: migrate
  image: {{ include "temenos.image" . }}
  imagePullPolicy: {{ $root.Values.image.pullPolicy }}
  command: [bun, run, tmn, db, migrate]
  env:
    - name: NODE_ENV
      value: production
    {{- if and $svc.persistence $svc.persistence.enabled $svc.config.DATABASE_URL }}
    # the SQLite file's address is a setting, not a secret
    - name: DATABASE_URL
      value: {{ $svc.config.DATABASE_URL | quote }}
    {{- end }}
  {{- with $svc.secret }}
  envFrom:
    - secretRef:
        name: {{ . }}
        {{- if $svc.secretOptional }}
        optional: true
        {{- end }}
  {{- end }}
  resources: {{- include "temenos.value" (list $root $svc "resources") | nindent 4 }}
  securityContext: {{- toYaml $root.Values.securityContext | nindent 4 }}
  volumeMounts: {{- include "temenos.volumeMounts" . | nindent 4 }}
{{- end }}
`,
    },
    {
      name: 'service-account.yaml',
      what: 'one ServiceAccount per service, with no token',
      content: `{{- range $name, $svc := .Values.services }}
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: {{ $name }}
  labels:
    {{- include "temenos.labels" $ | nindent 4 }}
    {{- include "temenos.selector" (list $ $name) | nindent 4 }}
automountServiceAccountToken: false
{{- end }}
`,
    },
    {
      name: 'configmap.yaml',
      what: 'the settings of each service that are not secret',
      content: `{{- range $name, $svc := .Values.services }}
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ $name }}
  labels:
    {{- include "temenos.labels" $ | nindent 4 }}
    {{- include "temenos.selector" (list $ $name) | nindent 4 }}
data:
  {{- include "temenos.config" (list $ $name $svc) | indent 2 }}
{{- end }}
`,
    },
    {
      name: 'deployment.yaml',
      what: 'one Deployment per service',
      content: `{{- range $name, $svc := .Values.services }}
{{- $sqlite := and $svc.persistence $svc.persistence.enabled }}
{{- $autoscaling := mergeOverwrite (deepCopy $.Values.autoscaling) ($svc.autoscaling | default dict) }}
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ $name }}
  labels:
    {{- include "temenos.labels" $ | nindent 4 }}
    {{- include "temenos.selector" (list $ $name) | nindent 4 }}
spec:
  {{- if $sqlite }}
  replicas: 1
  {{- else if not $autoscaling.enabled }}
  replicas: {{ $svc.replicas | default $.Values.replicas }}
  {{- end }}
  revisionHistoryLimit: 5
  selector:
    matchLabels:
      {{- include "temenos.selector" (list $ $name) | nindent 6 }}
  strategy:
    {{- if $sqlite }}
    type: Recreate
    {{- else }}
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 25%
      maxUnavailable: 0
    {{- end }}
  template:
    metadata:
      labels:
        {{- include "temenos.labels" $ | nindent 8 }}
        {{- include "temenos.selector" (list $ $name) | nindent 8 }}
        {{- with (mergeOverwrite (deepCopy $.Values.podLabels) ($svc.podLabels | default dict)) }}
        {{- toYaml . | nindent 8 }}
        {{- end }}
      annotations:
        # a change of settings rolls the pods
        checksum/config: {{ include "temenos.config" (list $ $name $svc) | sha256sum }}
        {{- with (mergeOverwrite (deepCopy $.Values.podAnnotations) ($svc.podAnnotations | default dict)) }}
        {{- toYaml . | nindent 8 }}
        {{- end }}
    spec:
      serviceAccountName: {{ $name }}
      automountServiceAccountToken: false
      {{- with $.Values.imagePullSecrets }}
      imagePullSecrets:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      {{- with $.Values.priorityClassName }}
      priorityClassName: {{ . }}
      {{- end }}
      terminationGracePeriodSeconds: {{ $.Values.terminationGracePeriodSeconds }}
      securityContext:
        {{- toYaml $.Values.podSecurityContext | nindent 8 }}
      {{- if and $.Values.topologySpread (not $sqlite) }}
      topologySpreadConstraints:
        {{- range list "kubernetes.io/hostname" "topology.kubernetes.io/zone" }}
        - maxSkew: 1
          topologyKey: {{ . }}
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              {{- include "temenos.selector" (list $ $name) | nindent 14 }}
        {{- end }}
      {{- end }}
      {{- with $.Values.nodeSelector }}
      nodeSelector:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      {{- with $.Values.tolerations }}
      tolerations:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      {{- with $.Values.affinity }}
      affinity:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      {{- if and $sqlite (eq $svc.migrate "init") }}
      # with SQLite the one replica migrates its own file before it starts
      initContainers:
        {{- include "temenos.migrate" (list $ $name $svc) | nindent 8 }}
      {{- end }}
      containers:
        - name: {{ $name }}
          image: {{ include "temenos.image" (list $ $name $svc) }}
          imagePullPolicy: {{ $.Values.image.pullPolicy }}
          ports:
            - name: http
              containerPort: 3000
          envFrom:
            - configMapRef:
                name: {{ $name }}
            {{- with $svc.secret }}
            - secretRef:
                name: {{ . }}
                {{- if $svc.secretOptional }}
                optional: true
                {{- end }}
            {{- end }}
            {{- with $.Values.sharedSecret }}
            - secretRef:
                name: {{ . }}
            {{- end }}
          resources:
            {{- include "temenos.value" (list $ $svc "resources") | nindent 12 }}
          startupProbe:
            httpGet:
              path: /health
              port: http
            periodSeconds: 2
            failureThreshold: 30
          livenessProbe:
            httpGet:
              path: /health
              port: http
            periodSeconds: 10
            timeoutSeconds: 3
            failureThreshold: 3
          readinessProbe:
            httpGet:
              path: /ready
              port: http
            periodSeconds: 5
            timeoutSeconds: 3
            failureThreshold: 2
          lifecycle:
            preStop:
              exec:
                command: [sleep, {{ $.Values.preStopSeconds | quote }}]
          securityContext:
            {{- toYaml $.Values.securityContext | nindent 12 }}
          volumeMounts:
            {{- include "temenos.volumeMounts" (list $ $name $svc) | nindent 12 }}
      volumes:
        {{- include "temenos.volumes" (list $ $name $svc) | nindent 8 }}
{{- end }}
`,
    },
    {
      name: 'service.yaml',
      what: 'one Service per service, port 80 to the pods',
      content: `{{- range $name, $svc := .Values.services }}
---
apiVersion: v1
kind: Service
metadata:
  name: {{ $name }}
  labels:
    {{- include "temenos.labels" $ | nindent 4 }}
    {{- include "temenos.selector" (list $ $name) | nindent 4 }}
spec:
  selector:
    {{- include "temenos.selector" (list $ $name) | nindent 4 }}
  ports:
    - name: http
      port: 80
      targetPort: http
{{- end }}
`,
    },
    {
      name: 'autoscaling.yaml',
      what: 'autoscalers and disruption budgets',
      content: `{{- range $name, $svc := .Values.services }}
{{- if not (and $svc.persistence $svc.persistence.enabled) }}
{{- $autoscaling := mergeOverwrite (deepCopy $.Values.autoscaling) ($svc.autoscaling | default dict) }}
{{- if $autoscaling.enabled }}
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: {{ $name }}
  labels:
    {{- include "temenos.labels" $ | nindent 4 }}
    {{- include "temenos.selector" (list $ $name) | nindent 4 }}
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: {{ $name }}
  minReplicas: {{ $autoscaling.minReplicas }}
  maxReplicas: {{ $autoscaling.maxReplicas }}
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: {{ $autoscaling.targetCPUUtilizationPercentage }}
{{- end }}
{{- if $.Values.podDisruptionBudget.enabled }}
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: {{ $name }}
  labels:
    {{- include "temenos.labels" $ | nindent 4 }}
    {{- include "temenos.selector" (list $ $name) | nindent 4 }}
spec:
  maxUnavailable: {{ $.Values.podDisruptionBudget.maxUnavailable }}
  unhealthyPodEvictionPolicy: AlwaysAllow
  selector:
    matchLabels:
      {{- include "temenos.selector" (list $ $name) | nindent 6 }}
{{- end }}
{{- end }}
{{- end }}
`,
    },
    {
      name: 'persistence.yaml',
      what: 'the volume of each SQLite service (kept when the release is uninstalled)',
      content: `{{- range $name, $svc := .Values.services }}
{{- if and $svc.persistence $svc.persistence.enabled }}
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: {{ $name }}-data
  labels:
    {{- include "temenos.labels" $ | nindent 4 }}
    {{- include "temenos.selector" (list $ $name) | nindent 4 }}
  annotations:
    helm.sh/resource-policy: keep
spec:
  accessModes: [ReadWriteOnce]
  {{- with $svc.persistence.storageClass }}
  storageClassName: {{ . }}
  {{- end }}
  resources:
    requests:
      storage: {{ $svc.persistence.size }}
{{- end }}
{{- end }}
`,
    },
    {
      name: 'migrations.yaml',
      what: 'the migration Jobs, run before every install and upgrade',
      content: `{{- range $name, $svc := .Values.services }}
{{- if eq $svc.migrate "job" }}
---
apiVersion: batch/v1
kind: Job
metadata:
  name: {{ $name }}-migrate
  labels:
    {{- include "temenos.labels" $ | nindent 4 }}
    app.kubernetes.io/instance: {{ $.Release.Name }}
    app.kubernetes.io/name: {{ $name }}
    app.kubernetes.io/component: migration
  annotations:
    # before any pod changes; a failed migration fails the release and changes nothing else
    helm.sh/hook: pre-install,pre-upgrade
    helm.sh/hook-weight: "0"
    # the last run stays for its logs until the next one
    helm.sh/hook-delete-policy: before-hook-creation
spec:
  backoffLimit: {{ $.Values.migrations.backoffLimit }}
  activeDeadlineSeconds: {{ $.Values.migrations.activeDeadlineSeconds }}
  template:
    metadata:
      labels:
        {{- include "temenos.labels" $ | nindent 8 }}
        app.kubernetes.io/instance: {{ $.Release.Name }}
        app.kubernetes.io/name: {{ $name }}
        app.kubernetes.io/component: migration
    spec:
      restartPolicy: Never
      automountServiceAccountToken: false
      {{- with $.Values.imagePullSecrets }}
      imagePullSecrets:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      securityContext:
        {{- toYaml $.Values.podSecurityContext | nindent 8 }}
      containers:
        {{- include "temenos.migrate" (list $ $name $svc) | nindent 8 }}
      volumes:
        {{- include "temenos.volumes" (list $ $name $svc) | nindent 8 }}
{{- end }}
{{- end }}
`,
    },
    {
      name: 'ingress.yaml',
      what: 'the public entry: an Ingress or an HTTPRoute to the edge service',
      content: `{{- $edge := "" }}
{{- range $name, $svc := .Values.services }}{{ if $svc.edge }}{{ $edge = $name }}{{ end }}{{ end }}
{{- if and $edge .Values.httpRoute.enabled }}
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: {{ .Chart.Name }}
  labels:
    {{- include "temenos.labels" . | nindent 4 }}
    app.kubernetes.io/instance: {{ .Release.Name }}
spec:
  parentRefs:
    {{- toYaml .Values.httpRoute.parentRefs | nindent 4 }}
  {{- with .Values.httpRoute.hostnames }}
  hostnames:
    {{- toYaml . | nindent 4 }}
  {{- end }}
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /
      backendRefs:
        - name: {{ $edge }}
          port: 80
{{- else if and $edge .Values.ingress.enabled }}
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: {{ .Chart.Name }}
  labels:
    {{- include "temenos.labels" . | nindent 4 }}
    app.kubernetes.io/instance: {{ .Release.Name }}
  {{- with .Values.ingress.annotations }}
  annotations:
    {{- toYaml . | nindent 4 }}
  {{- end }}
spec:
  {{- with .Values.ingress.className }}
  ingressClassName: {{ . }}
  {{- end }}
  {{- with .Values.ingress.tls }}
  tls:
    {{- toYaml . | nindent 4 }}
  {{- end }}
  rules:
    - {{- with .Values.ingress.host }}
      host: {{ . | quote }}
      {{- end }}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: {{ $edge }}
                port:
                  name: http
{{- end }}
`,
    },
    {
      name: 'network-policies.yaml',
      what: 'who may call each service',
      content: `{{- if .Values.networkPolicy.enabled }}
{{- range $name, $svc := .Values.services }}
---
# {{ $name }} takes traffic from the system's own pods and Prometheus{{ if $svc.edge }}, and as the edge from anywhere{{ end }}
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ $name }}
  labels:
    {{- include "temenos.labels" $ | nindent 4 }}
    {{- include "temenos.selector" (list $ $name) | nindent 4 }}
spec:
  podSelector:
    matchLabels:
      {{- include "temenos.selector" (list $ $name) | nindent 6 }}
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector:
            matchLabels:
              app.kubernetes.io/part-of: {{ $.Chart.Name }}
              app.kubernetes.io/instance: {{ $.Release.Name }}
      ports:
        - port: http
          protocol: TCP
    {{- with $.Values.networkPolicy.monitoringNamespace }}
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: {{ . }}
      ports:
        - port: http
          protocol: TCP
    {{- end }}
    {{- if $svc.edge }}
    - ports:
        - port: http
          protocol: TCP
    {{- end }}
    {{- with $.Values.networkPolicy.extraIngress }}
    {{- toYaml . | nindent 4 }}
    {{- end }}
{{- end }}
{{- if .Values.networkPolicy.isolation.enabled }}
---
# nothing in or out of the namespace unless a policy allows it
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ .Chart.Name }}-default-deny
  labels:
    {{- include "temenos.labels" . | nindent 4 }}
spec:
  podSelector: {}
  policyTypes: [Ingress, Egress]
---
# every pod of the release reaches DNS and the services
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ .Chart.Name }}-internal
  labels:
    {{- include "temenos.labels" . | nindent 4 }}
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/part-of: {{ .Chart.Name }}
      app.kubernetes.io/instance: {{ .Release.Name }}
  policyTypes: [Egress]
  egress:
    - ports:
        - port: 53
          protocol: UDP
        - port: 53
          protocol: TCP
    - to:
        - podSelector:
            matchLabels:
              app.kubernetes.io/part-of: {{ .Chart.Name }}
              app.kubernetes.io/instance: {{ .Release.Name }}
      ports:
        - port: 3000
          protocol: TCP
{{- range $name, $svc := .Values.services }}
{{- $internet := and $svc.internet $.Values.networkPolicy.isolation.internet }}
{{- if or $svc.egressPorts $internet $.Values.networkPolicy.isolation.extraEgress }}
---
# {{ $name }} (and its migration Job) reaches its stores by port{{ if $internet }}, and public addresses{{ end }}
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ $name }}-egress
  labels:
    {{- include "temenos.labels" $ | nindent 4 }}
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: {{ $name }}
      app.kubernetes.io/instance: {{ $.Release.Name }}
  policyTypes: [Egress]
  egress:
    {{- with $svc.egressPorts }}
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except: [169.254.0.0/16]
        - namespaceSelector: {}
      ports:
        {{- range . }}
        - port: {{ . }}
          protocol: TCP
        {{- end }}
    {{- end }}
    {{- if $internet }}
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except: {{ toJson $.Values.networkPolicy.isolation.privateRanges }}
    {{- end }}
    {{- with $.Values.networkPolicy.isolation.extraEgress }}
    {{- toYaml . | nindent 4 }}
    {{- end }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}
`,
    },
    {
      name: 'monitoring.yaml',
      what: 'the ServiceMonitor and the alerts, for the Prometheus operator',
      content: `{{- if .Values.serviceMonitor.enabled }}
---
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: {{ .Chart.Name }}
  labels:
    {{- include "temenos.labels" . | nindent 4 }}
    app.kubernetes.io/instance: {{ .Release.Name }}
    {{- with .Values.serviceMonitor.labels }}
    {{- toYaml . | nindent 4 }}
    {{- end }}
spec:
  # one scrape job per service, named after it (the alerts group by job)
  jobLabel: app.kubernetes.io/name
  selector:
    matchLabels:
      app.kubernetes.io/part-of: {{ .Chart.Name }}
      app.kubernetes.io/instance: {{ .Release.Name }}
      app.kubernetes.io/component: server
  endpoints:
    - port: http
      path: /metrics
      interval: {{ .Values.serviceMonitor.interval }}
      scrapeTimeout: {{ .Values.serviceMonitor.scrapeTimeout }}
      {{- with .Values.serviceMonitor.tokenSecret }}
      {{- if .name }}
      authorization:
        type: Bearer
        credentials:
          name: {{ .name }}
          key: {{ .key }}
      {{- end }}
      {{- end }}
{{- end }}
{{- if .Values.prometheusRule.enabled }}
---
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: {{ .Chart.Name }}-alerts
  labels:
    {{- include "temenos.labels" . | nindent 4 }}
    app.kubernetes.io/instance: {{ .Release.Name }}
    {{- with .Values.prometheusRule.labels }}
    {{- toYaml . | nindent 4 }}
    {{- end }}
spec:
  {{- .Files.Get "files/temenos-alerts.yml" | fromYaml | toYaml | nindent 2 }}
{{- end }}
`,
    },
    {
      name: 'NOTES.txt',
      what: 'what helm prints after a deploy',
      content: `${chartName} is deployed to {{ .Release.Namespace }} ({{ .Values.image.registry }}, tag {{ .Values.image.tag }}).

  kubectl get pods -n {{ .Release.Namespace }} -l app.kubernetes.io/instance={{ .Release.Name }}
  kubectl logs -n {{ .Release.Namespace }} job/<service>-migrate      # the last migration
{{- if and .Values.ingress.enabled .Values.ingress.host }}
  https://{{ .Values.ingress.host }}/health
{{- end }}
`,
    },
  ]
}
