import { existsSync } from 'node:fs'
import { loadProjectConfig } from './config'
import { CliError } from './errors'
import { inspectApp } from './inspect/worker'
import type { Command, FlagSpec } from './runner'

interface Described {
  name: string
  commands: {
    name: string
    summary: string
    usage: string | null
    flags: Record<string, FlagSpec>
  }[]
}

/**
 * The commands the plugins of the project's app add, as one command per plugin: `tmn <plugin> <command>`.
 * The app is loaded in a worker process (its plugins are not started). Anything that goes wrong means no
 * plugin commands, never an error: a broken app must not stop `tmn doctor` or `tmn --help`.
 */
export async function discoverPluginCommands(cwd: string): Promise<Command[]> {
  try {
    const config = await loadProjectConfig(cwd)
    if (!config.file || !existsSync(config.app)) return []
    const { plugins } = await inspectApp<{ plugins: Described[] }>(
      config.root,
      config.app,
      'commands',
    )
    return plugins.filter((p) => p.commands.length > 0).map((p) => groupOf(p, config))
  } catch {
    return []
  }
}

function groupOf(
  plugin: Described,
  config: Awaited<ReturnType<typeof loadProjectConfig>>,
): Command {
  const flags: Record<string, FlagSpec> = {}
  for (const command of plugin.commands) Object.assign(flags, command.flags)
  const names = plugin.commands.map((c) => c.name)
  return {
    name: plugin.name,
    summary: `Commands of the ${plugin.name} plugin: ${names.join(', ')}`,
    usage:
      `${plugin.name} <command> [flags]\n\nCommands:\n` +
      plugin.commands
        .map(
          (c) =>
            `  ${c.name.padEnd(14)}${c.summary}${c.usage ? `\n  ${' '.repeat(14)}usage: ${c.usage}` : ''}`,
        )
        .join('\n'),
    flags,
    async run(ctx) {
      const [name, ...args] = ctx.args
      const command = plugin.commands.find((c) => c.name === name)
      if (!command)
        throw new CliError(
          'USAGE',
          `${name ? `the ${plugin.name} plugin has no command '${name}'` : `say which ${plugin.name} command to run`}. Commands: ${names.join(', ')}.`,
          2,
        )
      const project = ctx.project()
      const answer = await inspectApp<{ result: unknown; printed: string[]; logged: string[] }>(
        project.root,
        project.app,
        'run',
        JSON.stringify({
          plugin: plugin.name,
          command: command.name,
          args,
          flags: ctx.flags,
          json: ctx.json,
          yes: ctx.yes,
          cwd: ctx.cwd,
          config: { ...config },
        }),
      ).catch((error: unknown) => {
        if (error instanceof CliError) {
          const details = error.details as { printed?: string[]; logged?: string[] } | undefined
          for (const line of details?.printed ?? []) ctx.print(line)
          for (const line of details?.logged ?? []) ctx.log(line)
        }
        throw error
      })
      for (const line of answer.printed) ctx.print(line)
      for (const line of answer.logged) ctx.log(line)
      return answer.result
    },
  }
}
