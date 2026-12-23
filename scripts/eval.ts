#!/usr/bin/env bun
/**
 * The AI kit evaluation (design/AI-EVAL.md, quality-gates.md "AI kit evaluation").
 *
 *   bun scripts/eval.ts prepare <dir>   a clean workspace with the packed Temenos JS packages, the task and a database
 *   bun scripts/eval.ts check <dir>     what the agent built: migrate, doctor, its own tests, the acceptance tests
 *   bun scripts/eval.ts clean <dir>     drop the databases and delete the folder
 *
 * Give the agent only <dir>/TASK.md and the instruction to use the Temenos JS AI kit. The app it builds is a throwaway.
 */
import { existsSync, readdirSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { SQL } from 'bun'

const REPO = resolve(import.meta.dir, '..')
const ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://temenos:temenos@localhost:15429/temenos_test'
const withDatabase = (name: string) => ADMIN_URL.replace(/\/[^/]+$/, `/${name}`)
const PACKAGES = [
  ['temenos', 'packages/temenos'],
  ...readdirSync(join(REPO, 'plugins')).map((p) => [`@temenosjs/${p}`, `plugins/${p}`] as const),
] as const

async function sh(cmd: string[], cwd: string, env: Record<string, string> = {}) {
  const child = Bun.spawn(cmd, {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...env },
  })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, out, err, text: `${out}\n${err}`.trim() }
}

async function database(action: 'create' | 'drop', name: string) {
  const sql = new SQL(ADMIN_URL)
  await sql.unsafe(
    action === 'create'
      ? `create database "${name}"`
      : `drop database if exists "${name}" with (force)`,
  )
  await sql.close()
}

