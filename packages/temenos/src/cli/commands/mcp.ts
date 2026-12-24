import { TEMENOS_VERSION } from '../../version'
import { createMcpServer, type McpResult, serveMcp } from '../mcp/protocol'
import { TOOLS } from '../mcp/tools'
import type { Command } from '../runner'

const INSTRUCTIONS =
  'Tools for a Temenos JS project (Bun + Elysia): generate modules, add plugins, inspect routes, check the project, migrate and test. ' +
  "Every answer is the tmn command's own JSON: { ok, data } or { ok: false, error: { code, message } }. " +
  'Read AGENTS.md first. Tools that change the project say so; show a preview to the user before applying.'

/** Runs one `tmn` command in this process and returns its `--json` answer. */
async function runTmn(argv: string[], cwd: string): Promise<McpResult> {
  // loaded here, not at the top: the command list contains this command
  const { commands } = await import('../commands')
  const { discoverPluginCommands } = await import('../plugin-commands')
  const { runCli } = await import('../runner')
  const out: string[] = []
  const err: string[] = []
  await runCli([...argv, '--json'], {
    commands,
    discover: discoverPluginCommands,
    version: TEMENOS_VERSION,
    cwd,
    tty: false,
    stdout: (s) => void out.push(s),
    stderr: (s) => void err.push(s),
  })
  const text = out.join('').trim()
  let envelope: Record<string, unknown>
  try {
    envelope = JSON.parse(text) as Record<string, unknown>
  } catch {
    envelope = {
      ok: false,
      error: {
        code: 'INTERNAL',
        message: `tmn ${argv[0]} gave no JSON answer: ${(text || err.join('')).slice(0, 500)}`,
      },
    }
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(envelope) }],
    structuredContent: envelope,
    ...(envelope.ok === false ? { isError: true } : {}),
  }
}

export const mcpCommand: Command = {
  name: 'mcp',
  summary: 'Start the MCP server for AI agents (stdio)',
  usage: 'mcp [--cwd <project>]',
  async run(ctx) {
    const root = ctx.project().root
    // one command at a time: they read and write the same project, and share this process's environment
    let queue: Promise<unknown> = Promise.resolve()
    const server = createMcpServer({
      name: 'temenos',
      version: TEMENOS_VERSION,
      instructions: INSTRUCTIONS,
      tools: TOOLS,
      call(name, args) {
        const tool = TOOLS.find((t) => t.name === name)
        if (!tool) throw new Error(`unknown tool ${name}`)
        const run = queue.then(() => runTmn(tool.argv(args, root), root))
        queue = run.catch(() => undefined)
        return run
      },
    })
    ctx.log(`temenos MCP server for ${root} (stdio)`)
    await serveMcp(server, process.stdin, (text) => void process.stdout.write(text))
  },
}
