import { describe, expect, it } from 'bun:test'
import { listTemplates, renderTemplate, templateFiles } from '../src/run'
import { app } from './helpers'

describe('templates in a project', () => {
  it('finds every *.mail file under src and lists its templates with sample props', async () => {
    const dir = await app()
    const files = await templateFiles(dir)
    expect(files.map((f) => f.slice(dir.length + 1))).toEqual([
      'src/modules/fines/fines.mail.ts',
      'src/modules/loans/loans.mail.tsx',
    ])
    const answer = await listTemplates(dir, files)
    if (!answer.ok) throw new Error(answer.message)
    expect(answer.problems).toEqual([])
    expect(answer.templates.map((t) => [t.name, t.file, t.export])).toEqual([
      ['due-soon', 'src/modules/loans/loans.mail.tsx', 'DueSoon'],
      ['fine-notice', 'src/modules/fines/fines.mail.ts', 'FineNotice'],
    ])
    expect(answer.templates[0]?.sample).toMatchObject({ title: 'Dune', renewals: 0 })
  }, 30_000)

  it('renders a template as mail.send would: sample props, or the props given', async () => {
    const dir = await app()
    const files = await templateFiles(dir)
    const sample = await renderTemplate(dir, files, 'due-soon')
    if (!sample.ok) throw new Error(sample.message)
    expect(sample.subject).toMatch(/^"Dune" is due on \d{4}-\d{2}-\d{2}$/)
    expect(sample.html).toContain('<strong>Dune</strong>')
    expect(sample.html.startsWith('<!DOCTYPE')).toBe(true)
    expect(sample.text).toContain('YOUR BOOK IS DUE SOON')

    const given = await renderTemplate(dir, files, 'fine-notice', { amount: 12, member: 'Asha' })
    expect(given).toEqual({
      ok: true,
      name: 'fine-notice',
      subject: 'A fine on your account',
      html: '<p>Asha, you owe 12.</p>',
    })
  }, 30_000)

  it('explains props that do not match, and an unknown name', async () => {
    const dir = await app()
    const files = await templateFiles(dir)
    const bad = await renderTemplate(dir, files, 'fine-notice', { amount: 'lots' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.message).toContain('do not match its schema')
    const unknown = await renderTemplate(dir, files, 'welcome')
    expect(unknown).toEqual({
      ok: false,
      message: "no template is named 'welcome'. Templates: due-soon, fine-notice.",
    })
  }, 30_000)

  it('reports a file that fails to load and a name used twice, and lists the rest', async () => {
    const dir = await app({
      'src/modules/members/members.mail.ts': "throw new Error('members module is broken')\n",
      'src/modules/loans/copy.mail.ts':
        "import { mailTemplate, t } from 'temenos'\nexport const Again = mailTemplate('due-soon', { props: t.Object({}), subject: 's', render: () => '' })\n",
    })
    const answer = await listTemplates(dir, await templateFiles(dir))
    if (!answer.ok) throw new Error(answer.message)
    expect(answer.templates.map((t) => t.name)).toEqual(['due-soon', 'fine-notice'])
    expect(answer.problems).toEqual([
      {
        file: 'src/modules/loans/loans.mail.tsx',
        message:
          "the name 'due-soon' is also used in src/modules/loans/copy.mail.ts (Again); the first one is shown.",
      },
      {
        file: 'src/modules/members/members.mail.ts',
        message: 'could not load it: members module is broken',
      },
    ])
  }, 30_000)

  it('sees a change on disk at once (a fresh process each time)', async () => {
    const dir = await app()
    const files = await templateFiles(dir)
    const before = await renderTemplate(dir, files, 'fine-notice', { amount: 1, member: 'Asha' })
    expect(before.ok && before.html).toBe('<p>Asha, you owe 1.</p>')
    const path = files.find((f) => f.endsWith('fines.mail.ts')) as string
    await Bun.write(path, (await Bun.file(path).text()).replace('you owe', 'please pay'))
    const after = await renderTemplate(dir, files, 'fine-notice', { amount: 1, member: 'Asha' })
    expect(after.ok && after.html).toBe('<p>Asha, please pay 1.</p>')
  }, 30_000)
})
