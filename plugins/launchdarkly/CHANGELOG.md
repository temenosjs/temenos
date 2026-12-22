# @temenosjs/launchdarkly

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
