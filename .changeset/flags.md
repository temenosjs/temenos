---
'temenos': minor
---

New `Flags` contract and feature flags: `defineFlag`, `flags.enabled/value`. With no plugin, values come from `FLAG_<NAME>` environment variables (on, off, `25%` rollout by user, or a string or number). An unknown flag or a failing provider gives the declared default. `memoryFlags` in `temenos/testing`.
