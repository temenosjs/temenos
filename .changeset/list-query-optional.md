---
'temenos': patch
---

`listQuery`'s options accept an explicit `undefined` (`filter`, `sort`, `search`, `range`), so a
caller can pass an options object built with optional keys under `exactOptionalPropertyTypes`.
