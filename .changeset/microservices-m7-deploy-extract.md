---
"temenos": minor
---

Deploying and splitting a system (ADR-118). `tmn build --all` builds every service of a workspace. `tmn gen infra --target compose` writes `infra/compose.yml` (each service with a migration job that runs before it, `/ready` health checks, a database per service, the broker and Redis when used, only the gateway published), one `infra/service.Dockerfile` built from the workspace root, and `infra/.env.example`; secrets stay references, and files you changed by hand are kept. `tmn extract <module>` moves a module of an app into a new service after checking nothing else uses its tables or inner files (`--check` only reports), and writes `EXTRACTED.md`, the plan for moving the data by hand. The AI kit gains the `temenos-microservices` skill.
