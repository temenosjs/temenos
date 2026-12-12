import { addCommand, removeCommand } from './commands/add'
import { genCommand } from './commands/gen'
import { newCommand } from './commands/new'
import { buildCommand, devCommand, startCommand, testCommand } from './commands/run'
import type { Command } from './runner'

/** Every command `tmn` knows. Each task of Phase 6 adds its own here. */
export const commands: readonly Command[] = [
  newCommand,
  genCommand,
  addCommand,
  removeCommand,
  devCommand,
  buildCommand,
  startCommand,
  testCommand,
]
