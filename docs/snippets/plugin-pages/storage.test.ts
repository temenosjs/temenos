import { expect, it } from 'bun:test'
import { createApp } from 'temenos'
import { testApp } from 'temenos/testing'
import { videoRoutes } from './modules/books/videos.routes'
import { load } from './test-env'

const { app: azureApp } = await load(() => import('./azure-blob'))
const { app: gcsApp } = await load(() => import('./gcs'))
const { app, app: s3App } = await load(() => import('./s3'))
const { plugins } = await load(() => import('./s3-compatible'))

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

// #region test
it('keeps a cover and hands out a link to it', async () => {
  const t = testApp(app) // files stay in memory: no bucket, no keys
  const file = new File([PNG], 'cover.png', { type: 'image/png' })

  const saved = await t.as('asha').covers.post({ file })
  expect(saved.status).toBe(201)
  expect(t.storage.files.has(saved.data?.key ?? '')).toBe(true)
  await t.stop()
})
// #endregion test

for (const [name, each] of [
  ['s3', s3App],
  ['gcs', gcsApp],
  ['azure-blob', azureApp],
] as const) {
  it(`the ${name} page behaves as written`, async () => {
    const t = testApp(each)
    const asha = t.as('asha')
    const saved = await asha.covers.post({ file: new File([PNG], 'c.png', { type: 'image/png' }) })
    const key = saved.data?.key ?? ''
    expect(key).toMatch(/^covers\/[0-9a-f-]{36}\.png$/)
    expect(saved.data?.size).toBe(PNG.length)
    expect((await asha.covers.link.get({ query: { key } })).data?.url).toBeString()

    const text = await asha.covers.post({
      file: new File(['not a picture'], 'c.png', { type: 'image/png' }),
    })
    expect(text.status).toBe(415)
    expect((await t.client.covers.link.get({ query: { key } })).status).toBe(401)
    await t.stop()
  })
}

it('a direct upload is confirmed', async () => {
  const t = testApp(createApp().use(videoRoutes))
  const asha = t.as('asha')
  const upload = await asha.videos.upload.post()
  const key = upload.data?.key ?? ''
  expect(key).toMatch(/^videos\/.+\.mp4$/)
  expect(upload.data?.url).toBeString()
  expect(
    (await asha.videos.confirm.post({ key: 'videos/00000000-0000-4000-8000-000000000000.mp4' }))
      .status,
  ).toBe(404)
  expect((await asha.videos.confirm.post({ key: `videos/../${key}` })).status).toBe(400) // refused by the body schema
  t.storage.files.set(key, new Blob(['movie'], { type: 'video/mp4' }) as never)
  expect((await asha.videos.confirm.post({ key })).data).toEqual({ key, size: 5 })
  await t.stop()
})

it('the services S3 also speaks to are three', () => expect(plugins).toHaveLength(3))
