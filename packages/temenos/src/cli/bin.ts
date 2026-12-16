#!/usr/bin/env bun
import { TEMENOS_VERSION } from '../version'
import { commands } from './commands'
import { loadProjectConfig } from './config'
import { EXAMPLES } from './examples'
import { discoverPluginCommands } from './plugin-commands'
import { runCli } from './runner'
import { toolCommands } from './tools'
import { wantsColor } from './ui'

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
  color: {
    stdout: wantsColor(process.stdout.isTTY),
    stderr: wantsColor(process.stderr.isTTY),
    live: process.stderr.isTTY === true,
  },
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
})
