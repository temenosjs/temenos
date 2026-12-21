/**
 * Shared by the codemods that only point out code (`hints`): not a codemod itself (its name starts
 * with `_`). Kept free of imports, because it runs from the published package as it is.
 */
export interface Hint {
  line: number
  message: string
}

/** The 1-based line of a character offset. */
export function lineAt(source: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < source.length; i++) if (source.charCodeAt(i) === 10) line++
  return line
}

/** One hint per match of `pattern` (which needs the `g` flag), at the line where the match starts. */
export function hintsFor(source: string, pattern: RegExp, message: string): Hint[] {
  return [...source.matchAll(pattern)].map((m) => ({ line: lineAt(source, m.index ?? 0), message }))
}

/** A test file: `*.test.ts`, `*.spec.ts` or anything under `test/` or `tests/`. */
export const isTest = (file: string): boolean =>
  /\.(test|spec)\.tsx?$/.test(file) || /(^|\/)(tests?|__tests__)\//.test(file)

/** `undefined` for no hints, so the runner skips the file. */
export const some = (hints: Hint[]): Hint[] | undefined => (hints.length ? hints : undefined)
