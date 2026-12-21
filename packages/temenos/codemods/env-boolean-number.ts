import { hintsFor, isTest, some } from './_hints'

/**
 * 1.7.0: `defineEnv` reads `t.Boolean()` (`true`/`false`/`1`/`0`) and `t.Number()` from the
 * environment's strings. Points out variables parsed by hand.
 */
const ENV = String.raw`(?:process\.env|Bun\.env|import\.meta\.env)(?:\.\w+|\[\s*['"]\w+['"]\s*\])`
const BOOLEAN = new RegExp(String.raw`${ENV}\s*[!=]==?\s*['"](?:true|false|1|0|yes|no)['"]`, 'g')
const NUMBER = new RegExp(
  String.raw`(?:\bNumber|\bparseInt|\bparseFloat|Number\.parseInt|Number\.parseFloat)\(\s*${ENV}`,
  'g',
)

export default {
  id: 'env-boolean-number',
  since: '1.7.0',
  summary: 'defineEnv reads t.Boolean() and t.Number() from the environment',
  hints(file: string, source: string) {
    if (isTest(file)) return undefined
    return some([
      ...hintsFor(
        source,
        BOOLEAN,
        "compares an environment variable with a string: declare it as t.Boolean() in defineEnv, which reads 'true', 'false', '1' and '0' and refuses anything else at start",
      ),
      ...hintsFor(
        source,
        NUMBER,
        'parses an environment variable as a number: declare it as t.Number() in defineEnv, which refuses a value that is not a number at start',
      ),
    ])
  },
}
