import { expect, it } from 'bun:test'
import * as api from '../../src/index'

// DESIGN §3 is the public API. Adding an export means an ADR; this snapshot makes it deliberate.
it('exports exactly the public API (runtime values)', () => {
  expect(Object.keys(api).sort()).toEqual(['createApp', 'currentUser', 'defineEnv', 't'])
})
