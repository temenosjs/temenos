import { afterEach, describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { TemenosConfigError } from '../src/errors/config-error'
import { service } from '../src/services'
import { defineWorkspace } from '../src/workspace'
import { findWorkspaceFile, readWorkspace } from '../src/workspace/load'

const fixture = join(import.meta.dir, 'fixtures/library-system')
const cwd = process.cwd()
afterEach(() => process.chdir(cwd))

describe('defineWorkspace', () => {
  it('applies the defaults', () => {
    const workspace = defineWorkspace({
      name: 'library-system',
      services: { catalog: { path: './services/catalog/', port: 3001 } },
    })
    expect(workspace).toEqual({
      name: 'library-system',
      services: { catalog: { path: 'services/catalog', port: 3001 } },
      broker: 'postgres',
      database: 'per-service',
    })
  })

  const bad: [string, unknown][] = [
    ['a bad system name', { name: 'Library System', services: { a: { path: 'a', port: 1 } } }],
    ['services that are not an object', { name: 'lib', services: [] as never }],
    ['a bad service name', { name: 'lib', services: { Loans: { path: 'a', port: 1 } } }],
    ['a path outside', { name: 'lib', services: { a: { path: '../a', port: 1 } } }],
    ['an absolute path', { name: 'lib', services: { a: { path: '/srv/a', port: 1 } } }],
    ['a bad port', { name: 'lib', services: { a: { path: 'a', port: 70000 } } }],
    [
      'a shared port',
      { name: 'lib', services: { a: { path: 'a', port: 1 }, b: { path: 'b', port: 1 } } },
    ],
    [
      'a shared folder',
      { name: 'lib', services: { a: { path: 'x', port: 1 }, b: { path: 'x/', port: 2 } } },
    ],
    [
      'an unknown broker',
      { name: 'lib', broker: 'pigeon', services: { a: { path: 'a', port: 1 } } },
    ],
  ]
  for (const [what, options] of bad) {
    it(`refuses ${what}`, () => {
      expect(() => defineWorkspace(options as never)).toThrow(TemenosConfigError)
    })
  }
})

describe('reading temenos.workspace.ts', () => {
  it('finds the file from a folder inside the workspace and reads it', () => {
    const file = findWorkspaceFile(join(fixture, 'services/loans/src'))
    expect(file).toBe(join(fixture, 'temenos.workspace.ts'))
    expect(Object.keys(readWorkspace(file as string).services)).toEqual(['catalog', 'loans'])
    expect(findWorkspaceFile('/')).toBeUndefined()
  })

  it("gives service() the service's development port when no <NAME>_URL is set", async () => {
    const saved = process.env.CATALOG_URL
    delete process.env.CATALOG_URL
    const seen: string[] = []
    const server = Bun.serve({
      port: 4101,
      fetch: (request) => {
        seen.push(new URL(request.url).pathname)
        return Response.json({ id: 'b1' })
      },
    })
    try {
      process.chdir(join(fixture, 'services/loans'))
      const catalog = service('catalog', { retry: false })
      const { status } = await (
        catalog as never as { books: { get(): Promise<{ status: number }> } }
      ).books.get()
      expect(status).toBe(200)
      expect(seen).toEqual(['/books'])
    } finally {
      server.stop(true)
      if (saved !== undefined) process.env.CATALOG_URL = saved
    }
  })
})
