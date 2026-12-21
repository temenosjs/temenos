import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const REPO = join(import.meta.dir, '../../..')
export const SRC = join(REPO, 'packages/temenos/src')

export async function write(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true })
    await writeFile(join(dir, path), text)
  }
}

/** A loan reminder, written the way an app writes one: JSX in a `*.mail.tsx` file. */
export const DUE_SOON = `import { mailTemplate, t } from 'temenos'

export const DueSoon = mailTemplate('due-soon', {
  props: t.Object({
    title: t.String({ examples: ['Dune'] }),
    dueOn: t.String({ format: 'date' }),
    renewals: t.Optional(t.Integer({ minimum: 0 })),
  }),
  subject: (p) => \`"\${p.title}" is due on \${p.dueOn}\`,
  render: (p) => (
    <div>
      <h1>Your book is due soon</h1>
      <p>Please return <strong>{p.title}</strong> by {p.dueOn}.</p>
    </div>
  ),
})
`

export const FINE = `import { mailTemplate, t } from 'temenos'

export const FineNotice = mailTemplate('fine-notice', {
  props: t.Object({ amount: t.Number({ default: 40 }), member: t.String() }),
  subject: 'A fine on your account',
  render: (p) => \`<p>\${p.member}, you owe \${p.amount}.</p>\`,
})
export const notATemplate = { name: 'x' }
`

/**
 * A small library app: \`temenos\` resolves to this repository's sources and \`react\` to its copy, as
 * an installed app's would to node_modules.
 */
export async function app(files: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'react-email-'))
  await write(dir, {
    'package.json': '{ "name": "loans-app", "private": true }',
    'temenos.config.ts': 'export default {}\n',
    'node_modules/temenos/package.json':
      '{ "name": "temenos", "type": "module", "exports": "./index.ts" }',
    'node_modules/temenos/index.ts': `export * from '${SRC}/index'\n`,
    'src/modules/loans/loans.mail.tsx': DUE_SOON,
    'src/modules/fines/fines.mail.ts': FINE,
    ...files,
  })
  await symlink(join(import.meta.dir, '../node_modules/react'), join(dir, 'node_modules/react'))
  return dir
}
