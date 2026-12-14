---
'@temenosjs/devtools': minor
---

First release: a development-only env editor. `tmn env` lists every variable of the app and its plugins (secrets masked), `tmn env set KEY=VALUE` and `tmn env unset KEY` write the gitignored `.env.local` (mode 0600) after checking the value against the app's schema, and `tmn dev` serves an editor page on 127.0.0.1 behind a random URL token, with Host and Origin checks; the app restarts after a change. Refuses to run in production, CI and containers.
