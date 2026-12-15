import { expect, it } from 'bun:test'
import cm from '../codemods/mongodb-database-rename'

it('mongodb-database-rename: rewrites the import only, and only once', () => {
  expect(
    cm.transform(
      'a.ts',
      "import { database } from '@temenosjs/mongodb'\nexport const db = database(x)",
    ),
  ).toBe(
    "import { mongoDatabase as database } from '@temenosjs/mongodb'\nexport const db = database(x)",
  )
  expect(cm.transform('a.ts', "import { database, mongodb } from '@temenosjs/mongodb'")).toBe(
    "import { mongoDatabase as database, mongodb } from '@temenosjs/mongodb'",
  )
  expect(
    cm.transform('a.ts', "import { mongodb, database as wrap } from '@temenosjs/mongodb'"),
  ).toBe("import { mongodb, mongoDatabase as wrap } from '@temenosjs/mongodb'")
  expect(
    cm.transform('a.ts', "import { mongoDatabase as database } from '@temenosjs/mongodb'"),
  ).toBeUndefined()
  expect(cm.transform('a.ts', "import { database } from 'temenos'")).toBeUndefined()
})
