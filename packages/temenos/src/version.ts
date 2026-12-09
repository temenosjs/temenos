import { createRequire } from 'node:module'

/** The installed version of `temenos`, read from its own package.json. */
export const TEMENOS_VERSION: string = (
  createRequire(import.meta.url)('../package.json') as { version: string }
).version
