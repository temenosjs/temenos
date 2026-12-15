/**
 * 0.3.0: `database` from `@temenosjs/mongodb` is now `mongoDatabase` (ADR-096). The import is
 * rewritten to `mongoDatabase as database`, so the rest of the file stays as it is.
 */
const IMPORT = /import\s*(type\s+)?\{([^}]*)\}\s*from\s*(['"])@temenosjs\/mongodb\3/g

export default {
  id: 'mongodb-database-rename',
  since: '0.3.0',
  summary:
    "@temenosjs/mongodb: database() is now mongoDatabase(); imports become 'mongoDatabase as database'",
  transform(_file: string, source: string): string | undefined {
    if (!source.includes('@temenosjs/mongodb')) return undefined
    const next = source.replace(IMPORT, (whole, _type, names: string) => {
      const renamed = names.replace(
        /(^|,)(\s*)database(\s+as\s+\w+)?(\s*)(?=,|$)/g,
        (_m, lead: string, space: string, alias: string | undefined, tail: string) =>
          `${lead}${space}mongoDatabase${alias ?? ' as database'}${tail}`,
      )
      return renamed === names ? whole : whole.replace(names, renamed)
    })
    return next === source ? undefined : next
  },
}
