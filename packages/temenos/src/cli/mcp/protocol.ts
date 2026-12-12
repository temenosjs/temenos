/**
 * A small Model Context Protocol server for tools, over newline-delimited JSON-RPC (the stdio transport).
 * It speaks the part of the protocol an agent needs to list and call tools; it is checked against the
 * official SDK's client in `test/cli-mcp.test.ts`. It has no dependency, and nothing here knows `tmn`.
 */

/** The protocol versions understood, newest first. A client's own version is echoed when it is in the list. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const

/** The part of JSON Schema a tool's parameters use. */
export type McpProperty =
  | { type: 'string'; description: string; enum?: readonly string[] }
  | { type: 'boolean'; description: string }
  | { type: 'integer'; description: string }
  | { type: 'array'; description: string; items: { type: 'string' } }

export interface McpTool {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, McpProperty>
    required?: string[]
    additionalProperties: false
  }
  annotations: {
    title?: string
    readOnlyHint: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
  }
}

export interface McpResult {
  content: { type: 'text'; text: string }[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

export interface McpOptions {
  name: string
  version: string
  instructions?: string
  tools: readonly McpTool[]
  /** Runs a tool whose arguments already passed the checks. */
  call(name: string, args: Record<string, unknown>): Promise<McpResult>
}

type Id = string | number | null
const ERROR = { parse: -32700, request: -32600, method: -32601, params: -32602, internal: -32603 }

const fail = (id: Id, code: number, message: string) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
})
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** What is wrong with a call's arguments, said so a model can fix it; `undefined` when they are fine. */
export function checkArguments(tool: McpTool, args: unknown): string | undefined {
  if (args !== undefined && !isObject(args)) return 'the arguments must be an object'
  const given = (args ?? {}) as Record<string, unknown>
  const { properties, required = [] } = tool.inputSchema
  for (const name of required)
    if (given[name] === undefined) return `'${name}' is required (${properties[name]?.description})`
  for (const [name, value] of Object.entries(given)) {
    const spec = properties[name]
    if (!spec)
      return `'${name}' is not a parameter of ${tool.name}; it takes ${Object.keys(properties).join(', ') || 'none'}`
    const bad = (expected: string) => `'${name}' must be ${expected}`
    if (spec.type === 'string') {
      if (typeof value !== 'string') return bad('a string')
      if (spec.enum && !spec.enum.includes(value)) return bad(`one of ${spec.enum.join(', ')}`)
    } else if (spec.type === 'boolean') {
      if (typeof value !== 'boolean') return bad('a boolean')
    } else if (spec.type === 'integer') {
      if (!Number.isInteger(value)) return bad('an integer')
    } else if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
      return bad('an array of strings')
    }
  }
  return undefined
}

/** One protocol endpoint: `handle` takes a line of JSON and returns the line to send back, or nothing. */
export function createMcpServer(options: McpOptions) {
  const byName = new Map(options.tools.map((t) => [t.name, t]))

  async function dispatch(
    message: Record<string, unknown>,
  ): Promise<Record<string, unknown> | undefined> {
    const { method, id, params } = message
    const isRequest = id !== undefined
    if (
      typeof method !== 'string' ||
      (isRequest && typeof id !== 'string' && typeof id !== 'number')
    )
      return fail((isRequest ? (id as Id) : null) ?? null, ERROR.request, 'not a JSON-RPC request')
    if (!isRequest) return undefined // a notification: `initialized`, `cancelled`, ... nothing to answer
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result })
    const p = isObject(params) ? params : {}

    if (method === 'initialize') {
      const asked = p.protocolVersion
      const version = PROTOCOL_VERSIONS.find((v) => v === asked) ?? PROTOCOL_VERSIONS[0]
      return reply({
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: { name: options.name, version: options.version },
        ...(options.instructions ? { instructions: options.instructions } : {}),
      })
    }
    if (method === 'ping') return reply({})
    if (method === 'tools/list') return reply({ tools: options.tools })
    if (method === 'tools/call') {
      const tool = typeof p.name === 'string' ? byName.get(p.name) : undefined
      if (!tool)
        return fail(
          id as Id,
          ERROR.params,
          `unknown tool '${String(p.name)}'. Tools: ${[...byName.keys()].join(', ')}`,
        )
      const problem = checkArguments(tool, p.arguments)
      // a wrong argument is the model's to correct, so it is a tool error and not a protocol error
      if (problem)
        return reply({
          content: [{ type: 'text', text: `${tool.name}: ${problem}` }],
          isError: true,
        })
      try {
        return reply(await options.call(tool.name, (p.arguments ?? {}) as Record<string, unknown>))
      } catch (error) {
        const text = `${tool.name} failed: ${error instanceof Error ? error.message : String(error)}`
        return reply({ content: [{ type: 'text', text }], isError: true })
      }
    }
    return fail(id as Id, ERROR.method, `method '${method}' is not supported`)
  }

  return {
    async handle(line: string): Promise<string | undefined> {
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        return `${JSON.stringify(fail(null, ERROR.parse, 'the message is not valid JSON'))}\n`
      }
      if (!isObject(message))
        return `${JSON.stringify(fail(null, ERROR.request, 'send one JSON-RPC message per line, not a batch'))}\n`
      const answer = await dispatch(message)
      return answer === undefined ? undefined : `${JSON.stringify(answer)}\n`
    },
  }
}

/** Reads lines until the input ends, answers each, and waits for the answers still running. */
export async function serveMcp(
  server: ReturnType<typeof createMcpServer>,
  input: AsyncIterable<string | Uint8Array>,
  write: (text: string) => void,
): Promise<void> {
  const decoder = new TextDecoder()
  const pending: Promise<void>[] = []
  const run = (line: string) => {
    if (!line.trim()) return
    pending.push(
      server.handle(line).then((out) => {
        if (out !== undefined) write(out)
      }),
    )
  }
  let buffer = ''
  for await (const chunk of input) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    let end = buffer.indexOf('\n')
    while (end >= 0) {
      run(buffer.slice(0, end).replace(/\r$/, ''))
      buffer = buffer.slice(end + 1)
      end = buffer.indexOf('\n')
    }
  }
  run(buffer)
  await Promise.all(pending)
}
