import type { Static } from '@sinclair/typebox'
import type { {{Pascal}}Status } from './{{name}}.schema'

// The logic of this plugin. Routes and commands call it; nothing in here knows about HTTP.
export const {{camel}}Service = {
  status(): Static<typeof {{Pascal}}Status> {
    return { plugin: '{{name}}', ok: true }
  },
}
