#!/usr/bin/env bun
import { TEMENOS_VERSION } from '../version'
import { commands } from './commands'
import { loadProjectConfig } from './config'
import { EXAMPLES } from './examples'
import { discoverPluginCommands } from './plugin-commands'
import { runCli } from './runner'
import { toolCommands } from './tools'

process.exitCode = await runCli(process.argv.slice(2), {
  commands,
  discover: discoverPluginCommands,
  tools: (cwd) =>
    toolCommands(
      cwd,
      commands.map((c) => c.name),
      loadProjectConfig,
    ),
  version: TEMENOS_VERSION,
  examples: EXAMPLES,
  cwd: process.cwd(),
  tty: process.stdin.isTTY === true && process.stdout.isTTY === true,
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
})
