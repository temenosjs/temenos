#!/usr/bin/env bash
# The Kubernetes and Helm output of `tmn gen infra`, deployed for real on a kind cluster. The unit
# tests check the YAML; this checks that what a user gets actually rolls out and behaves:
#
#   a system written by the packed `tmn new system`: catalog (Postgres), loans (SQLite) and the
#   gateway (the edge), each with a resource and its migration, installed from tarballs
#   its images built with the generated build.sh and loaded into the cluster
#   --target k8s, deployed with the generated deploy.sh:
#     the migration Job ran, every rollout finished, every pod is Ready, /ready answers, the
#     migrated tables answer, NetworkPolicies: inside the system every service answers, from
#     another namespace only the gateway does, the `monitoring` namespace reads /metrics with the
#     token (and is refused without it)
#   --target helm, deployed with the generated deploy.sh into a new namespace and a new database:
#     the same checks, then an upgrade to a new image tag while a client calls the gateway the
#     whole time (no failed request), and a release whose migration fails stops before any pod
#     changes
#
# usage: bash scripts/k8s-smoke.sh   (needs Docker, kind, kubectl and helm)
#   K8S_SMOKE_CLUSTER       the kind cluster (default temenos-smoke); an existing one is used and kept
#   K8S_SMOKE_CNI=calico    install Calico (a cluster made with disableDefaultCNI) where kindnet does
#                           not enforce NetworkPolicies
#   K8S_SMOKE_KIND_PATCHES=1  the kubelet/containerd settings kind needs inside a container without
#                           cgroup v2 (not on CI runners)
#   K8S_SMOKE_KEEP=1        keep the cluster and the generated system (printed at the end)
#   DOCKER_SMOKE_CA         a PEM file for `bun install` inside the images, behind a proxy that re-signs TLS
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
OUT=$(mktemp -d)
CLUSTER=${K8S_SMOKE_CLUSTER:-temenos-smoke}
REGISTRY=localhost/shelf
POSTGRES_IMAGE=postgres:17-alpine
SYSTEM="$OUT/shelf"
CREATED_CLUSTER=0
export KUBECONFIG="$OUT/kubeconfig"

for tool in docker kind kubectl helm; do
  command -v "$tool" >/dev/null || { echo "k8s-smoke needs $tool on PATH"; exit 1; }
done

cleanup() {
  code=$?
  if [ "$code" != 0 ] && [ -s "$KUBECONFIG" ]; then
    echo "── what the cluster looked like"
    kubectl get pods,jobs,networkpolicies -A -o wide 2>/dev/null | grep -v kube-system || true
    for ns in shelf shelf-helm; do
      kubectl get events -n "$ns" --sort-by=.lastTimestamp 2>/dev/null | tail -20 || true
      for pod in $(kubectl get pods -n "$ns" -o name 2>/dev/null); do
        echo "── logs of $ns/$pod"
        kubectl logs -n "$ns" "$pod" --all-containers --tail=30 2>/dev/null || true
      done
    done
  fi
  if [ "${K8S_SMOKE_KEEP:-0}" = 1 ]; then
    echo "kept: the cluster '$CLUSTER' (KUBECONFIG=$KUBECONFIG) and the system in $SYSTEM"
  else
    [ "$CREATED_CLUSTER" = 1 ] && kind delete cluster --name "$CLUSTER" >/dev/null 2>&1
    for image in $(docker images --format '{{.Repository}}:{{.Tag}}' "$REGISTRY/*" 2>/dev/null); do
      docker image rm "$image" >/dev/null 2>&1 || true
    done
    rm -rf "$OUT"
  fi
  exit "$code"
}
trap cleanup EXIT

fail() { echo "  FAIL: $*"; exit 1; }

# `kind load` imports with the node's default snapshotter, which fails in some nested setups; the
# same import done by hand names it
load_image() {
  kind load docker-image --name "$CLUSTER" "$1" >/dev/null 2>&1 && return 0
  for node in $(kind get nodes --name "$CLUSTER"); do
    docker save --platform linux/amd64 "$1" |
      docker exec -i "$node" ctr -n k8s.io images import --snapshotter=overlayfs - >/dev/null
  done
}

