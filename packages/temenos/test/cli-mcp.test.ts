import { afterAll, describe, expect, it } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { commands } from '../src/cli/commands'
import { createMcpServer, type McpResult, serveMcp } from '../src/cli/mcp/protocol'
import { TOOLS } from '../src/cli/mcp/tools'
import { GENERATED, scaffold } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
const BIN = join(import.meta.dir, '../src/cli/bin.ts')
let counter = 0

afterAll(async () => {
  await rm(GENERATED, { recursive: true, force: true })
})

const echo = async (name: string, args: Record<string, unknown>): Promise<McpResult> => ({
  content: [{ type: 'text', text: JSON.stringify({ name, args }) }],
  structuredContent: { name, args },
})
const server = () =>
  createMcpServer({
    name: 'temenos',
    version: '1.2.3',
    instructions: 'Use the tools.',
    tools: TOOLS,
    call: echo,
  })
const send = async (s: ReturnType<typeof server>, message: unknown) => {
  const out = await s.handle(JSON.stringify(message))
  return out === undefined ? undefined : (JSON.parse(out) as Json)
}

describe('the protocol (in process)', () => {
  it("answers initialize with the client's version when it is supported, else the latest", async () => {
    const s = server()
    const ok = await send(s, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'c', version: '1' },
      },
    })
    expect(ok.result.protocolVersion).toBe('2025-03-26')
    expect(ok.result.serverInfo).toEqual({ name: 'temenos', version: '1.2.3' })
    expect(ok.result.capabilities).toEqual({ tools: {} })
    expect(typeof ok.result.instructions).toBe('string')
    const odd = await send(s, {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: {
        protocolVersion: '1999-01-01',
        capabilities: {},
        clientInfo: { name: 'c', version: '1' },
      },
    })
    expect(odd.result.protocolVersion).toBe('2025-11-25')
  })

  it('does not answer a notification, answers ping, and refuses what it does not know', async () => {
    const s = server()
    expect(await send(s, { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined()
    expect((await send(s, { jsonrpc: '2.0', id: 3, method: 'ping' })).result).toEqual({})
    const unknown = await send(s, { jsonrpc: '2.0', id: 4, method: 'resources/list' })
    expect(unknown.error.code).toBe(-32601)
    expect(unknown.id).toBe(4)
  })

  it('answers broken input with the JSON-RPC error and keeps going', async () => {
    const s = server()
    const bad = JSON.parse((await s.handle('{not json')) as string)
    expect(bad).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32700 } })
    const batch = JSON.parse(
      (await s.handle('[{"jsonrpc":"2.0","id":1,"method":"ping"}]')) as string,
    )
    expect(batch.error.code).toBe(-32600)
    const noMethod = JSON.parse((await s.handle('{"jsonrpc":"2.0","id":9}')) as string)
    expect(noMethod.error.code).toBe(-32600)
    expect((await send(s, { jsonrpc: '2.0', id: 5, method: 'ping' })).result).toEqual({})
  })

  it('lists tools that are valid object schemas, each described, and the eight of DESIGN §22 among them', async () => {
    const r = await send(server(), { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const names = r.result.tools.map((t: Json) => t.name)
    for (const n of [
      'gen_module',
      'gen_resource',
      'add_plugin',
      'routes',
      'doctor',
      'openapi',
      'db_migrate',
      'run_tests',
    ])
      expect(names).toContain(n)
    expect(new Set(names).size).toBe(names.length)
    for (const tool of r.result.tools) {
      expect(tool.name).toMatch(/^[a-z][a-z_]*$/)
      expect(tool.description.length).toBeGreaterThan(30)
      expect(tool.inputSchema.type).toBe('object')
      expect(tool.inputSchema.additionalProperties).toBe(false)
      for (const req of tool.inputSchema.required ?? [])
        expect(tool.inputSchema.properties).toHaveProperty(req)
      expect(typeof tool.annotations.readOnlyHint).toBe('boolean')
    }
    const byName = Object.fromEntries(r.result.tools.map((t: Json) => [t.name, t]))
    for (const n of ['routes', 'doctor', 'graph', 'openapi'])
      expect(byName[n].annotations.readOnlyHint).toBe(true)
    for (const n of ['db_migrate', 'add_plugin', 'remove_plugin'])
      expect(byName[n].annotations.readOnlyHint).toBe(false)
    expect(byName.db_migrate.annotations.destructiveHint).toBe(true)
  })

  it('calls a tool with checked arguments, and tells the model what is wrong with bad ones', async () => {
    const s = server()
    const call = (name: string, args?: unknown) =>
      send(s, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    const ok = await call('gen_module', { name: 'loans' })
    expect(ok.result.structuredContent).toEqual({ name: 'gen_module', args: { name: 'loans' } })
    expect(ok.result.isError).toBeUndefined()
    for (const [args, message] of [
      [{}, /name.*required/],
      [{ name: 5 }, /name.*string/],
      [{ name: 'a', extra: 1 }, /extra.*not a parameter/],
      [undefined, /name.*required/],
    ] as const) {
      const bad = await call('gen_module', args)
      expect(bad.result.isError).toBe(true)
      expect(bad.result.content[0].text).toMatch(message)
    }
    expect((await call('db_generate', { custom: 'yes' })).result.content[0].text).toMatch(
      /custom.*boolean/,
    )
    expect((await call('run_tests', { files: 'a.test.ts' })).result.content[0].text).toMatch(
      /files.*array/,
    )
    expect(
      (await call('add_plugin', { plugin: 'redis', apply: true })).result.isError,
    ).toBeUndefined()
    const missing = await call('no_such_tool', {})
    expect(missing.error.code).toBe(-32602)
    expect(missing.error.message).toContain('no_such_tool')
  })

  it('serves lines from a stream and writes one JSON line per answer', async () => {
    const lines: string[] = []
    async function* input() {
      yield '{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"jsonrpc":"2.0",'
      yield '"id":2,"method":"ping"}\r\n\n'
      yield '{"jsonrpc":"2.0","method":"notifications/initialized"}\n'
    }
    await serveMcp(server(), input(), (s) => void lines.push(s))
    expect(lines).toHaveLength(2)
    for (const line of lines)
      expect(line.endsWith('\n') && !line.slice(0, -1).includes('\n')).toBe(true)
    expect(lines.map((l) => JSON.parse(l).id).sort()).toEqual([1, 2])
  })
})

describe('the tools against the command line', () => {
  /** A value for every property of a tool, so its command line can be built. */
  const sample = (tool: (typeof TOOLS)[number]) =>
    Object.fromEntries(
      Object.entries(tool.inputSchema.properties).map(([k, p]) => [
        k,
        p.type === 'boolean'
          ? true
          : p.type === 'array'
            ? ['a.test.ts']
            : p.type === 'integer'
              ? 409
              : (p.enum?.[0] ?? 'x'),
      ]),
    )

  it('every tool runs a command and flags that exist', () => {
    for (const tool of TOOLS) {
      const argv = tool.argv(sample(tool))
      const command = commands.find((c) => c.name === argv[0])
      expect(command, `${tool.name}: tmn ${argv.join(' ')}`).toBeDefined()
      for (const flag of argv.filter((a) => a.startsWith('--')))
        expect(
          [...Object.keys(command?.flags ?? {}), 'yes', 'json', 'cwd'],
          `${tool.name}: ${flag}`,
        ).toContain(flag.slice(2))
    }
  })

  it('a tool never takes a folder, so it cannot leave the project, and never runs a forever command', () => {
    for (const tool of TOOLS) {
      expect(Object.keys(tool.inputSchema.properties)).not.toContain('cwd')
      expect(['dev', 'start', 'mcp', 'eject', 'new']).not.toContain(
        tool.argv(sample(tool))[0] as string,
      )
    }
  })

  it('a value is never read as a flag: it cannot name another folder or apply a preview (ADR-197)', () => {
    const run = (name: string, args: Record<string, unknown>) =>
      (TOOLS.find((t) => t.name === name) as (typeof TOOLS)[number]).argv(args)
    expect(() => run('run_tests', { files: ['--cwd', '/tmp/elsewhere'] })).toThrow(/dash/)
    expect(() => run('gen_module', { name: '--cwd=/tmp/elsewhere' })).toThrow(/dash/)
    expect(() => run('remove_plugin', { plugin: '--yes' })).toThrow(/dash/)
    expect(() => run('gen_error', { code: 'LIMIT', module: 'loans', message: ' -x' })).toThrow(
      /dash/,
    )
    expect(run('run_tests', { files: ['test/loans.test.ts'] })).toEqual([
      'test',
      'test/loans.test.ts',
    ])
  })

  it('previews by default: a tool that changes the project says --yes only when asked to apply', () => {
    const add = TOOLS.find((t) => t.name === 'add_plugin') as (typeof TOOLS)[number]
    expect(add.argv({ plugin: 'redis' })).not.toContain('--yes')
    expect(add.argv({ plugin: 'redis', apply: true })).toContain('--yes')
  })
})

describe('an MCP client from the official SDK talking to a real `tmn mcp`', () => {
  async function connect(dir: string) {
    const transport = new StdioClientTransport({
      command: 'bun',
      args: [BIN, 'mcp', '--cwd', dir],
      stderr: 'pipe',
      env: { ...(process.env as Record<string, string>), LOG_LEVEL: 'silent' },
    })
    const client = new Client({ name: 'test-agent', version: '1' })
    await client.connect(transport)
    return client
  }
  const app = () =>
    scaffold(`mcp-${++counter}`, ['--database', 'none', '--auth', 'none', '--queue', 'none'])
  const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args })
    return r as {
      isError?: boolean
      structuredContent: Json
      content: { type: string; text: string }[]
    }
  }

  it('connects, lists the tools, and grows an app: gen_module, routes, doctor, run_tests', async () => {
    const dir = await app()
    const client = await connect(dir)
    try {
      expect(client.getServerVersion()?.name).toBe('temenos')
      const { tools } = await client.listTools()
      expect(tools.map((t) => t.name)).toContain('gen_resource')

      const gen = await call(client, 'gen_module', { name: 'loans' })
      expect(gen.isError).toBeUndefined()
      expect(gen.structuredContent).toMatchObject({ ok: true })
      expect(JSON.parse(gen.content[0]?.text as string)).toEqual(gen.structuredContent)

      const routes = await call(client, 'routes')
      expect(
        routes.structuredContent.data.routes.some((r: Json) => r.path.startsWith('/loans')),
      ).toBe(true)

      const doctor = await call(client, 'doctor', { static: true })
      expect(doctor.structuredContent.ok).toBe(true)

      const tests = await call(client, 'run_tests')
      expect(tests.structuredContent.ok).toBe(true)
    } finally {
      await client.close()
    }
  }, 120_000)

  it("reports a failing command as isError with the CLI's error code, and the server keeps working", async () => {
    const dir = await app()
    const client = await connect(dir)
    try {
      await call(client, 'gen_module', { name: 'loans' })
      const again = await call(client, 'gen_module', { name: 'loans' })
      expect(again.isError).toBe(true)
      expect(again.structuredContent.ok).toBe(false)
      expect(typeof again.structuredContent.error.code).toBe('string')
      const bad = await call(client, 'gen_module', {})
      expect(bad.isError).toBe(true)
      expect((await call(client, 'routes')).isError).toBeUndefined()
    } finally {
      await client.close()
    }
  }, 120_000)

  it('add_plugin shows the change and applies nothing until it is told to', async () => {
    const dir = await app()
    const client = await connect(dir)
    try {
      const preview = await call(client, 'add_plugin', { plugin: 'redis' })
      expect(preview.structuredContent.data).toMatchObject({ plugin: 'redis', applied: false })
      const unknown = await call(client, 'add_plugin', { plugin: 'nope' })
      expect(unknown.structuredContent.error.code).toBe('UNKNOWN_PLUGIN')
    } finally {
      await client.close()
    }
  }, 120_000)

  it('serial calls do not interleave: several at once all finish', async () => {
    const dir = await app()
    const client = await connect(dir)
    try {
      const results = await Promise.all([
        call(client, 'routes'),
        call(client, 'graph'),
        call(client, 'doctor', { static: true }),
      ])
      for (const r of results) expect(r.structuredContent.ok).toBe(true)
    } finally {
      await client.close()
    }
  }, 120_000)
})
