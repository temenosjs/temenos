import type { Static } from '@sinclair/typebox'
import type { {{Pascal}}Item } from './{{name}}.schema'

// The logic of this module. Routes call it; nothing in here knows about HTTP.
export const {{camel}}Service = {
  async list(): Promise<Static<typeof {{Pascal}}Item>[]> {
    return []
  },
}
