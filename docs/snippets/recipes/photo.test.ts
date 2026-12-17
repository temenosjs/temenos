import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './photo'

// a real 1x1 PNG: the bytes are checked, not only the name
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
)

// #region test
it('a new photo replaces the old one, and only one file is kept', async () => {
  const t = testApp(app)
  const asha = t.as('asha')
  const upload = () =>
    asha.me.photo.put({ photo: new File([PNG], 'me.png', { type: 'image/png' }) })

  expect((await upload()).status).toBe(200)
  expect((await upload()).data?.url).toStartWith('https://storage.test/photos/')
  expect(t.storage.files.size).toBe(1)
  await t.stop()
})
// #endregion test
