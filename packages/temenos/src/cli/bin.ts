#!/usr/bin/env bun
import { TEMENOS_VERSION } from '../version'
import { commands } from './commands'
import { discoverPluginCommands } from './plugin-commands'
import { runCli } from './runner'

process.exitCode = await runCli(process.argv.slice(2), {
  commands,
  discover: discoverPluginCommands,
  version: TEMENOS_VERSION,
  cwd: process.cwd(),
  tty: process.stdin.isTTY === true && process.stdout.isTTY === true,
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
})