echo "→ building and packing every package"
bun run build >/dev/null
mkdir "$OUT/tarballs"
for dir in packages/temenos plugins/*; do
  (cd "$dir" && bun pm pack --destination "$OUT/tarballs" >/dev/null)
done
TEMENOS_TGZ=$(ls "$OUT"/tarballs/temenos-[0-9]*.tgz)
mkdir "$OUT/cli"
printf '{ "private": true, "dependencies": { "temenos": "file:%s" } }\n' "$TEMENOS_TGZ" >"$OUT/cli/package.json"
(cd "$OUT/cli" && bun install >"$OUT/cli-install.log" 2>&1) || { cat "$OUT/cli-install.log"; exit 1; }

echo "→ tmn new system, three services, from the packed CLI"
cli() { bun "$OUT/cli/node_modules/.bin/tmn" "$@"; }
ok() { grep -q '"ok":true' || fail "tmn $*"; }
(cd "$OUT" && cli new system shelf --no-git --json | ok new system)
(cd "$SYSTEM" && cli gen service catalog --database postgres --auth none --queue none --yes --json | ok gen service catalog)
(cd "$SYSTEM" && cli gen service loans --database sqlite --auth none --queue none --yes --json | ok gen service loans)
(cd "$SYSTEM" && cli gen service gateway --database none --auth none --queue none --yes --json | ok gen service gateway)

# /metrics is off by default; the deploy reads its token (METRICS_TOKEN) from the shared Secret
for name in catalog loans gateway; do
  sed -i "s|^  service: { name: '$name' },$|&\n  ops: { metrics: true },|" "$SYSTEM/services/$name/src/app.ts"
  grep -q 'ops: { metrics: true }' "$SYSTEM/services/$name/src/app.ts" || fail "could not turn on /metrics in $name"
done

echo "→ installing the system from the tarballs"
# every temenos package resolves to its tarball, also as a dependency of another one (overrides);
# vendor/ is at the root, which the image build copies whole
mv "$OUT/tarballs" "$SYSTEM/vendor"
bun -e '
  const [root, ...tarballs] = process.argv.slice(1)
  const local = {}
  for (const path of tarballs) {
    const tgz = path.split("/").pop()
    const name = tgz.startsWith("temenosjs-") ? `@temenosjs/${tgz.slice(10).replace(/-\d.*$/, "")}` : "temenos"
    local[name] = `file:${root}/vendor/${tgz}`
  }
  const files = [`${root}/package.json`, ...["catalog", "loans", "gateway"].map((s) => `${root}/services/${s}/package.json`)]
  for (const file of files) {
    const pkg = await Bun.file(file).json()
    // relative to the package, so the paths hold inside the image too
    const depth = file === `${root}/package.json` ? "." : "../.."
    for (const field of ["dependencies", "devDependencies"])
      for (const name of Object.keys(pkg[field] ?? {}))
        if (local[name]) pkg[field][name] = local[name].replace(`file:${root}`, `file:${depth}`)
    if (depth === ".") pkg.overrides = Object.fromEntries(Object.entries(local).map(([k, v]) => [k, v.replace(`file:${root}`, "file:.")]))
    await Bun.write(file, JSON.stringify(pkg, null, 2))
  }
' "$SYSTEM" "$SYSTEM"/vendor/*.tgz
(cd "$SYSTEM" && bun install >"$OUT/install.log" 2>&1) || { cat "$OUT/install.log"; exit 1; }
tmn() { local dir=$1; shift; (cd "$SYSTEM/$dir" && bun "$SYSTEM/node_modules/.bin/tmn" "$@"); }

echo "→ a resource and its migration in each service with a database"
tmn services/catalog gen resource books --json | ok gen resource books
tmn services/catalog db generate --name init --json | ok db generate catalog
tmn services/loans gen resource loans --json | ok gen resource loans
DATABASE_URL=file:./generate.db tmn services/loans db generate --name init --json | ok db generate loans
rm -f "$SYSTEM"/services/loans/generate.db*

echo "→ tmn gen infra --target k8s and --target helm"
tmn . gen infra --target k8s --json | ok gen infra k8s
tmn . gen infra --target helm --json | ok gen infra helm

# what a user turns on for the Prometheus operator (its CRDs are installed in the cluster below)
sed -i 's|^  # - ../components/prometheus-operator |  - ../components/prometheus-operator   |' "$SYSTEM/infra/k8s/production/kustomization.yaml"
grep -q '^  - ../components/prometheus-operator' "$SYSTEM/infra/k8s/production/kustomization.yaml" || fail "could not turn on the prometheus-operator component"
printf 'serviceMonitor:\n  enabled: true\nprometheusRule:\n  enabled: true\n' >>"$SYSTEM/infra/helm/values.production.yaml"

echo "→ the images, with the generated build.sh"
if [ -n "${DOCKER_SMOKE_CA:-}" ]; then
  cp "$DOCKER_SMOKE_CA" "$SYSTEM/vendor/ca.crt"
  sed -i '0,/^WORKDIR \/app$/s||WORKDIR /app\nCOPY vendor/ca.crt /etc/smoke-ca.crt\nENV NODE_EXTRA_CA_CERTS=/etc/smoke-ca.crt|' "$SYSTEM/infra/service.Dockerfile"
fi
for attempt in 1 2 3; do
  "$SYSTEM/infra/k8s/build.sh" "$REGISTRY" smoke >"$OUT/build.log" 2>&1 && break
  [ "$attempt" = 3 ] && { tail -40 "$OUT/build.log"; exit 1; }
  echo "  build.sh failed (attempt $attempt), retrying in 30 s"
  sleep 30
done
docker pull -q "$POSTGRES_IMAGE" >/dev/null

echo "→ the kind cluster '$CLUSTER'"
if kind get clusters 2>/dev/null | grep -qx "$CLUSTER"; then
  kind get kubeconfig --name "$CLUSTER" >"$KUBECONFIG"
else
  {
    echo 'kind: Cluster'
    echo 'apiVersion: kind.x-k8s.io/v1alpha4'
    if [ "${K8S_SMOKE_CNI:-}" = calico ]; then printf 'networking:\n  disableDefaultCNI: true\n'; fi
    if [ "${K8S_SMOKE_KIND_PATCHES:-0}" = 1 ]; then
      printf 'containerdConfigPatches:\n  - |-\n    [plugins."io.containerd.cri.v1.runtime"]\n      restrict_oom_score_adj = true\n'
      printf 'kubeadmConfigPatches:\n  - |\n    kind: KubeletConfiguration\n    failCgroupV1: false\n'
    fi
  } >"$OUT/kind.yaml"
  CREATED_CLUSTER=1
  kind create cluster --name "$CLUSTER" --config "$OUT/kind.yaml" --kubeconfig "$KUBECONFIG" >/dev/null 2>&1 ||
    kind create cluster --name "$CLUSTER" --config "$OUT/kind.yaml" --kubeconfig "$KUBECONFIG"
  if [ "${K8S_SMOKE_CNI:-}" = calico ]; then
    version=v3.30.3
    for part in cni kube-controllers node; do
      docker pull -q "docker.io/calico/$part:$version" >/dev/null
      load_image "docker.io/calico/$part:$version"
    done
    curl -fsSL "https://raw.githubusercontent.com/projectcalico/calico/$version/manifests/calico.yaml" | kubectl apply -f - >/dev/null
    kubectl -n kube-system rollout status ds/calico-node --timeout=5m >/dev/null
  fi
fi
kubectl wait --for=condition=Ready node --all --timeout=5m >/dev/null
# the Prometheus operator's CRDs, so its ServiceMonitor and PrometheusRule are checked by the API server
crds=https://raw.githubusercontent.com/prometheus-operator/prometheus-operator/v0.96.0/example/prometheus-operator-crd
for crd in servicemonitors prometheusrules; do
  curl -fsSL "$crds/monitoring.coreos.com_$crd.yaml" | kubectl apply --server-side -f - >/dev/null
done
kubectl wait --for=condition=Established crd/servicemonitors.monitoring.coreos.com crd/prometheusrules.monitoring.coreos.com --timeout=60s >/dev/null
for name in catalog loans gateway; do load_image "$REGISTRY/$name:smoke"; done
load_image "$POSTGRES_IMAGE"

echo "→ Postgres in the cluster (namespace deps)"
kubectl create namespace deps --dry-run=client -o yaml | kubectl apply -f - >/dev/null
kubectl apply -n deps -f - >/dev/null <<EOF
apiVersion: apps/v1
kind: Deployment
metadata: { name: postgres }
spec:
  selector: { matchLabels: { app: postgres } }
  template:
    metadata: { labels: { app: postgres } }
    spec:
      containers:
        - name: postgres
          image: $POSTGRES_IMAGE
          imagePullPolicy: IfNotPresent
          args: ["-c", "max_connections=300"]
          env:
            - { name: POSTGRES_USER, value: shelf }
            - { name: POSTGRES_PASSWORD, value: shelf }
          readinessProbe:
            # over TCP: while it sets up, the image runs a temporary server on the socket only
            exec: { command: ["pg_isready", "-h", "127.0.0.1", "-U", "shelf"] }
            periodSeconds: 2
---
apiVersion: v1
kind: Service
metadata: { name: postgres }
spec:
  selector: { app: postgres }
  ports: [{ port: 5432 }]
EOF
kubectl rollout status -n deps deployment/postgres --timeout=5m >/dev/null
for db in catalog catalog_helm broker broker_helm; do
  kubectl exec -n deps deployment/postgres -- psql -U shelf -qc "create database $db" >/dev/null
done
PG=postgres://shelf:shelf@postgres.deps.svc.cluster.local:5432
METRICS_TOKEN=$(bun -e 'console.log(crypto.randomUUID().replaceAll("-", ""))')
secrets() { # <target> <catalog db> <broker db>
  local dir="$SYSTEM/infra/$1/secrets"
  printf 'DATABASE_URL=%s/%s\n' "$PG" "$2" >"$dir/catalog.env"
  printf 'SERVICE_SECRET=%s\nBROKER_DATABASE_URL=%s/%s\nMETRICS_TOKEN=%s\n' \
    "smoke-$(bun -e 'console.log(crypto.randomUUID())')" "$PG" "$3" "$METRICS_TOKEN" >"$dir/shelf-shared.env"
}

# a one-off pod that fetches a URL and prints the status (000: no answer), from the service image
# itself (bun is all it needs); labels decide what the NetworkPolicies let through
probe() { # <namespace> <labels> <url> [bearer token]
  local name="probe-$RANDOM"
  kubectl run "$name" -n "$1" --image="$REGISTRY/gateway:smoke" --image-pull-policy=Never --restart=Never \
    --labels="$2" --command -- bun -e '
      const [url, token] = process.argv.slice(1)
      const headers = token ? { authorization: `Bearer ${token}` } : {}
      const status = await fetch(url, { headers, signal: AbortSignal.timeout(5000) }).then((r) => r.status, () => 0)
      console.log(String(status).padStart(3, "0"))
    ' "$3" "${4:-}" >/dev/null
  kubectl wait -n "$1" --for=jsonpath='{.status.phase}'=Succeeded "pod/$name" --timeout=90s >/dev/null ||
    { kubectl describe -n "$1" "pod/$name" | tail -20; fail "the probe pod did not finish"; }
  kubectl logs -n "$1" "$name"
  kubectl delete pod -n "$1" "$name" --wait=false >/dev/null
}
expect_status() { # <want> <namespace> <labels> <url> [token]
  local want=$1 ns=$2 url=$4 got
  shift
  got=$(probe "$@")
  [ "$got" = "$want" ] || fail "$url from $ns answered $got, expected $want"
  echo "  ok: $url from $ns → $got"
}

checks() { # <namespace>
  local ns=$1
  kubectl create namespace outside --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  kubectl create namespace monitoring --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  kubectl wait -n "$ns" --for=condition=Ready pod -l app.kubernetes.io/component=server --timeout=5m >/dev/null
  for name in catalog loans gateway; do
    ready=$(kubectl get deployment "$name" -n "$ns" -o jsonpath='{.status.readyReplicas}/{.spec.replicas}')
    echo "  ok: $name ready $ready"
  done
  for kind in servicemonitor prometheusrule; do
    [ -n "$(kubectl get "$kind" -n "$ns" -o name)" ] || fail "no $kind in $ns"
  done
  echo "  ok: the ServiceMonitor and the PrometheusRule are in $ns"
  [ "$(kubectl get job catalog-migrate -n "$ns" -o jsonpath='{.status.succeeded}')" = 1 ] ||
    fail "the catalog-migrate Job did not succeed"
  echo "  ok: the catalog-migrate Job succeeded"
  # inside the system: every service, and the migrated tables
  # the labels of the system's own pods (Helm adds its release as instance)
  local inside="app.kubernetes.io/part-of=shelf,app.kubernetes.io/instance=shelf,app.kubernetes.io/name=probe"
  for name in catalog loans gateway; do expect_status 200 "$ns" "$inside" "http://$name.$ns/ready"; done
  expect_status 200 "$ns" "$inside" "http://catalog.$ns/books"
  expect_status 200 "$ns" "$inside" "http://loans.$ns/loans"
  # from another namespace: the edge only
  expect_status 200 outside run=probe "http://gateway.$ns/ready"
  expect_status 000 outside run=probe "http://catalog.$ns/ready"
  expect_status 000 outside run=probe "http://loans.$ns/ready"
  # Prometheus' namespace: /metrics, with the token
  expect_status 200 monitoring run=probe "http://catalog.$ns/metrics" "$METRICS_TOKEN"
  expect_status 401 monitoring run=probe "http://catalog.$ns/metrics"
  expect_status 200 monitoring run=probe "http://loans.$ns/metrics" "$METRICS_TOKEN"
  expect_status 000 outside run=probe "http://catalog.$ns/metrics" "$METRICS_TOKEN"
}

echo "→ --target k8s: infra/k8s/deploy.sh"
secrets k8s catalog broker
"$SYSTEM/infra/k8s/deploy.sh" "$REGISTRY" smoke >"$OUT/deploy-k8s.log" 2>&1 || { cat "$OUT/deploy-k8s.log"; fail "deploy.sh (k8s)"; }
checks shelf
kubectl delete namespace shelf --wait=false >/dev/null

echo "→ --target helm: infra/helm/deploy.sh (namespace shelf-helm, new databases)"
secrets helm catalog_helm broker_helm
NAMESPACE=shelf-helm "$SYSTEM/infra/helm/deploy.sh" "$REGISTRY" smoke >"$OUT/deploy-helm.log" 2>&1 || { cat "$OUT/deploy-helm.log"; fail "deploy.sh (helm)"; }
checks shelf-helm

echo "→ helm upgrade to a new tag while a client calls the gateway"
for name in catalog loans gateway; do
  docker tag "$REGISTRY/$name:smoke" "$REGISTRY/$name:smoke2"
  load_image "$REGISTRY/$name:smoke2"
done
kubectl run traffic -n outside --image="$REGISTRY/gateway:smoke" --image-pull-policy=Never --restart=Never \
  --labels=run=traffic --command -- bun -e '
    const end = Date.now() + Number(process.argv[1]) * 1000
    let ok = 0, failed = 0
    while (Date.now() < end) {
      const good = await fetch(process.argv[2], { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false)
      good ? ok++ : failed++
      await Bun.sleep(20)
    }
    console.log(`${ok} ${failed}`)
  ' 100 http://gateway.shelf-helm/ready >/dev/null
kubectl wait -n outside --for=condition=Ready pod/traffic --timeout=60s >/dev/null
sleep 3
NAMESPACE=shelf-helm "$SYSTEM/infra/helm/deploy.sh" "$REGISTRY" smoke2 >"$OUT/upgrade-helm.log" 2>&1 || { cat "$OUT/upgrade-helm.log"; fail "helm upgrade"; }
for name in catalog loans gateway; do
  image=$(kubectl get deployment "$name" -n shelf-helm -o jsonpath='{.spec.template.spec.containers[0].image}')
  [ "$image" = "$REGISTRY/$name:smoke2" ] || fail "$name runs $image after the upgrade"
done
kubectl wait -n outside --for=jsonpath='{.status.phase}'=Succeeded pod/traffic --timeout=4m >/dev/null
read -r served failed < <(kubectl logs -n outside traffic)
kubectl delete pod -n outside traffic --wait=false >/dev/null
[ "$served" -gt 100 ] || fail "only $served requests reached the gateway during the upgrade"
[ "$failed" = 0 ] || fail "$failed of $((served + failed)) requests to the gateway failed during the upgrade"
echo "  ok: every pod on the new tag; $served requests to the gateway during the upgrade, none failed"

echo "→ a release whose migration fails changes no pod"
before=$(kubectl get deployment catalog -n shelf-helm -o jsonpath='{.metadata.generation}')
printf 'DATABASE_URL=%s/no_such_database\n' "$PG" >"$SYSTEM/infra/helm/secrets/catalog.env"
if NAMESPACE=shelf-helm timeout 600 "$SYSTEM/infra/helm/deploy.sh" "$REGISTRY" smoke >"$OUT/fail-helm.log" 2>&1; then
  fail "the release went through although its migration could not reach its database"
fi
after=$(kubectl get deployment catalog -n shelf-helm -o jsonpath='{.metadata.generation}')
[ "$before" = "$after" ] || fail "the catalog Deployment changed ($before → $after) although the migration failed"
image=$(kubectl get deployment catalog -n shelf-helm -o jsonpath='{.spec.template.spec.containers[0].image}')
[ "$image" = "$REGISTRY/catalog:smoke2" ] || fail "catalog runs $image after the failed release"
echo "  ok: the release failed at its migration hook and catalog still runs smoke2"

echo "  ok: the Kubernetes and Helm output rolls out, answers, and keeps services apart on a real cluster"
