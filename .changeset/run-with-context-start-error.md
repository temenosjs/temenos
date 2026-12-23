---
'temenos': patch
---

`runWithContext(app, fn)` throws the error of a plugin that cannot start (a missing AWS region, a refused database login) and does not run `fn`. Before, `fn` ran without that plugin and failed later with a misleading message, such as "no Mail provider is installed".
