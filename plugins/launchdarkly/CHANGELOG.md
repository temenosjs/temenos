# @temenosjs/launchdarkly

## 1.1.1

### Patch Changes

- 2b4d54d: A `transaction()` three levels deep no longer waits forever on Prisma, Kysely and MongoDB, and neither does a `transaction()` in a test with `database: 'rollback'` there. Those databases have no nested transactions of their own, so the plugins give the inner one the outer one's handle, and Temenos took the two for the same and let it wait for itself.
  
  Every plugin's README now says how to use the plugin: what `tmn add` writes, how to get the credentials, a whole example, every option and environment variable, what happens when the service is down, and how to test. The code in them is tested.
- Updated dependencies [f761e0f]
- Updated dependencies [f761e0f]
- Updated dependencies [6c24363]
- Updated dependencies [6789286]
- Updated dependencies [f21791f]
- Updated dependencies [558bff4]
- Updated dependencies [11c46f8]
- Updated dependencies [2b4d54d]
- Updated dependencies [709dd55]
- Updated dependencies [af9560a]
- Updated dependencies [aebe1da]
- Updated dependencies [4ec68c5]
- Updated dependencies [f8034bb]
- Updated dependencies [75fc54a]
  - temenos@1.15.0

## 1.1.0

### Minor Changes

- 3a557f5: Feature flags from a dashboard (ADR-161): new plugins `@temenosjs/posthog` and `@temenosjs/launchdarkly` answer `flags.enabled()` and `flags.value()`; the code that declares and reads flags stays the same. `tmn add posthog` or `tmn add launchdarkly`. With no key, flags are still read from `FLAG_<NAME>` variables; when the service is down, the last known value or the declared default is used. For plugin authors: `FlagsProvider.evaluate` also gets the declared default, `envFlags()` is exported, `flagsContract` tests a provider, and the `Flags` contract is no longer experimental.

### Patch Changes

- Updated dependencies [2a0c6eb]
- Updated dependencies [3a557f5]
- Updated dependencies [dd3c652]
- Updated dependencies [c611d13]
- Updated dependencies [5fd9193]
- Updated dependencies [08d73dd]
- Updated dependencies [b8d9ba2]
- Updated dependencies [251ea14]
  - temenos@1.13.0
