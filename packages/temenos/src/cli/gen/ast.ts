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

/** One call of a chain such as `createApp().use(a).use(b)`, innermost first. */
interface Link {
  /** The call node (`createApp()` for the first link, `<before>.use(a)` for the others). */
  call: Node
  /** `use`, `get`, ... for a link after the first; `undefined` for the first call. */
  method: string | undefined
  /** The `.method` member (not for the first link). */
  member: Node | undefined
  /** The single argument, when there is exactly one. */
  arg: Node | undefined
}

/** Reads `const name = a().b().c()` as its list of calls, or refuses. */
function chainOf(
  file: string,
  source: string,
  name: string,
  byHand: string,
): { init: Node; links: Link[] } {
  const found = findConst(parse(file, source, byHand), name)
  if (!found) throw cannot(file, `there is no top-level 'const ${name} = ...'`, byHand)
  const plain = () =>
    cannot(file, `'${name}' is not a plain call chain such as createApp(...).use(...)`, byHand)
  if (found.init.type !== 'CallExpression') throw plain()
  const links: Link[] = []
  let call: Node = found.init
  for (;;) {
    const callee = call.callee as Node
    const args = call.arguments as Node[]
    if (callee.type === 'Identifier') {
      links.unshift({ call, method: undefined, member: undefined, arg: undefined })
      break
    }
    if (callee.type !== 'MemberExpression' || (callee.object as Node).type !== 'CallExpression')
      throw plain()
    links.unshift({
      call,
      method: (callee.property as Node).name as string,
      member: callee,
      arg: args.length === 1 ? (args[0] as Node) : undefined,
    })
    call = callee.object as Node
  }
  return { init: found.init, links }
}

const text = (source: string, node: Node) => source.slice(node.start, node.end).trim()

/** What a `.use(arg)` brings in: `resend({ ... })` → `resend`, `loansRoutes` → `loansRoutes`. */
function usedName(arg: Node): string | undefined {
  if (arg.type === 'Identifier') return arg.name as string
  if (arg.type === 'CallExpression' && (arg.callee as Node).type === 'Identifier')
    return (arg.callee as Node).name as string
  return undefined
}

/** Where each imported name comes from: `{ loansRoutes: './modules/loans/loans.routes' }`. */
function importSources(body: Node[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const statement of body) {
    if (statement.type !== 'ImportDeclaration') continue
    for (const specifier of specifiers(statement))
      map.set((specifier.local as Node).name as string, (statement.source as Node).value as string)
  }
  return map
}

/** True when the chain of `const name` has a `.use(...)` of this call or identifier (`resend`, `loansRoutes`). */
export function hasUse(file: string, source: string, name: string, used: string): boolean {
  const { links } = chainOf(file, source, name, `.use(${used})`)
  return links.some((l) => l.method === 'use' && l.arg && usedName(l.arg) === used)
}

/** Which names are `.use()`d in the chain of `const name` (calls and identifiers), in order. */
export function usedNames(file: string, source: string, name: string): string[] {
  const { links } = chainOf(file, source, name, `.use(...)`)
  return links
    .flatMap((l) => (l.method === 'use' && l.arg ? [usedName(l.arg) ?? ''] : []))
    .filter(Boolean)
}

/**
 * Where a new `.use()` goes: the end, before the first `.use()` of everything else (`'first'`), before
 * the first module, or before the first of the named plugins and the modules.
 */
export type UsePosition = 'end' | 'first' | 'before-modules' | { before: readonly string[] }

/**
 * Adds `.use(expression)` to the call chain assigned to `const name = ...` (for example
 * `export const app = createApp(...).use(a)`): at the end by default. Does nothing when that
 * `.use(expression)` is already there.
 */
