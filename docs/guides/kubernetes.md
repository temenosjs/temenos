# Deploy to Kubernetes

`tmn gen infra --target k8s` writes the Kubernetes files for a single app or for a whole system of services: a Deployment, Service, autoscaler, disruption budget and migration Job for each one, an Ingress for the public entry, and two scripts that build the images and deploy them in the right order. The files are plain YAML that `kubectl` applies with its built-in kustomize: no other tool to install, and nothing in the cluster that you did not ask for. If your clusters are run with Helm, `tmn gen infra --target helm` writes the same deploy as a chart ([Helm](#helm)).

```bash
tmn gen infra --target k8s                         # in an app, or anywhere in a system
cp infra/k8s/secrets/library-api.env.example infra/k8s/secrets/library-api.env   # fill it in
infra/k8s/build.sh ghcr.io/acme/library v42 --push # build and push the images
infra/k8s/deploy.sh ghcr.io/acme/library v42       # migrations first, then the rollout
```

## What it writes

| File | Yours or generated | What it holds |
|---|---|---|
| `infra/k8s/base/<service>.yaml` | generated | ServiceAccount, ConfigMap, Deployment, Service, HorizontalPodAutoscaler, PodDisruptionBudget and the migration Job of one service |
| `infra/k8s/base/ingress.yaml` | generated | The public entry: the app, or the system's `gateway` service |
| `infra/k8s/base/kustomization.yaml` | generated | The list of the above, with `app.kubernetes.io/part-of` and `managed-by` labels |
| `infra/k8s/components/gateway-api/` | generated | An HTTPRoute in place of the Ingress, for clusters that use the Gateway API |
| `infra/k8s/components/network-policies/` | generated | Who may call each service ([Network policies](#network-policies)); on in a new overlay |
| `infra/k8s/components/prometheus-operator/` | generated | A `ServiceMonitor` and the alerts as a `PrometheusRule` ([Metrics and alerts](#metrics-and-alerts)) |
| `infra/k8s/production/kustomization.yaml` | **yours** | The overlay you deploy: namespace, host, TLS, replicas, resources, settings |
| `infra/k8s/secrets/<name>.env.example` | generated | The keys of each Secret, never the values |
| `infra/k8s/build.sh`, `infra/k8s/deploy.sh` | generated | Build and push the images; deploy them |
| `infra/service.Dockerfile` | generated (systems) | One image recipe for every service, built from the system's root |

In a single app the image is the app's own `Dockerfile` (from `tmn new`), and `infra/k8s/secrets/` is added to its `.dockerignore`.

Run it again after adding a service or a setting: generated files are written again, and a generated file you changed by hand (it no longer has the `tmn gen infra` line at the top) is skipped unless you pass `--force`. The overlay is written once and never touched again, so every change you make to the deploy goes there.

## What each service gets

Every Deployment is set up the way production clusters expect, so the defaults pass a security review and survive node drains:

| | |
|---|---|
| Probes | `startupProbe` and `livenessProbe` on `/health`, `readinessProbe` on `/ready` ([Operations](/guides/operations)). A service whose database is down stops taking traffic without being restarted |
| Shutdown | `preStop` waits 5 seconds while the endpoints are removed, then the app's own 30 second graceful shutdown runs; `terminationGracePeriodSeconds` is 45 ([Graceful shutdown](/guides/graceful-shutdown)) |
| Rollouts | `maxUnavailable: 0`, `maxSurge: 25%`: a new pod is ready before an old one goes |
| Scaling | An autoscaler from 2 to 10 replicas at 70 % CPU (the Deployment has no `replicas`, so a deploy never resets the autoscaler's count) |
| Disruptions | A PodDisruptionBudget of one pod at a time, with `unhealthyPodEvictionPolicy: AlwaysAllow` so a broken pod never blocks a node drain |
| Placement | Spread over nodes and zones when it can be |
| Resources | Requests `100m` CPU and `256Mi` memory, a `512Mi` memory limit, no CPU limit (it would only slow requests down) |
| Security | Non-root user `1000`, read-only root filesystem with a writable `/tmp`, no privilege escalation, every capability dropped, the runtime's default seccomp profile, no service account token |

The probes and the image are checked by the generator's tests; the image runs as it is with a read-only root filesystem.

## Settings and secrets

Each service reads its environment from three places:

- **Its ConfigMap** (generated): `NODE_ENV=production`, `PORT`, `TRUST_PROXY=1` on the service behind the ingress (so rate limits count each client, not the ingress controller), and in a system `SERVICE_NAME` and the address of every other service (`LOANS_URL=http://loans`).
- **Its Secret** (yours to create): `DATABASE_URL`, `REDIS_URL`, and every variable its env schema marks as secret or required. `infra/k8s/secrets/<service>.env.example` lists the keys.
- **In a system, the shared Secret** `<system>-shared`: `SERVICE_SECRET` and the broker's address (`BROKER_DATABASE_URL` or `NATS_URL`).

`deploy.sh` makes a Secret from `infra/k8s/secrets/<name>.env` when that file is there (the folder's `.gitignore` keeps it out of git, and the `.dockerignore` files keep it out of every image). If you keep secrets in a secret manager (External Secrets, Sealed Secrets, your cloud's), create the Secrets from it instead and leave the `.env` files out: `deploy.sh` checks that each one exists and stops with its name when one is missing.

Settings that are not secret, such as `LOG_LEVEL`, go in the overlay:

```yaml
# infra/k8s/production/kustomization.yaml
configMapGenerator:
  - name: loans
    behavior: merge
    literals:
      - LOG_LEVEL=debug
```

The databases, Redis and the broker are not in the files: in production they are a managed service or an operator of their own. Point the Secrets at them. In a system, each service has its own database ([Microservices](/guides/microservices)).

## Migrations

Migrations run once per deploy, before any new pod takes traffic, never at start: several replicas would otherwise race on the same migration.

- Each service with migrations gets a Job, `<service>-migrate`, that runs `tmn db migrate` with the same image and its Secret.
- When the app connects as a user that does not own the tables, put the owner's URL in the Secret as `MIGRATION_DATABASE_URL`: the Job migrates with it, and the app never reads it.
- `deploy.sh` deletes the previous Jobs, applies the new ones, waits for each to finish and prints the log of a failed one. A failed migration stops the deploy: nothing else was changed.
- The Jobs carry Argo CD's `PreSync` hook, so a GitOps sync runs them first too.
- A service on SQLite has one replica on a volume (`Recreate`, no autoscaler) and migrates in an init container before it starts.

Keep migrations backwards compatible (add, then remove in a later deploy), because the old pods serve traffic until the new ones are ready ([Deploy to production](/guides/deployment#migrate)).

## Deploying

```bash
infra/k8s/build.sh ghcr.io/acme/library-system v42 --push
infra/k8s/deploy.sh ghcr.io/acme/library-system v42            # the production overlay
infra/k8s/deploy.sh ghcr.io/acme/library-system v42 staging    # another overlay of yours
```

`build.sh` tags each image `<registry>/<service>:<tag>`. `deploy.sh`:

1. creates the namespace (the overlay's, or `NAMESPACE`) and the Secrets,
2. runs the migration Jobs and waits for them,
3. applies everything else with the images of this deploy,
4. waits for every rollout (`kubectl rollout status`).

Use an immutable tag per deploy, such as the commit SHA. To see what a deploy will apply, run `kubectl kustomize infra/k8s/production`.

With Argo CD or Flux, point the application at `infra/k8s/production` and set the images there (`images:` in the overlay, or your image updater).

## The public entry

The Ingress sends every path to the app, or to the system's `gateway` service: the other services are reachable only inside the cluster. Set the host, TLS and class in the overlay; the overlay has the patch ready to uncomment:

```yaml
patches:
  - target: { kind: Ingress, name: library-system }
    patch: |-
      - { op: add, path: /spec/ingressClassName, value: nginx }
      - { op: add, path: /spec/rules/0/host, value: api.example.com }
      - { op: add, path: /spec/tls, value: [{ hosts: [api.example.com], secretName: library-system-tls }] }
      - { op: add, path: /metadata/annotations, value: { cert-manager.io/cluster-issuer: letsencrypt } }
```

For the Gateway API, add `components: [../components/gateway-api]` to the overlay: it replaces the Ingress with an HTTPRoute whose `parentRefs` names a Gateway called `public`; patch it to the Gateway your cluster runs.

Behind an ingress the client's address is in `X-Forwarded-For`: set `security.trustProxy` in `createApp()` to the number of proxies in front of the app, or every request seems to come from the ingress and shares one rate limit ([Rate limiting](/guides/rate-limiting)).

## More instances, more memory

Change the overlay, not the base:

```yaml
patches:
  - target: { kind: HorizontalPodAutoscaler, name: loans }
    patch: |-
      - { op: replace, path: /spec/minReplicas, value: 3 }
      - { op: replace, path: /spec/maxReplicas, value: 30 }
  - target: { kind: Deployment, name: loans }
    patch: |-
      - { op: replace, path: /spec/template/spec/containers/0/resources/limits/memory, value: 1Gi }
```

Before running more than one instance, add a shared cache so rate limits, idempotency keys and the cache are the same on every pod ([Deploy to production](/guides/deployment#more-than-one-instance)); `tmn doctor` reports it.

## Network policies

The `network-policies` component gives every service a NetworkPolicy, and a new overlay turns it on. Each service then takes traffic on its `http` port only from:

- the pods of the same system (`app.kubernetes.io/part-of`), so services still call each other,
- the namespace Prometheus runs in (`monitoring` by default), so `/metrics` can be scraped,
- anyone, for the edge only (the app, or the system's `gateway`): the ingress controller or the Gateway runs in a namespace of its own.

Everything else, such as a pod in another namespace calling `catalog` directly, is refused. Policies need a network plugin that enforces them (Calico, Cilium, and most managed clusters); without one they change nothing.

The `network-isolation` component, also on in a new overlay, closes the rest. It adds a `default-deny` policy for the namespace (nothing in or out unless a policy allows it, for every pod in it) and says what the system may reach:

| Who | May reach |
|---|---|
| every pod of the system | DNS, and the other services on their port |
| each service and its migration Job (`<service>-egress`) | its database, Redis and the broker by their usual ports (5432, 3306, 27017, 6379, 4222), in the cluster or outside it, never a link-local address such as the cloud metadata address |
| each service except the system's `gateway` | public addresses (the providers it calls): no private range (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`), no metadata address |

So a service cannot open a connection to the Kubernetes API or to a machine of your private network on another port, and the gateway reaches only the services and the broker. A pod you add to the namespace that is not part of the system needs a policy of its own.

A store on another port, or a service that must not call out at all, is a patch in the overlay (it is there, commented):

```yaml
patches:
  - target: { kind: NetworkPolicy, name: catalog-egress }
    patch: |-
      - { op: remove, path: /spec/egress/1 }                                              # no public addresses
      - { op: add, path: /spec/egress/0/ports/-, value: { port: 6432, protocol: TCP } }   # a pooler on 6432
```

In the Helm chart the same is `networkPolicy.isolation` (`enabled`, `internet`, `privateRanges`, `extraEgress`) and, per service, `egressPorts` and `internet`.

When Prometheus runs in another namespace, patch it in the overlay (the patch is there, commented):

```yaml
patches:
  - target: { kind: NetworkPolicy, labelSelector: app.kubernetes.io/component=server }
    patch: |-
      - { op: replace, path: /spec/ingress/1/from/0/namespaceSelector/matchLabels/kubernetes.io~1metadata.name, value: observability }
```

An overlay written before these components existed does not have them: add `../components/network-policies` and `../components/network-isolation` to its `components` to turn them on. If that overlay patches every NetworkPolicy (`target: { kind: NetworkPolicy }`), give the patch the `labelSelector` shown above first, so it does not reach the new policies.

## Image names

The base manifests name each image `registry.invalid/<system>/<service>`, a name no registry serves, with `imagePullPolicy: IfNotPresent`. `deploy.sh <registry> <tag>` sets the real name and tag. If you apply the overlay yourself (Argo CD, Flux), name the images there, or the pods wait with a pull error instead of asking a public registry for a name that may belong to someone else:

```yaml
images:
  - { name: registry.invalid/library/catalog, newName: ghcr.io/acme/library/catalog, newTag: v42 }
```

## Metrics and alerts

Successful probe calls are logged at `debug`, so the pods' logs hold requests, not probes.

With `/metrics` turned on (`createApp({ ops: { metrics: true } })`, [Operations](/guides/operations#metrics)) and the Prometheus operator in the cluster (kube-prometheus-stack installs it), add the `prometheus-operator` component to the overlay:

```yaml
components:
  - ../components/network-policies
  - ../components/prometheus-operator
```

It adds:

- one `ServiceMonitor` for every service of the system: `/metrics` on the `http` port every 30 seconds, with `METRICS_TOKEN` from the shared Secret (in a single app, the app's Secret) as the bearer token. Each service is its own scrape `job`, named after it.
- the alerts that ship with Temenos JS (`temenos/ops/prometheus/temenos-alerts.yml`) as a `PrometheusRule`. They group by `job`, so one alert fires per service. See [Load and chaos testing](/guides/load-testing) for what each one means.

Put `METRICS_TOKEN` in the Secret (`openssl rand -hex 32`; the `.env.example` lists it). If your Prometheus picks objects by a label, such as `release: kube-prometheus-stack`, add it to both in the overlay.

## Helm

`tmn gen infra --target helm` writes the same deploy as a Helm chart, for teams whose clusters are run with Helm or a tool built on it:

```bash
tmn gen infra --target helm
cp infra/helm/secrets/library-api.env.example infra/helm/secrets/library-api.env   # fill it in
infra/helm/build.sh ghcr.io/acme/library v42 --push
infra/helm/deploy.sh ghcr.io/acme/library v42    # helm upgrade --install, migrations first
```

| File | Yours or generated | What it holds |
|---|---|---|
| `infra/helm/<name>/` | generated | The chart. Its templates are the same for every app; `values.yaml` lists the services, their settings and their Secrets |
| `infra/helm/values.production.yaml` | **yours** | Host, TLS, replicas, resources, settings, the Prometheus operator |
| `infra/helm/secrets/<name>.env.example` | generated | The keys of each Secret |
| `infra/helm/build.sh`, `infra/helm/deploy.sh` | generated | Build and push the images; create the Secrets and run `helm upgrade --install --wait` |

Everything in [What each service gets](#what-each-service-gets) is the same. What Helm changes:

- **Migrations are a hook** (`pre-install,pre-upgrade`): each `<service>-migrate` Job runs before any pod changes, and a failed one fails the release and changes nothing else. The last run stays for its logs until the next deploy. Argo CD runs Helm hooks before the sync too.
- **A change of settings restarts the pods**: each pod carries a checksum of its ConfigMap.
- **Values in one place**: the values you change most, in `values.production.yaml`:

```yaml
ingress:
  className: nginx
  host: api.example.com
  annotations: { cert-manager.io/cluster-issuer: letsencrypt }
  tls: [{ hosts: [api.example.com], secretName: library-tls }]
networkPolicy:
  monitoringNamespace: monitoring
serviceMonitor: { enabled: true, labels: { release: kube-prometheus-stack } }
prometheusRule: { enabled: true, labels: { release: kube-prometheus-stack } }
config:
  LOG_LEVEL: info                  # every service
services:
  loans:
    autoscaling: { minReplicas: 3, maxReplicas: 30 }
    resources: { requests: { cpu: 250m, memory: 512Mi }, limits: { memory: 1Gi } }
```

`httpRoute.enabled` puts an HTTPRoute in place of the Ingress. To see what a deploy will apply: `helm template <name> infra/helm/<name> -f infra/helm/values.production.yaml --set image.registry=ghcr.io/acme/library --set image.tag=v42`. The chart's resources keep the service names (`http://loans` in every service's settings), so deploy one release per namespace.

## Related

- [Deploy to production](/guides/deployment)
- [Health, readiness and metrics](/guides/operations)
- [Graceful shutdown](/guides/graceful-shutdown)
- [Microservices](/guides/microservices)
