---
'temenos': minor
---

Development tools (ADR-093, ADR-094). `temenos/cli` exports `describeEnv(cwd, { values })`, which lists every environment variable of the app and its plugins with owner, type, default, source and whether a start would accept it (secret values never leave the inspecting process; an invalid environment is reported instead of exiting), and `defineTool` for packages named in the new `tools` setting of `temenos.config.ts`: their commands are top-level (`tmn env`), and `tmn dev` runs their `dev` hook with `restart()`. `tmn add devtools` adds `@temenosjs/devtools`. `tmn dev` and the commands that load the app no longer pass the dotenv values `tmn` itself loaded to the app as shell variables, so a changed `.env.local` is read again when the app restarts.
