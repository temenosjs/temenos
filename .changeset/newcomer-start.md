---
'temenos': patch
---

A first app is easier to start. The next steps of `tmn new`, and the README it writes, now give the `docker run` line for the Postgres or MySQL in `.env.example`, and the `tmn db` commands that create the login tables. The hint to fill in `.env` appears only when it has something to fill in.

`tmn add` puts a database plugin where it belongs in `src/app.ts`, before the login and queue plugins and before every module. It used to land at the end of the chain.
