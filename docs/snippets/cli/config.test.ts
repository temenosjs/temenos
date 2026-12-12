import { expect, it } from 'bun:test'
import { join } from 'node:path'
import { loadProjectConfig } from '../../../packages/temenos/src/cli/config'

it('the guide config is valid and resolves against its own folder', async () => {
  const config = await loadProjectConfig(import.meta.dir)
  expect(config).toMatchObject({
    root: import.meta.dir,
    app: join(import.meta.dir, 'src/app.ts'),
    srcDir: join(import.meta.dir, 'src'),
    validation: 'typebox',
  })
})
