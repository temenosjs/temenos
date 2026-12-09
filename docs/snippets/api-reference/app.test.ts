import { expect, it } from 'bun:test'
import { app } from './app'

it('documents tags, security and the automatic error responses', async () => {
  const response = await app.handle(new Request('http://localhost/docs/json'))
  const spec = (await response.json()) as {
    info: { title: string }
    paths: Record<string, Record<string, { tags: string[]; responses: Record<string, unknown> }>>
  }
  expect(spec.info.title).toBe('Library API')
  expect(spec.paths['/loans/{id}']?.get?.tags).toEqual(['Loans'])
  expect(Object.keys(spec.paths['/loans/']?.post?.responses ?? {}).sort()).toEqual([
    '400',
    '401',
    '403',
    '409',
    '500',
  ])
  expect(spec.paths['/loans/internal']).toBeUndefined()
})
