import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ListAnswer, RenderAnswer, WorkerRequest } from './worker'
import { MARKER } from './worker'

/** Where templates are looked for, relative to the project folder. */
export const DEFAULT_FILES = ['src/**/*.mail.{ts,tsx,js,jsx}']

/** Longest a list or render may take before the worker is stopped. */
const TIMEOUT_MS = 20_000

const here = fileURLToPath(import.meta.url)
// src/run.ts in this repo's tests, dist/index.js once built (the worker is its own entry there)
const WORKER = join(dirname(here), here.endsWith('.ts') ? 'worker.ts' : 'worker.js')

/** The template files of the project: every file matching `patterns`, sorted, without node_modules. */
export async function templateFiles(
  root: string,
  patterns: readonly string[] = DEFAULT_FILES,
): Promise<string[]> {
  const files = new Set<string>()
  for (const pattern of patterns) {
    for await (const path of new Bun.Glob(pattern).scan({ cwd: root, absolute: true })) {
      if (!relative(root, path).split(/[\\/]/).includes('node_modules')) files.add(path)
    }
  }
  return [...files].sort()
}

/** Thrown when the worker could not answer at all (it crashed, hung or printed no answer). */
export class PreviewError extends Error {
  override name = 'PreviewError'
}

async function ask<T>(root: string, request: WorkerRequest): Promise<T> {
  const child = Bun.spawn([process.execPath, WORKER], {
    cwd: root,
    stdin: new Blob([JSON.stringify(request)]),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NODE_ENV: process.env.NODE_ENV ?? 'development' },
  })
  const timer = setTimeout(() => child.kill(), TIMEOUT_MS)
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]).finally(() => clearTimeout(timer))
  const line = stdout
    .split('\n')
    .reverse()
    .find((l) => l.startsWith(MARKER))
  if (!line) {
    const why =
      code === null || child.signalCode ? 'it took too long and was stopped' : stderr.trim()
    throw new PreviewError(`the templates could not be loaded: ${why || `exit code ${code}`}`)
  }
  return JSON.parse(line.slice(MARKER.length)) as T
}

/** Lists the templates in `files`. */
export const listTemplates = (root: string, files: string[]) =>
  ask<ListAnswer | Extract<RenderAnswer, { ok: false }>>(root, { action: 'list', files })

/** Renders the template named `name` with `props` (its sample props when `undefined`). */
export const renderTemplate = (root: string, files: string[], name: string, props?: unknown) =>
  ask<RenderAnswer>(root, { action: 'render', files, name, props })
