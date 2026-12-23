#!/usr/bin/env bun
import { projectCli } from './handover'

// loaded only when needed: the copy that hands over does not load its own commands first
const other = projectCli(process.argv.slice(2), process.cwd())
if (other) await import(other)
else await import('./main')
