import { isTest, lineAt } from './_hints'

/**
 * 1.8.0 `tmn openapi --out <file>` writes the OpenAPI document, whole; 1.10.0 `tmn openapi --check`
 * fails when the committed file is stale (ADR-142). Points out scripts that fetch and write it.
 */
const SPEC = /['"`][^'"`]*\/(?:openapi|swagger|docs)(?:\/json|\.json)['"`]/
const WRITE = /\b(?:Bun\.write|writeFile|writeFileSync)\s*\(/

export default {
  id: 'openapi-file',
  since: '1.10.0',
  summary: 'tmn openapi --out writes openapi.json; --check fails CI when it is stale',
  hints(file: string, source: string) {
    if (isTest(file)) return undefined
    const spec = SPEC.exec(source)
    if (!spec || !WRITE.test(source)) return undefined
    return [
      {
        line: lineAt(source, spec.index),
        message:
          'writes the OpenAPI document by hand: `tmn openapi --out <file>` does it, and `tmn openapi --check` in CI fails when the committed file is stale',
      },
    ]
  },
}
