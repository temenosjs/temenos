---
'temenos': patch
---

Fix `tmn build --binary` for apps that use any plugin: the version of `temenos` is now bundled instead of read from `package.json` at start-up, which does not exist inside a compiled binary.
