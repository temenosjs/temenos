import { PLUGINS } from '../../../packages/temenos/src/cli/plugins'

/** The official plugins, from the list `tmn add` uses. Runs when the site is built. */
export default {
  load: () =>
    PLUGINS.map(({ name, package: pkg, summary, provides, needs, appEnv, env }) => ({
      name,
      package: pkg,
      summary,
      provides,
      needs: needs ?? [],
      variables: [
        ...(appEnv ?? []).map((e) => ({ name: e.name, note: 'checked at startup' })),
        ...(env ?? []).map((e) => ({ name: e.name, note: e.comment ?? 'read by the plugin' })),
      ],
    })),
}

export declare const data: ReturnType<typeof import('./plugins.data')['default']['load']>
