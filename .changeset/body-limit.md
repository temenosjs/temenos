---
'temenos': minor
---

Request bodies over 1 MB are refused `413 PAYLOAD_TOO_LARGE` before they are read. Change the default
with `createApp({ bodyLimit: '5mb' })`, and raise or lower it for one route with the `bodyLimit` route
option (an upload route usually does). Bodies are measured from `Content-Length`.
