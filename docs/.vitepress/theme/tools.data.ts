import { TOOLS } from '../../../packages/temenos/src/cli/plugins'

/** The official development tools `tmn add` knows (devDependencies, never part of the app). */
export default {
  load: () =>
    TOOLS.map(({ name, package: pkg, summary, guide }) => ({ name, package: pkg, summary, guide })),
}

export declare const data: ReturnType<typeof import('./tools.data')['default']['load']>
