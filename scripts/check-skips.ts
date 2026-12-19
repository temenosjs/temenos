// Fails the build when a test was skipped and is not listed in scripts/allowed-skips.json
// (design/AUDIT.md O7). A skipped test looks like a pass in the summary line, so in CI every skip must
// be one we meant: a test that needs credentials CI does not have runs in its own workflow instead.
// `test.todo` counts as a skip too.
//
//   bun test --reporter=junit --reporter-outfile=.test-results/junit.xml
//   bun scripts/check-skips.ts .test-results/junit.xml
//
// `bun run test:ci` does both. Locally, without the services of docker-compose.yml, skips are expected
// and only `bun test` is needed.
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

interface AllowedSkip {
  /** The test file, from the repository root. */
  file: string
  /** Part of "<describe> > <test>"; leave it out to allow every skip in the file. */
  test?: string
  reason: string
}

const root = join(import.meta.dir, '..')
const path = process.argv[2]
if (!path) {
  console.error('usage: bun scripts/check-skips.ts <junit.xml>')
  process.exit(2)
}

const allowed: AllowedSkip[] = JSON.parse(
  readFileSync(join(import.meta.dir, 'allowed-skips.json'), 'utf8'),
)
for (const a of allowed) {
  if (!a.file || !a.reason?.trim())
    throw new Error(
      `scripts/allowed-skips.json: each entry needs a file and a reason: ${JSON.stringify(a)}`,
    )
}

const xml = readFileSync(path, 'utf8')
if (!xml.includes('<testsuites')) {
  console.error(`${path} is not a JUnit report from bun test`)
  process.exit(2)
}

const decode = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)
  return m ? decode(m[1] as string) : ''
}

interface Skipped {
  file: string
  test: string
}
const skipped: Skipped[] = []
let total = 0
// <testcase ... /> or <testcase ...>...</testcase>; a skip or todo has a <skipped /> child
for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
  total++
  const body = m[3] ?? ''
  if (!/<skipped\b/.test(body)) continue
  const tag = m[1] as string
  const file = relative(root, join(root, attr(tag, 'file')))
  const describe = attr(tag, 'classname')
  const name = attr(tag, 'name')
  skipped.push({ file, test: describe ? `${describe} > ${name}` : name })
}
if (total === 0) {
  console.error(`${path} has no test cases`)
  process.exit(2)
}

const matches = (a: AllowedSkip, s: Skipped) =>
  a.file === s.file && (a.test === undefined || s.test.includes(a.test))
const unlisted = skipped.filter((s) => !allowed.some((a) => matches(a, s)))
const unused = allowed.filter((a) => !skipped.some((s) => matches(a, s)))

console.log(
  `${total} tests, ${skipped.length} skipped, ${skipped.length - unlisted.length} of them allowed`,
)
for (const a of unused)
  console.log(`  allowed but not skipped this run: ${a.file}${a.test ? ` (${a.test})` : ''}`)
if (unlisted.length > 0) {
  console.error(
    [
      'These tests were skipped and are not in scripts/allowed-skips.json:',
      ...unlisted.map((s) => `  ${s.file}: ${s.test}`),
      'A skip in CI usually means a service, a tool or a variable is missing: make it available, or',
      'run the test somewhere it is. List it only when skipping is the intended result, with the reason.',
    ].join('\n'),
  )
  process.exit(1)
}
