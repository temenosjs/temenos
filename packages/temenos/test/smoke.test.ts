import { expect, it } from 'bun:test'
import * as temenos from '../src/index'

it('loads the package entry point', () => {
  expect(temenos).toBeDefined()
})
