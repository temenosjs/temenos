import { addCommand, removeCommand } from './commands/add'
import { aiCommand } from './commands/ai'
import { clientCommand } from './commands/client'
import { contractsCommand } from './commands/contracts'
import { dbCommand } from './commands/db'
import { dlqCommand } from './commands/dlq'
import { ejectCommand } from './commands/eject'
import { extractCommand } from './commands/extract'
import { genCommand } from './commands/gen'
import { doctorCommand, graphCommand, openapiCommand, routesCommand } from './commands/inspect'
import { mcpCommand } from './commands/mcp'
import { newCommand } from './commands/new'
import { pluginCommand } from './commands/plugin'
import { replayCommand } from './commands/replay'
import { buildCommand, devCommand, startCommand, testCommand } from './commands/run'
import { sagasCommand } from './commands/sagas'
import { upgradeCommand } from './commands/upgrade'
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
  routesCommand,
  doctorCommand,
  graphCommand,
  openapiCommand,
  clientCommand,
  dbCommand,
  dlqCommand,
  sagasCommand,
  replayCommand,
  contractsCommand,
  extractCommand,
  ejectCommand,
  pluginCommand,
  upgradeCommand,
  aiCommand,
  mcpCommand,
]
