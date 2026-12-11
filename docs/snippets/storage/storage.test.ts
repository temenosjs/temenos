import { expect, it } from 'bun:test'
import { testApp } from 'temenos/testing'
import { app } from './storage'

// a real 1x1 PNG: Elysia checks the bytes of t.File uploads too
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
)
const PDF = new TextEncoder().encode('%PDF-1.7\n')

it('the storage guide behaves as written: a real image is kept, a renamed pdf is refused before the handler', async () => {
  const t = testApp(app)
  const ok = await t
    .as('member-1')
    .covers.post({ file: new File([PNG], 'cover.png', { type: 'image/png' }) })
  expect(ok.status).toBe(201)
  expect(ok.data?.key).toMatch(/^covers\/[0-9a-f-]{36}\.png$/)
  expect(t.storage.files.size).toBe(1)

  // a pdf renamed cover.png, sent as image/png: the bytes say otherwise
  const bad = await t
    .as('member-1')
    .covers.post({ file: new File([PDF], 'cover.png', { type: 'image/png' }) })
  expect(bad.status).toBe(400) // Elysia's own check of t.File catches it first
  expect(t.storage.files.size).toBe(1)
  await t.stop()
})
