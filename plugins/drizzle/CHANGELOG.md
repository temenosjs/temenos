# @temenosjs/drizzle

## 0.1.1

### Patch Changes

- 827eb1d: Row-level security now fails closed on a reused pooled connection too. After a tenant's transaction, Postgres leaves `app.tenant_id` as `''` on that connection, and a request without a tenant could insert and read rows as tenant `''`. `tenantId()` and `tenantPolicy()` now treat `''` as no tenant. Run `tmn db generate` to get a migration with the new column default and policy.
- Updated dependencies [062b536]
- Updated dependencies [d134faa]
- Updated dependencies [f62823e]
  - temenos@0.2.0

## 0.1.0

### Minor Changes

- 781b511: First release of Temenos and its official plugins. Before 1.0 a minor release may change behaviour
  or the API; a patch release only fixes.

### Patch Changes

- Updated dependencies [781b511]
  - temenos@0.1.0
