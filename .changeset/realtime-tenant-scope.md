---
"temenos": minor
---

`realtime.publish()` stays in the current tenant (ADR-148). Inside a tenant's request, socket handler, job or listener, a message with no `to.tenantId` now reaches only that tenant's streams and sockets, `to: { userId }` included. Before, it reached every tenant's. To send to every tenant on purpose, use `to: { allTenants: true }`; `to: { tenantId }` still names a tenant outright. Apps without tenants are unchanged.
