import { CliError, type Command, defineCommand } from 'temenos/cli'
import { listTemplates, PreviewError, renderTemplate, templateFiles } from './run'

const fail = (error: unknown): never => {
  if (error instanceof PreviewError) throw new CliError('PREVIEW_FAILED', error.message)
  throw error
}

/** `tmn mail`: list the templates; `tmn mail render <name>` prints one rendered. */
export function mailCommand(patterns?: readonly string[]): Command {
  return defineCommand({
    name: 'mail',
    summary: 'List the mail templates; render one to HTML or plain text',
    usage: "mail [render <name> [--props '<json>'] [--text]] [--json]",
    flags: {
      props: { type: 'string', description: 'the props as JSON (default: made from the schema)' },
      text: { type: 'boolean', description: 'print the plain-text version instead of the HTML' },
    },
    async run(ctx) {
      const root = ctx.project().root
      const files = await templateFiles(root, patterns)
      const [action, name] = ctx.args
      if (action === undefined || action === 'list') {
        const answer = await listTemplates(root, files).catch(fail)
        if (!answer.ok) throw new CliError('PREVIEW_FAILED', answer.message)
        const rows = answer.templates.map((t) => [t.name, `${t.file} (${t.export})`])
        if (rows.length === 0)
          ctx.print(
            'No mail templates. Export a mailTemplate() from a file named *.mail.tsx under src/.',
          )
        else {
          const width = Math.max(4, ...rows.map((r) => (r[0] as string).length))
          ctx.print(`${'NAME'.padEnd(width)}  FILE`)
          for (const [n, file] of rows) ctx.print(`${(n as string).padEnd(width)}  ${file}`)
        }
        for (const p of answer.problems) ctx.log(`${p.file}: ${p.message}`)
        return answer
      }
      if (action !== 'render')
        throw new CliError(
          'USAGE',
          `unknown action '${action}'. Use: tmn mail, tmn mail render <name>.`,
          2,
        )
      if (!name) throw new CliError('USAGE', 'name the template: tmn mail render <name>.', 2)
      let props: unknown
      if (typeof ctx.flags.props === 'string') {
        try {
          props = JSON.parse(ctx.flags.props)
        } catch (error) {
          throw new CliError('USAGE', `--props is not valid JSON: ${(error as Error).message}`, 2)
        }
      }
      const answer = await renderTemplate(root, files, name, props).catch(fail)
      if (!answer.ok) throw new CliError('RENDER_FAILED', answer.message)
      if (ctx.flags.text === true) ctx.print(answer.text ?? '')
      else ctx.print(answer.html)
      return answer
    },
  })
}
