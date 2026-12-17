---
"temenos": patch
---

`testApp().stop()` now puts back the app's own login and providers, so a later test file that imports the same app sees the real ones whatever order the files run in.
