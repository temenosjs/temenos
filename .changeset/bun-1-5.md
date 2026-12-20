---
'temenos': patch
---

Bun 1.5: `tmn new` and `tmn gen infra` write Dockerfiles on `oven/bun:1.5-slim`. Temenos still runs on Bun 1.2 and later, and new apps keep `@types/bun` `^1.4` (it installs 1.5 where allowed, and still installs under a 14-day minimum release age).