export function addUse(
  file: string,
  source: string,
  name: string,
  expression: string,
  position: UsePosition = 'end',
): string {
  const byHand = `.use(${expression}) in the chain of '${name}'`
  const { init, links } = chainOf(file, source, name, byHand)
  if (links.some((l) => l.method === 'use' && l.arg && text(source, l.arg) === expression))
    return source

  // where the new link goes, as the link it goes in front of (or `undefined` for the end)
  let before: Link | undefined
  if (position === 'first') before = links[1]
  if (position === 'before-modules' || typeof position === 'object') {
    const plugins = typeof position === 'object' ? position.before : []
    const sources = importSources(parse(file, source, byHand) as Node[])
    before = links.find((l) => {
      const used = l.method === 'use' && l.arg ? usedName(l.arg) : undefined
      return (
        used !== undefined &&
        (plugins.includes(used) || (sources.get(used) ?? '').includes('/modules/'))
      )
    })
  }
  if (before?.member) {
    const object = before.member.object as Node
    const between = source.slice(object.end, (before.member.property as Node).start)
    const insertion = between.includes('\n')
      ? `\n${lineIndent(source, (before.member.property as Node).start)}.use(${expression})`
      : `.use(${expression})`
    return `${source.slice(0, object.end)}${insertion}${source.slice(object.end)}`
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

/** Takes `.use(used(...))` out of the chain of `const name`. Does nothing when it is not there. */
export function removeUse(file: string, source: string, name: string, used: string): string {
  const { links } = chainOf(file, source, name, `remove .use(${used}) from '${name}'`)
  const link = links.find((l) => l.method === 'use' && l.arg && usedName(l.arg) === used)
  if (!link?.member) return source
  return `${source.slice(0, (link.member.object as Node).end)}${source.slice(link.call.end)}`
}

/** Takes names out of `import { ... } from 'from'`; the whole line goes when none are left. */
export function removeImport(
  file: string,
  source: string,
  from: string,
  names: readonly string[],
): string {
  const body = parse(file, source, `remove ${names.join(', ')} from the import of '${from}'`)
  let result = source
  for (const declaration of [...body].reverse()) {
    if (declaration.type !== 'ImportDeclaration' || (declaration.source as Node).value !== from)
      continue
    if (declaration.importKind === 'type') continue
    const all = specifiers(declaration)
    const keep = all.filter((s) => !names.includes((s.local as Node).name as string))
    if (keep.length === all.length) continue
    if (keep.length === 0) {
      const end = result[declaration.end] === '\n' ? declaration.end + 1 : declaration.end
      result = result.slice(0, declaration.start) + result.slice(end)
    } else {
      const first = all[0] as Node
      const last = all.at(-1) as Node
      result = `${result.slice(0, first.start)}${keep.map((s) => text(source, s)).join(', ')}${result.slice(last.end)}`
    }
  }
  return result
}

/** Takes `KEY: value` out of the object of `const name = call({ ... })`, only when its value is exactly `value`. */
export function removeObjectEntry(
  file: string,
  source: string,
  name: string,
  key: string,
  value: string,
): string {
  const found = findConst(parse(file, source, `remove ${key} from '${name}'`), name)
  const object =
    found?.init.type === 'CallExpression'
      ? ((found.init.arguments as Node[])[0] as Node | undefined)
      : undefined
  if (!object || object.type !== 'ObjectExpression') return source
  const property = (object.properties as Node[]).find((p) => {
    const k = p.key as Node | undefined
    return k && (k.name === key || k.value === key)
  })
  if (!property || text(source, property.value as Node) !== value) return source
  const lineStart = source.lastIndexOf('\n', property.start - 1) + 1
  const afterComma = source.slice(property.end).match(/^\s*,?[ \t]*\n?/)
  const end = property.end + (afterComma ? afterComma[0].length : 0)
  const alone = source.slice(lineStart, property.start).trim() === ''
  return alone
    ? source.slice(0, lineStart) + source.slice(end)
    : source.slice(0, property.start) + source.slice(end)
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

/** The object of `export default defineProjectConfig({ ... })` or `export default { ... }`. */
function configObject(body: Node[]): Node | undefined {
  const exported = body.find((s) => s.type === 'ExportDefaultDeclaration')
  let value = exported?.declaration as Node | undefined
  if (value?.type === 'CallExpression') value = (value.arguments as Node[])[0]
  return value?.type === 'ObjectExpression' ? value : undefined
}

const toolName = (element: Node): string | undefined => {
  if (element.type === 'Literal' && typeof element.value === 'string') return element.value
  if (element.type === 'ArrayExpression') {
    const first = (element.elements as Node[])[0]
    if (first?.type === 'Literal' && typeof first.value === 'string') return first.value
  }
  return undefined
}

/** True when `temenos.config.ts` lists the tool package in `tools`. */
export function hasTool(file: string, source: string, pkg: string): boolean {
  const object = configObject(parse(file, source, `tools: ['${pkg}']`))
  const tools = (object?.properties as Node[] | undefined)?.find(
    (p) => (p.key as Node | undefined)?.name === 'tools',
  )?.value as Node | undefined
  return (
    tools?.type === 'ArrayExpression' && (tools.elements as Node[]).some((e) => toolName(e) === pkg)
  )
}

/** Adds `'item'` to the list `key` of `temenos.config.ts` (creating the key). Unchanged when it is there. */
function addToList(file: string, source: string, key: string, item: string): string {
  const byHand = `${key}: ['${item}'] in the default export`
  const object = configObject(parse(file, source, byHand))
  if (!object)
    throw cannot(
      file,
      'the default export is not defineProjectConfig({ ... }) or an object',
      byHand,
    )
  const properties = object.properties as Node[]
  const list = properties.find((p) => (p.key as Node | undefined)?.name === key)
  if (list) {
    const array = list.value as Node
    if (array.type !== 'ArrayExpression') throw cannot(file, `'${key}' is not a list`, byHand)
    const elements = array.elements as Node[]
    if (elements.some((e) => toolName(e) === item)) return source
    const last = elements.at(-1)
    if (!last) return `${source.slice(0, array.start)}['${item}']${source.slice(array.end)}`
    return `${source.slice(0, last.end)}, '${item}'${source.slice(last.end)}`
  }
  const last = properties.at(-1)
  if (!last) {
    const indent = lineIndent(source, object.start)
    return `${source.slice(0, object.start)}{\n${indent}  ${key}: ['${item}'],\n${indent}}${source.slice(object.end)}`
  }
  const after = source.slice(last.end).match(/^\s*,/)
  const at = last.end + (after ? after[0].length : 0)
  const indent = lineIndent(source, last.start)
  if (!source.slice(object.start, last.start).includes('\n'))
    return `${source.slice(0, last.end)}${after ? '' : ','}${source.slice(last.end, at)} ${key}: ['${item}']${source.slice(at)}`
  return `${source.slice(0, last.end)}${after ? '' : ','}${source.slice(last.end, at)}\n${indent}${key}: ['${item}'],${source.slice(at)}`
}

/** Adds `'pkg'` to `tools` in `temenos.config.ts`. */
export function addTool(file: string, source: string, pkg: string): string {
  return addToList(file, source, 'tools', pkg)
}

/** Adds the file `tmn client` writes for a site to `clients` in `temenos.config.ts`. */
export function addClient(file: string, source: string, path: string): string {
  return addToList(file, source, 'clients', path)
}

/** Takes the tool package out of `tools` in `temenos.config.ts`. Unchanged when it is not there. */
export function removeTool(file: string, source: string, pkg: string): string {
  const object = configObject(parse(file, source, `remove '${pkg}' from tools`))
  const tools = (object?.properties as Node[] | undefined)?.find(
    (p) => (p.key as Node | undefined)?.name === 'tools',
  )
  const array = tools?.value as Node | undefined
  if (!tools || array?.type !== 'ArrayExpression') return source
  const elements = array.elements as Node[]
  const index = elements.findIndex((e) => toolName(e) === pkg)
  if (index < 0) return source
  if (elements.length === 1) {
    // the whole `tools: [...]` entry goes
    const lineStart = source.lastIndexOf('\n', tools.start - 1) + 1
    const afterComma = source.slice(tools.end).match(/^\s*,?[ \t]*\n?/)
    const end = tools.end + (afterComma ? afterComma[0].length : 0)
    const alone = source.slice(lineStart, tools.start).trim() === ''
    return alone
      ? source.slice(0, lineStart) + source.slice(end)
      : source.slice(0, tools.start) + source.slice(end).replace(/^\s*/, '')
  }
  const element = elements[index] as Node
  const next = elements[index + 1]
  const previous = elements[index - 1]
  return next
    ? source.slice(0, element.start) + source.slice(next.start)
    : source.slice(0, (previous as Node).end) + source.slice(element.end)
}
