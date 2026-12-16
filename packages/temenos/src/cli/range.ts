import { TEMENOS_VERSION } from '../version'

const MAJOR = TEMENOS_VERSION.split('.')[0] as string

/**
 * The range `tmn` writes to package.json for `temenos` and `@temenosjs/*`: this release's major.
 * The same range goes in a new plugin's `definePlugin({ temenos })`, which checks a prerelease as its release.
 * A prerelease (`1.0.0-rc.0`) writes `^1.0.0-0`, because `^1` never installs a prerelease.
 */
export const PACKAGE_RANGE: string = TEMENOS_VERSION.includes('-') ? `^${MAJOR}.0.0-0` : `^${MAJOR}`
