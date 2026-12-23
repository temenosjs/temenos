---
'temenos': patch
'@temenosjs/gateway': patch
'@temenosjs/drizzle': patch
---

Security fixes from the attack test against the OWASP lists (ADR-197).

- **A short `Host` header no longer changes which route answers.** With a `Host` of one to three characters, the first part of the path was skipped when the route was looked up. Every app should update.
- **A handler that returns a promise without `async` is always awaited,** so its failure gets the standard error answer, headers and log line.
- **Query values stay out of logs, error trackers and spans** when a database query fails.
- **Gateway: `health`, `ready`, `metrics`, `heap` and `internal` stay closed behind doubled slashes and encoded names.**
- **Messages: with `SERVICE_SECRET` set, a message that names a user without a valid signature goes to the dead-letter queue.** Read model replay runs each message in its tenant.
- **The site's `/api` route (`apiProxy`) writes `X-Forwarded-Host` itself** and takes the visitor's own only from a trusted proxy (`TRUST_PROXY` on the site). A site behind a proxy that changes `Host` needs `TRUST_PROXY`, or the site in `cors.origins`.
- **Calls between services do not follow redirects.**
- **Drizzle tenants:** a tenant without a schema is an error instead of reading `public`; schema names over 63 bytes are refused; `resource()` applies the tenant and never takes `tenantId` from the client; the app logs an error at start when its database role skips row-level security.
- **`audit.record({ hide })` covers `meta` and nested values.** Idempotency keys are kept per path.
- **`tmn gen infra`: service images no longer take `infra/helm/secrets` or `infra/k8s/secrets`.** If you built service images of a system with filled-in `.env` files there, run `tmn gen infra` again, rebuild, delete the old images and rotate those secrets. Credentials known only from `.env.example` go in the Secret; the development Compose file binds its ports to `127.0.0.1`.
- **`tmn`:** `tmn remove` refuses a lock file whose skill names are not plain names; `tmn dlq` and `tmn sagas` strip terminal control characters; a `tmn mcp` tool refuses a value that starts with a dash (it was read as a flag); smaller hardening.
