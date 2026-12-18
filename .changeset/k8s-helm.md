---
"temenos": minor
---

`tmn gen infra --target helm` writes the Kubernetes deploy as a Helm chart (migrations as a pre-upgrade hook, values that stay yours). The Kubernetes output gains NetworkPolicies (only the system, Prometheus and, for the edge, the ingress reach a service) and a Prometheus operator component with a `ServiceMonitor` and the shipped alerts as a `PrometheusRule`. Fixed: a SQLite service's migration in Kubernetes had no `DATABASE_URL`.
