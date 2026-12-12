import { parseSync } from 'oxc-parser'
import { CliError } from '../errors'

/** The parts of an ESTree node these edits read. */
interface Node {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

/** An edit that cannot be done safely: nothing is written, and the message says what to do by hand. */
function cannot(file: string, why: string, byHand: string): CliError {
  return new CliError('CANNOT_EDIT', `${file}: ${why}. Add this by hand instead: ${byHand}`)
}

function parse(file: string, source: string, byHand: string): Node[] {
  const result = parseSync(file, source, { lang: 'ts' })
  if (result.errors.length > 0)
    throw cannot(file, `it does not parse (${result.errors[0]?.message ?? 'syntax error'})`, byHand)
  return (result.program as unknown as { body: Node[] }).body
}

/** The declaration `const name = ...` at the top level (exported or not). */
function findConst(body: Node[], name: string): { declarator: Node; init: Node } | undefined {
  for (const statement of body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? (statement.declaration as Node | null)
        : statement
    if (declaration?.type !== 'VariableDeclaration') continue
    for (const declarator of declaration.declarations as Node[]) {
      const id = declarator.id as Node
      if (id.type === 'Identifier' && id.name === name && declarator.init)
        return { declarator, init: declarator.init as Node }
    }
  }
  return undefined
}

/** True when `export const name` (or `const name`) exists at the top level. */
export function declares(source: string, name: string): boolean {
  return findConst(parse('file', source, name), name) !== undefined
}

/** Adds `names` to the `import { ... } from 'from'` of the file, or a new import line after the last import. */
export function addImport(
  file: string,
  source: string,
  from: string,
  names: readonly string[],
): string {
  const body = parse(file, source, `import { ${names.join(', ')} } from '${from}'`)
  const imports = body.filter((n) => n.type === 'ImportDeclaration')
  const existing = imports.find(
    (n) =>
      (n.source as Node).value === from &&
      n.importKind !== 'type' &&
      specifiers(n).length > 0 &&
      specifiers(n).every((s) => s.type === 'ImportSpecifier'),
  )
  if (existing) {
    const have = new Set(specifiers(existing).map((s) => (s.local as Node).name as string))
    const missing = names.filter((name) => !have.has(name))
    if (missing.length === 0) return source
    const last = specifiers(existing).at(-1) as Node
    return `${source.slice(0, last.end)}, ${missing.join(', ')}${source.slice(last.end)}`
  }
  const semicolon =
    imports.length > 0 && source.slice(0, (imports.at(-1) as Node).end).endsWith(';') ? ';' : ''
  const line = `import { ${names.join(', ')} } from '${from}'${semicolon}`
  const last = imports.at(-1)
  if (!last) return `${line}\n${source}`
  return `${source.slice(0, last.end)}\n${line}${source.slice(last.end)}`
}

const specifiers = (declaration: Node): Node[] =>
  (declaration.specifiers as Node[] | undefined) ?? []

function lineIndent(source: string, position: number): string {
  const start = source.lastIndexOf('\n', position - 1) + 1
  return /^[ \t]*/.exec(source.slice(start, position))?.[0] ?? ''
}

/**
 * Adds `.use(expression)` at the end of the call chain assigned to `const name = ...` (for example
 * `export const app = createApp(...).use(a)`). Does nothing when that `.use(expression)` is already there.
 */
export function addUse(file: string, source: string, name: string, expression: string): string {
  const byHand = `.use(${expression}) at the end of the chain of '${name}'`
  const found = findConst(parse(file, source, byHand), name)
  if (!found) throw cannot(file, `there is no top-level 'const ${name} = ...'`, byHand)
  const { init } = found
  if (init.type !== 'CallExpression')
    throw cannot(
      file,
      `'${name}' is not a plain call chain such as createApp(...).use(...)`,
      byHand,
    )
  // walk the chain down to its first call, noting every `.use(...)` already in it
  let call: Node = init
  for (;;) {
    const callee = call.callee as Node
    if (callee.type === 'Identifier') break
    if (callee.type !== 'MemberExpression' || (callee.object as Node).type !== 'CallExpression')
      throw cannot(
        file,
        `'${name}' is not a plain call chain such as createApp(...).use(...)`,
        byHand,
      )
    const property = callee.property as Node
    const args = call.arguments as Node[]
    if (property.name === 'use' && args.length === 1) {
      const arg = args[0] as Node
      if (source.slice(arg.start, arg.end).trim() === expression) return source
    }
    call = callee.object as Node
  }
  const outer = init.callee as Node
  // `createApp()` with nothing after it yet: the first link goes on the same line
  const property = outer.type === 'MemberExpression' ? (outer.property as Node) : undefined
  const between = property ? source.slice((outer.object as Node).end, property.start) : ''
  const insertion =
    property && between.includes('\n')
      ? `\n${lineIndent(source, property.start)}.use(${expression})`
      : !property && source.slice(init.start, init.end).includes('\n')
        ? `\n${lineIndent(source, init.start)}  .use(${expression})`
        : `.use(${expression})`
  return `${source.slice(0, init.end)}${insertion}${source.slice(init.end)}`
}

/**
 * Adds `KEY: value` to the object given to `const name = call({ ... })` (for example the `errors({ ... })` of
 * a schema file). Refuses a key that is already there.
 */
export function addObjectEntry(
  file: string,
  source: string,
  name: string,
  key: string,
  value: string,
): string {
  const byHand = `${key}: ${value} inside the object of '${name}'`
  const found = findConst(parse(file, source, byHand), name)
  const object =
    found?.init.type === 'CallExpression'
      ? ((found.init.arguments as Node[])[0] as Node | undefined)
      : undefined
  if (!object || object.type !== 'ObjectExpression')
    throw cannot(
      file,
      `'${name}' is not a call that takes an object, such as errors({ ... })`,
      byHand,
    )
  const properties = object.properties as Node[]
  for (const property of properties) {
    const k = property.key as Node | undefined
    if (k && (k.name === key || k.value === key))
      throw new CliError('EXISTS', `${file}: '${name}' already has '${key}'.`)
  }
  const last = properties.at(-1)
  if (!last) {
    const indent = lineIndent(source, found?.declarator.start ?? object.start)
    return `${source.slice(0, object.start)}{\n${indent}  ${key}: ${value},\n${indent}}${source.slice(object.end)}`
  }
  const after = source.slice(last.end).match(/^\s*,/)
  const at = last.end + (after ? after[0].length : 0)
  const indent = lineIndent(source, last.start)
  const comma = after ? '' : ','
  if (!source.slice(object.start, last.start).includes('\n'))
    throw cannot(file, `the object of '${name}' is written on one line`, byHand)
  return `${source.slice(0, last.end)}${comma}${source.slice(last.end, at)}\n${indent}${key}: ${value},${source.slice(at)}`
}