async function prepare(dir: string) {
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`${dir} is not empty`)
  await mkdir(dir, { recursive: true })
  console.log('building and packing the packages ...')
  const built = await sh(['bun', 'run', 'build'], REPO)
  if (built.code !== 0) throw new Error(`build failed:\n${built.text}`)
  const tarballs = join(dir, 'tarballs')
  await mkdir(tarballs)
  const overrides: Record<string, string> = {}
  for (const [name, path] of PACKAGES) {
    const scratch = await mkdtemp(join(tmpdir(), 'eval-pack-'))
    const packed = await sh(['bun', 'pm', 'pack', '--destination', scratch], join(REPO, path))
    if (packed.code !== 0) throw new Error(`pack ${name} failed:\n${packed.text}`)
    const file = readdirSync(scratch).find((f) => f.endsWith('.tgz')) as string
    const target = `${name.replace('@temenosjs/', 'temenos-').replace(/^temenos$/, 'temenos-core')}.tgz`
    await cp(join(scratch, file), join(tarballs, target))
    await rm(scratch, { recursive: true })
    overrides[name] = `file:./tarballs/${target}`
  }
  await writeFile(
    join(dir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'eval-workspace',
        private: true,
        workspaces: ['apps/*'],
        dependencies: { temenos: overrides.temenos },
        overrides,
      },
      null,
      2,
    )}\n`,
  )
  await mkdir(join(dir, 'apps'))
  const name = `tmn_eval_${Date.now().toString(36)}`
  await database('create', name)
  await writeFile(join(dir, 'DATABASE_URL.txt'), `${withDatabase(name)}\n`)
  await writeFile(join(dir, '.eval.json'), JSON.stringify({ databases: [name] }))
  await cp(join(REPO, 'packages/temenos/ai/eval/PROMPT.md'), join(dir, 'TASK.md'))
  const installed = await sh(['bun', 'install'], dir)
  if (installed.code !== 0) throw new Error(`bun install failed:\n${installed.text}`)
  console.log(
    `\nReady: ${dir}\n\nStart the agent in that folder with:\n  "Read TASK.md and do it, using the Temenos JS AI kit."\n`,
  )
  console.log(`When it says it is done:  bun scripts/eval.ts check ${dir}`)
}

interface Result {
  check: string
  ok: boolean
  detail: string
}

async function check(dir: string, asJson: boolean) {
  const apps = existsSync(join(dir, 'apps')) ? readdirSync(join(dir, 'apps')) : []
  const results: Result[] = []
  const add = (check: string, ok: boolean, detail = '') => {
    results.push({ check, ok, detail })
    if (!asJson)
      console.log(
        `${ok ? 'pass' : 'FAIL'}  ${check}${detail ? `\n        ${detail.split('\n').slice(0, 12).join('\n        ')}` : ''}`,
      )
  }
  const app = apps[0] ? join(dir, 'apps', apps[0]) : undefined
  add('an app exists in apps/', app !== undefined)
  if (!app) return finish(results, asJson)
  const meta = JSON.parse(await readFile(join(dir, '.eval.json'), 'utf8')) as {
    databases: string[]
  }
  const fresh = `${meta.databases[0]}_accept_${Date.now().toString(36)}`
  meta.databases.push(fresh)
  await writeFile(join(dir, '.eval.json'), JSON.stringify(meta))
  await database('create', fresh)
  const env = { DATABASE_URL: withDatabase(fresh), LOG_LEVEL: 'silent' }
  const tmn = (...args: string[]) =>
    sh(['bun', join(dir, 'node_modules/temenos/dist/cli/bin.js'), ...args, '--json'], app, env)

  const migrated = await tmn('db', 'migrate')
  add(
    'the migrations apply to an empty database',
    migrated.code === 0,
    migrated.code === 0 ? '' : migrated.text,
  )
  const doctor = await tmn('doctor')
  add('tmn doctor is clean', doctor.code === 0, doctor.code === 0 ? '' : doctor.out.slice(0, 1500))
  const typed = await sh(
    ['bun', join(app, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', '.'],
    app,
    env,
  )
  add('the app type-checks', typed.code === 0, typed.code === 0 ? '' : typed.text.slice(0, 1500))

  const own = await sh(['bun', 'test'], app, env)
  const count = /(\d+) pass/.exec(own.text)?.[1] ?? '0'
  add(
    `the app's own tests pass (${count} pass)`,
    own.code === 0 && Number(count) >= 8,
    own.code === 0
      ? Number(count) < 8
        ? 'fewer than 8 tests: every rule needs one'
        : ''
      : own.text.slice(-1500),
  )

  await mkdir(join(app, 'test'), { recursive: true })
  await cp(
    join(REPO, 'packages/temenos/ai/eval/acceptance.template.ts'),
    join(app, 'test/acceptance.test.ts'),
  )
  const report = join(dir, 'acceptance.junit.xml')
  const acceptance = await sh(
    ['bun', 'test', 'test/acceptance.test.ts', '--reporter=junit', `--reporter-outfile=${report}`],
    app,
    env,
  )
  const xml = existsSync(report) ? await readFile(report, 'utf8') : ''
  const cases = [
    ...xml.matchAll(
      /<testcase name="([^"]*)" classname="([^"]*)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g,
    ),
  ]
  for (const c of cases) {
    const failure = c[4]
      ? /<failure[^>]*?(?:message="([^"]*)")?[^>]*>([\s\S]*?)<\/failure>/.exec(c[4])
      : null
    const text = (failure?.[1] ?? failure?.[2] ?? '')
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
    add(`${c[2]} > ${c[1]}`, !failure, text.split('\n').slice(0, 10).join('\n'))
  }
  if (cases.length === 0) add('acceptance tests ran', false, acceptance.text.slice(-1500))
  await rm(join(app, 'test/acceptance.test.ts'))
  return finish(results, asJson)
}

function finish(results: Result[], asJson: boolean) {
  const failed = results.filter((r) => !r.ok)
  if (asJson)
    console.log(
      JSON.stringify(
        { passed: results.length - failed.length, failed: failed.length, results },
        null,
        2,
      ),
    )
  else console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`)
  process.exitCode = failed.length ? 1 : 0
}

async function clean(dir: string) {
  const file = join(dir, '.eval.json')
  if (existsSync(file))
    for (const name of (JSON.parse(await readFile(file, 'utf8')) as { databases: string[] })
      .databases)
      await database('drop', name)
  await rm(dir, { recursive: true, force: true })
  console.log(`removed ${dir} and its databases`)
}

const [command, folder, ...rest] = process.argv.slice(2)
if (!folder || !['prepare', 'check', 'clean'].includes(command ?? '')) {
  console.error('usage: bun scripts/eval.ts prepare|check|clean <dir> [--json]')
  process.exit(2)
}
const dir = resolve(folder)
if (command === 'prepare') await prepare(dir)
else if (command === 'check') await check(dir, rest.includes('--json'))
else await clean(dir)
