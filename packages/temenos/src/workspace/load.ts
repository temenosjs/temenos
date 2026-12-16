import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { TemenosConfigError } from '../errors/config-error'
import { defineWorkspace, type Workspace } from './index'

/** The file that describes a workspace, at its root. */
export const WORKSPACE_FILE = 'temenos.workspace.ts'

/** The nearest `temenos.workspace.ts` in `from` or a folder above it, or `undefined`. */
export function findWorkspaceFile(from: string): string | undefined {
  let dir = from
  for (;;) {
    const file = join(dir, WORKSPACE_FILE)
    if (existsSync(file)) return file
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/**
 * Reads a workspace file synchronously (Bun's `require` loads TypeScript) and checks it again, so
 * a hand-written object without `defineWorkspace()` gets the same messages.
 */
export function readWorkspace(file: string): Workspace {
  let loaded: unknown
  try {
    loaded = createRequire(file)(file)
  } catch (cause) {
    throw new TemenosConfigError(
      `${WORKSPACE_FILE} could not be loaded: ${cause instanceof Error ? cause.message : String(cause)}`,
    )
  }
  const value = (loaded as { default?: unknown })?.default ?? loaded
  if (typeof value !== 'object' || value === null || !('services' in value)) {
    throw new TemenosConfigError(
      `${file} must export the workspace as its default: export default defineWorkspace({ ... }).`,
    )
  }
  return defineWorkspace(value as Parameters<typeof defineWorkspace>[0])
}
