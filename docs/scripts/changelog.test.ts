import { expect, test } from 'bun:test'
import { changelogMarkdown } from './changelog'

const released = '# temenos\n\n## 0.1.0\n\n### Minor Changes\n\n- abc1234: First release.\n'

test('lists the changesets waiting for the first release', () => {
  const page = changelogMarkdown(
    [{ packages: ['temenos'], bump: 'minor', text: 'Loans can be\nrenewed.' }],
    '',
  )
  expect(page).toContain('has not had a release yet')
  expect(page).toContain('## Unreleased\n\n- Loans can be renewed. (`temenos`, minor)')
})

test('shows the released versions once the changesets are used up', () => {
  const page = changelogMarkdown([], released)
  expect(page).toContain('## 0.1.0\n\n### Minor Changes\n\n- abc1234: First release.')
  expect(page).not.toContain('has not had a release yet')
  expect(page).not.toContain('## Unreleased')
  expect(page).not.toContain('# temenos')
})

test('keeps both once work starts after a release', () => {
  const page = changelogMarkdown(
    [{ packages: ['temenos'], bump: 'patch', text: 'A fix.' }],
    released,
  )
  expect(page.indexOf('## Unreleased')).toBeLessThan(page.indexOf('## 0.1.0'))
})
