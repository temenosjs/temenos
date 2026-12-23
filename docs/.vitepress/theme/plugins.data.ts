import { PLUGINS } from '../../../packages/temenos/src/cli/plugins'

/** The official plugins, from the list `tmn add` uses. Runs when the site is built. */
export default {
  load: () =>
    PLUGINS.map(({ name, package: pkg, summary, provides, needs, on, appEnv, env }) => ({
      name,
      package: pkg,
      summary,
      provides,
      needs: needs ?? [],
      // databases that do as well as drizzle
      on: Object.fromEntries(Object.keys(on ?? {}).map((database) => [database, true])),
      variables: [
        ...(appEnv ?? []).map((e) => ({ name: e.name, note: 'checked at startup' })),
        ...(env ?? []).map((e) => ({ name: e.name, note: e.comment ?? 'read by the plugin' })),
      ],
    })),
}

export declare const data: ReturnType<typeof import('./plugins.data')['default']['load']>
