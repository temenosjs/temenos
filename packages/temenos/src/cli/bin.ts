#!/usr/bin/env bun
import { findProjectCli } from './handover'

// loaded only when needed: the copy that hands over does not load its own commands first
const other = findProjectCli(process.argv.slice(2), process.cwd())
if (other.refused) {
  // the copy of this file does the work, and takes no code from that project
  process.stderr.write(`${other.refused}\n`)
  process.env.TMN_PROJECT_REFUSED = '1'
}
if (other.file) await import(other.file)
else await import('./main')
