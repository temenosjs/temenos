---
'temenos': patch
---

Graceful shutdown is verified under load: requests already begun finish, the rest are refused at the connection, plugins stop afterwards, exit code 0.
