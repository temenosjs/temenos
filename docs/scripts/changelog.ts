export interface Pending {
  packages: string[]
  bump: string
  text: string
}

/**
 * The changelog page: what waits in the changesets, then the released versions from the core's
 * `CHANGELOG.md` (`released`, empty before the first `changeset version`).
 */
export function changelogMarkdown(pending: Pending[], released: string): string {
  const notes = released.replace(/^# .*\n/, '').trim()
  const page = [
    '# Changelog',
    '',
    notes
      ? 'What each version changed. The official plugins are versioned alongside `temenos`.'
      : 'Temenos JS has not had a release yet. These are the changes ready for the first one, taken from the changesets in the repository. After release each version gets its own section, with breaking changes first.',
  ]
  if (pending.length > 0) {
    page.push('', '## Unreleased', '')
    for (const e of pending) {
      const packages = e.packages.map((p) => `\`${p}\``).join(', ')
      page.push(`- ${e.text.replace(/\n+/g, ' ')} (${packages}, ${e.bump})`)
    }
  }
  if (notes) page.push('', notes)
  return page.join('\n')
}
