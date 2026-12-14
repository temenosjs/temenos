import { expect, it } from 'bun:test'
import * as schemas from '../../src/schemas'

// The `temenos/schemas` entry point (DESIGN §3). `StoredFile` joins in Phase 4 with the storage
// plugin; `fromTable` lives in `@temenosjs/drizzle`, which is where Drizzle-specific code belongs
// (ADR-028).
it('exports exactly the public schema API (runtime values)', () => {
  expect(Object.keys(schemas).sort()).toEqual(
    [
      'DateRange',
      'Email',
      'IdParam',
      'Money',
      'Pagination',
      'Phone',
      'Url',
      'formatMoney',
      'listQuery',
      'paginated',
      'refine',
      'rupees',
      'transform',
    ].sort(),
  )
})
