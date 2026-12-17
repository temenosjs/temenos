---
"temenos": minor
---

`tmn gen infra --target k8s` writes Kubernetes files for a system of services or a single app: a kustomize base per service (Deployment with `/health` and `/ready` probes, Service, autoscaler, disruption budget, hardened non-root pods, a migration Job), an overlay that stays yours, Secrets by reference, and `build.sh`/`deploy.sh` that run migrations before the rollout. Successful calls to `/health`, `/ready` and `/metrics` are now logged at `debug`, so probes do not fill the log.
