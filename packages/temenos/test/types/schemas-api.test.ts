import { expect, it } from 'bun:test'
import * as schemas from '../../src/schemas'

// The `temenos/schemas` entry point (DESIGN §3). `fromTable`, `listQuery` and `StoredFile` join in
// later phases together with the database and storage plugins.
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
      'paginated',
      'refine',
      'rupees',
      'transform',
    ].sort(),
  )
})
