---
"temenos": minor
"@temenosjs/posthog": minor
"@temenosjs/launchdarkly": minor
---

Feature flags from a dashboard (ADR-161): new plugins `@temenosjs/posthog` and `@temenosjs/launchdarkly` answer `flags.enabled()` and `flags.value()`; the code that declares and reads flags stays the same. `tmn add posthog` or `tmn add launchdarkly`. With no key, flags are still read from `FLAG_<NAME>` variables; when the service is down, the last known value or the declared default is used. For plugin authors: `FlagsProvider.evaluate` also gets the declared default, `envFlags()` is exported, `flagsContract` tests a provider, and the `Flags` contract is no longer experimental.
