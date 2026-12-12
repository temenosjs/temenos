import { definePlugin, t } from 'temenos'
import { defineCommand } from 'temenos/cli'
import { {{camel}}Routes } from './{{name}}.routes'
import { {{camel}}Service } from './{{name}}.service'

/**
 * The {{name}} plugin. `prefix` is where its routes are mounted.
 *
 * @example
 * createApp().use({{camel}}({ prefix: '/{{name}}' }))
 */
export const {{camel}} = definePlugin({
  name: '{{name}}',
  temenos: '{{range}}',
  options: t.Object({ prefix: t.String({ default: '/{{name}}' }) }),
  routes: (options) => {{camel}}Routes(options.prefix),
  commands: [
    defineCommand({
      name: 'status',
      summary: 'Show whether the {{name}} plugin is working',
      run(ctx) {
        const status = {{camel}}Service.status()
        ctx.print(`{{name}}: ${status.ok ? 'ok' : 'not ok'}`)
        return status
      },
    }),
  ],
})
