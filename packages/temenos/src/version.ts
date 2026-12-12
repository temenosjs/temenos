import pkg from '../package.json' with { type: 'json' }

/**
 * The installed version of `temenos`, from its own package.json.
 * A static import, so a bundler (including `tmn build --binary`) inlines it; reading the file at run time fails in a compiled binary.
 */
export const TEMENOS_VERSION: string = pkg.version
